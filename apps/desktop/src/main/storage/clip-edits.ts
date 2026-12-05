/**
 * Saving the user's clip edits (title, favorite, trimmed ranges, captions, layout) into
 * the project's clips.json and layout.json. Writes for one project are serialized and
 * atomic, so a fast sequence of editor autosaves never interleaves.
 */
import fs from 'node:fs'
import type { ClipPatch, EditorData } from '@shared/editor'
import { AppError } from '@shared/errors'
import {
  type Clip,
  type ClipLayout,
  ClipLayoutSchema,
  ClipsFileSchema,
  defaultLayout,
  fitSegmentsToRanges,
  LayoutFileSchema,
  layoutProblems,
  normalizeRanges,
  ShotsFileSchema,
  TranscriptSchema,
} from '@veroclip/core'
import { readJson, writeJsonAtomic } from './atomic'
import { projectFile } from './project-files'
import type { ProjectStore } from './projects'

const CONTEXT_SEC = 120

export class ClipEdits {
  private locks = new Map<string, Promise<unknown>>()

  constructor(private readonly projects: ProjectStore) {}

  private withLock<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(projectId) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    this.locks.set(
      projectId,
      next.catch(() => {}),
    )
    return next
  }

  private async clipsFile(projectId: string) {
    const file = projectFile(this.projects.folderOf(projectId), 'clips')
    const data = await readJson(file, ClipsFileSchema)
    if (!data) throw new AppError('fileNotFound', 'clips.json missing')
    return { file, data }
  }

  private async layoutFile(projectId: string, sourceHash: string) {
    const file = projectFile(this.projects.folderOf(projectId), 'layout')
    const data = (await readJson(file, LayoutFileSchema).catch(() => null)) ?? {
      version: 1 as const,
      sourceHash,
      clips: {},
    }
    return { file, data }
  }

  async editorData(projectId: string, clipId: string): Promise<EditorData> {
    const folder = this.projects.folderOf(projectId)
    const { data } = await this.clipsFile(projectId)
    const ranked = [...data.clips].sort((a, b) => b.score - a.score)
    const index = ranked.findIndex((c) => c.id === clipId)
    const clip = ranked[index]
    if (!clip) throw new AppError('fileNotFound', 'clip not found')
    const manifest = await this.projects.manifest(projectId)
    const { data: layouts } = await this.layoutFile(projectId, data.sourceHash)
    const layout = layouts.clips[clipId] ?? defaultLayout(clip.ranges)
    const start = clip.ranges[0]![0] - CONTEXT_SEC
    const end = clip.ranges[clip.ranges.length - 1]![1] + CONTEXT_SEC
    const transcript = fs.existsSync(projectFile(folder, 'transcript'))
      ? await readJson(projectFile(folder, 'transcript'), TranscriptSchema).catch(() => null)
      : null
    const shots = await readJson(projectFile(folder, 'shots'), ShotsFileSchema).catch(() => null)
    return {
      clip,
      rank: index + 1,
      clipIds: ranked.map((c) => c.id),
      layout,
      media: manifest.media ?? null,
      language: manifest.language,
      words: transcript ? transcript.words.filter((w) => w.end > start && w.start < end) : [],
      shots: shots ? shots.cuts.filter((t) => t > start && t < end) : [],
    }
  }

  updateClip(projectId: string, clipId: string, patch: ClipPatch): Promise<Clip> {
    return this.withLock(projectId, async () => {
      const { file, data } = await this.clipsFile(projectId)
      const i = data.clips.findIndex((c) => c.id === clipId)
      if (i < 0) throw new AppError('fileNotFound', 'clip not found')
      const current = data.clips[i]!
      const ranges = patch.ranges ? normalizeRanges(patch.ranges) : current.ranges
      if (!ranges.length) throw new AppError('notAllowed', 'a clip needs at least one kept range')
      const next: Clip = {
        ...current,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.favorite !== undefined ? { favorite: patch.favorite } : {}),
        ...(patch.captions !== undefined ? { captions: patch.captions } : {}),
        ranges: ranges.map(([s, e]) => [s, e] as [number, number]),
      }
      const clips = [...data.clips]
      clips[i] = next
      await writeJsonAtomic(file, ClipsFileSchema.parse({ ...data, clips }))
      // Keep the layout covering the clip when its bounds change.
      if (patch.ranges) {
        const { file: lf, data: layouts } = await this.layoutFile(projectId, data.sourceHash)
        const existing = layouts.clips[clipId]
        if (existing) {
          layouts.clips[clipId] = fitSegmentsToRanges(existing, next.ranges)
          await writeJsonAtomic(lf, LayoutFileSchema.parse(layouts))
        }
      }
      return next
    })
  }

  /**
   * "Find more clips": appends new clips that don't overlap an existing one by more than
   * half (of the shorter clip). Existing clips and their edits are untouched.
   */
  appendClips(projectId: string, found: readonly Clip[]): Promise<Clip[]> {
    return this.withLock(projectId, async () => {
      const { file, data } = await this.clipsFile(projectId)
      const span = (c: Clip): [number, number] => [
        c.ranges[0]![0],
        c.ranges[c.ranges.length - 1]![1],
      ]
      const overlaps = (a: Clip, b: Clip) => {
        const [as, ae] = span(a)
        const [bs, be] = span(b)
        const inter = Math.max(0, Math.min(ae, be) - Math.max(as, bs))
        return inter / Math.max(1e-6, Math.min(ae - as, be - bs)) > 0.5
      }
      const ids = new Set(data.clips.map((c) => c.id))
      const added: Clip[] = []
      for (const c of found) {
        if ([...data.clips, ...added].some((e) => overlaps(e, c))) continue
        let id = c.id
        for (let n = 2; ids.has(id); n++) id = `${c.id}-${n}`
        ids.add(id)
        added.push({ ...c, id })
      }
      if (added.length)
        await writeJsonAtomic(
          file,
          ClipsFileSchema.parse({ ...data, clips: [...data.clips, ...added] }),
        )
      return added
    })
  }

  /**
   * "Duplicate" (design.md §3): a copy of the clip and its layout, placed right after it
   * so that, with the same score, it ranks next to the original.
   */
  duplicateClip(projectId: string, clipId: string, title: string): Promise<Clip> {
    return this.withLock(projectId, async () => {
      const { file, data } = await this.clipsFile(projectId)
      const i = data.clips.findIndex((c) => c.id === clipId)
      if (i < 0) throw new AppError('fileNotFound', 'clip not found')
      const ids = new Set(data.clips.map((c) => c.id))
      // A copy of a copy is "<original>-copy2", not "<original>-copy-copy".
      const base = `${clipId.replace(/-copy\d*$/, '')}-copy`
      let id = base
      for (let n = 2; ids.has(id); n++) id = `${base}${n}`
      const copy: Clip = { ...structuredClone(data.clips[i]!), id, title, origin: 'user' }
      const clips = [...data.clips]
      clips.splice(i + 1, 0, copy)
      await writeJsonAtomic(file, ClipsFileSchema.parse({ ...data, clips }))
      const { file: lf, data: layouts } = await this.layoutFile(projectId, data.sourceHash)
      const layout = layouts.clips[clipId]
      if (layout) {
        layouts.clips[id] = structuredClone(layout)
        await writeJsonAtomic(lf, LayoutFileSchema.parse(layouts))
      }
      return copy
    })
  }

  /** "Delete" (design.md §3): removes the clip and its layout. A missing clip is a no-op. */
  deleteClip(projectId: string, clipId: string): Promise<void> {
    return this.withLock(projectId, async () => {
      const { file, data } = await this.clipsFile(projectId)
      const clips = data.clips.filter((c) => c.id !== clipId)
      if (clips.length === data.clips.length) return
      await writeJsonAtomic(file, ClipsFileSchema.parse({ ...data, clips }))
      const { file: lf, data: layouts } = await this.layoutFile(projectId, data.sourceHash)
      if (layouts.clips[clipId]) {
        delete layouts.clips[clipId]
        await writeJsonAtomic(lf, LayoutFileSchema.parse(layouts))
      }
    })
  }

  setLayout(projectId: string, clipId: string, layout: ClipLayout): Promise<void> {
    return this.withLock(projectId, async () => {
      const { data } = await this.clipsFile(projectId)
      const clip = data.clips.find((c) => c.id === clipId)
      if (!clip) throw new AppError('fileNotFound', 'clip not found')
      const parsed = ClipLayoutSchema.parse(layout)
      const problems = layoutProblems(parsed, clip.ranges)
      if (problems.length)
        throw new AppError('notAllowed', `invalid layout: ${problems.join('; ')}`)
      const { file, data: layouts } = await this.layoutFile(projectId, data.sourceHash)
      layouts.clips[clipId] = parsed
      await writeJsonAtomic(file, LayoutFileSchema.parse(layouts))
    })
  }
}
