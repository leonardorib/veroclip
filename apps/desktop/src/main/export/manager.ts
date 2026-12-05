/**
 * Exports (design.md "Export dialog"): the current clip or a batch, in one or more
 * formats, into a folder. Renders run one at a time under the heavy-job lock; progress
 * is reported per clip and format. The renderer itself is injected (render/project.ts).
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { AppError } from '@shared/errors'
import {
  type AspectId,
  type CaptionSettings,
  type Clip,
  type ClipLayout,
  ClipsFileSchema,
  defaultLayout,
  LayoutFileSchema,
  TranscriptSchema,
  type Word,
} from '@veroclip/core'
import type { HeavyLock } from '../jobs/heavy-lock'
import type { Logger } from '../logging/logger'
import { CancelledError } from '../media/process'
import { clipCaptionSettings } from '../render/clip-captions'
import { readJson } from '../storage/atomic'
import { projectFile } from '../storage/project-files'
import type { ProjectStore } from '../storage/projects'
import { exportFileName, uniqueName } from './file-names'

export type ExportQuality = 'high' | 'standard'

export interface ExportRequest {
  projectId: string
  clipIds: string[]
  aspects: AspectId[]
  quality: ExportQuality
  folder: string
}

export type ExportItemStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

export interface ExportItem {
  clipId: string
  aspect: AspectId
  status: ExportItemStatus
  progress: number
  outFile: string | null
  errorCode: string | null
}

export interface ExportJob {
  id: string
  projectId: string
  folder: string
  items: ExportItem[]
  status: 'running' | 'done' | 'failed' | 'cancelled'
}

export interface RenderRequest {
  projectId: string
  ranges: Clip['ranges']
  layout: Pick<ClipLayout, 'aspect' | 'segments'>
  quality: ExportQuality
  captions: {
    words: readonly Word[]
    settings: Pick<CaptionSettings, 'templateId' | 'style' | 'textEdits'>
    keywords?: readonly string[]
  } | null
  outFile: string
  signal?: AbortSignal
  onProgress?(fraction: number): void
}

export interface ExportDeps {
  projects: ProjectStore
  lock: HeavyLock
  log: Logger
  render(r: RenderRequest): Promise<unknown>
  onUpdate(job: ExportJob): void
  /** The caption template when a clip has no caption settings yet. */
  defaultTemplateId: string
}

export class ExportManager {
  private jobs = new Map<string, { job: ExportJob; controller: AbortController }>()

  constructor(private readonly deps: ExportDeps) {}

  get(id: string): ExportJob | null {
    return this.jobs.get(id)?.job ?? null
  }

  isExportedFile(file: string): boolean {
    for (const { job } of this.jobs.values())
      if (job.items.some((i) => i.outFile === file)) return true
    return false
  }

  cancel(id: string): void {
    this.jobs.get(id)?.controller.abort()
  }

  /** Validates the request, creates the job and starts it in the background. */
  async start(req: ExportRequest): Promise<ExportJob> {
    const folder = this.deps.projects.folderOf(req.projectId)
    const clips = await readJson(projectFile(folder, 'clips'), ClipsFileSchema)
    if (!clips) throw new AppError('fileNotFound', 'clips.json missing')
    const known = new Set(clips.clips.map((c) => c.id))
    const clipIds = req.clipIds.filter((id) => known.has(id))
    if (!clipIds.length || !req.aspects.length)
      throw new AppError('notAllowed', 'nothing to export')
    await fs.promises.mkdir(req.folder, { recursive: true })
    const job: ExportJob = {
      id: randomBytes(6).toString('hex'),
      projectId: req.projectId,
      folder: req.folder,
      status: 'running',
      items: clipIds.flatMap((clipId) =>
        req.aspects.map((aspect) => ({
          clipId,
          aspect,
          status: 'queued' as const,
          progress: 0,
          outFile: null,
          errorCode: null,
        })),
      ),
    }
    const controller = new AbortController()
    this.jobs.set(job.id, { job, controller })
    this.deps.onUpdate(job)
    void this.run(job, req, controller.signal)
    return job
  }

  /** Resolves when the job has finished (tests and the CLI). */
  async wait(id: string): Promise<ExportJob> {
    for (;;) {
      const job = this.get(id)
      if (job?.status !== 'running') return job!
      await new Promise((r) => setTimeout(r, 20))
    }
  }

  private async run(job: ExportJob, req: ExportRequest, signal: AbortSignal): Promise<void> {
    const { projects, log } = this.deps
    const folder = projects.folderOf(req.projectId)
    const manifest = await projects.manifest(req.projectId)
    const clipsFile = (await readJson(projectFile(folder, 'clips'), ClipsFileSchema))!
    const ranked = [...clipsFile.clips].sort((a, b) => b.score - a.score)
    const layouts = await readJson(projectFile(folder, 'layout'), LayoutFileSchema).catch(
      () => null,
    )
    const transcript = await readJson(projectFile(folder, 'transcript'), TranscriptSchema).catch(
      () => null,
    )
    const update = () => this.deps.onUpdate({ ...job, items: job.items.map((i) => ({ ...i })) })

    for (const item of job.items) {
      if (signal.aborted) {
        item.status = 'cancelled'
        continue
      }
      const clip = ranked.find((c) => c.id === item.clipId)!
      const rank = ranked.indexOf(clip) + 1
      const stored = layouts?.clips[clip.id] ?? defaultLayout(clip.ranges)
      // Other formats reuse the same plan with a different window (PLAN.md §5).
      const layout = { aspect: item.aspect, segments: stored.segments }
      const settings = clipCaptionSettings(clip, this.deps.defaultTemplateId)
      const captions =
        settings.enabled && transcript
          ? { words: transcript.words, settings, keywords: clip.keywords }
          : null
      const name = uniqueName(
        exportFileName({ project: manifest.name, rank, title: clip.title, aspect: item.aspect }),
        (n) => fs.existsSync(path.join(req.folder, n)),
      )
      const outFile = path.join(req.folder, name)
      item.status = 'running'
      update()
      try {
        await this.deps.lock.run(() =>
          this.deps.render({
            projectId: req.projectId,
            ranges: clip.ranges,
            layout,
            quality: req.quality,
            captions,
            outFile,
            signal,
            onProgress: (f) => {
              item.progress = f
              update()
            },
          }),
        )
        item.status = 'done'
        item.progress = 1
        item.outFile = outFile
      } catch (err) {
        const cancelled = signal.aborted || err instanceof CancelledError
        item.status = cancelled ? 'cancelled' : 'failed'
        item.errorCode = cancelled ? 'cancelled' : err instanceof AppError ? err.code : 'generic'
        if (!cancelled) log.error('export failed', err, { clip: clip.id, aspect: item.aspect })
      }
      update()
    }
    job.status = signal.aborted
      ? 'cancelled'
      : job.items.some((i) => i.status === 'failed')
        ? 'failed'
        : 'done'
    update()
  }
}
