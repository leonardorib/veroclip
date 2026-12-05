/**
 * Projects: folders on disk (the source of truth) plus rows in the SQLite index.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { AppError } from '@shared/errors'
import type { ProjectSummary } from '@shared/ipc'
import {
  type ClipsFile,
  ClipsFileSchema,
  type ProjectManifest,
  ProjectManifestSchema,
} from '@veroclip/core'
import { desc, eq } from 'drizzle-orm'
import type { Logger } from '../logging/logger'
import { readJson, removeDir, writeJsonAtomic } from './atomic'
import type { AppDatabase } from './db'
import { PROJECT_FILES, type ProjectState, ProjectStateSchema, projectFile } from './project-files'
import { projects } from './schema'

type Row = typeof projects.$inferSelect

export function newProjectId(now = new Date()): string {
  const stamp = now.toISOString().slice(0, 10).replace(/-/g, '')
  return `${stamp}-${randomBytes(5).toString('hex')}`
}

export class ProjectStore {
  constructor(
    private readonly db: AppDatabase,
    private readonly projectsRoot: string,
    private readonly log: Logger,
    /** Turns a project-relative file into a URL the renderer can load (media protocol). */
    private readonly mediaUrl: (id: string, relPath: string) => string = () => '',
  ) {}

  folderOf(id: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new AppError('notAllowed', 'invalid project id')
    return path.join(this.projectsRoot, id)
  }

  private toSummary(r: Row): ProjectSummary {
    return {
      id: r.id,
      name: r.name,
      createdAt: r.createdAt,
      durationSec: r.durationSec,
      sourceKind: r.sourceKind === 'link' ? 'link' : 'file',
      status: r.status as ProjectSummary['status'],
      stage: r.stage,
      progress: r.progress,
      errorCode: r.errorCode,
      clipCount: r.clipCount,
      thumbnailUrl: r.thumbnail ? this.mediaUrl(r.id, r.thumbnail) || null : null,
    }
  }

  async list(): Promise<ProjectSummary[]> {
    const rows = await this.db.select().from(projects).orderBy(desc(projects.createdAt))
    return rows.map((r) => this.toSummary(r))
  }

  async get(id: string): Promise<ProjectSummary | null> {
    const rows = await this.db.select().from(projects).where(eq(projects.id, id))
    return rows[0] ? this.toSummary(rows[0]) : null
  }

  async manifest(id: string): Promise<ProjectManifest> {
    const m = await readJson(projectFile(this.folderOf(id), 'manifest'), ProjectManifestSchema)
    if (!m) throw new AppError('fileNotFound', 'project manifest missing')
    return m
  }

  async clips(id: string): Promise<ClipsFile | null> {
    return readJson(projectFile(this.folderOf(id), 'clips'), ClipsFileSchema)
  }

  /** Creates the folder, writes project.json and state.json, and indexes it. */
  async create(manifest: ProjectManifest): Promise<ProjectSummary> {
    const folder = this.folderOf(manifest.id)
    await fs.promises.mkdir(folder, { recursive: true })
    await writeJsonAtomic(projectFile(folder, 'manifest'), ProjectManifestSchema.parse(manifest))
    const state: ProjectState = {
      status: 'queued',
      stage: null,
      progress: null,
      errorCode: null,
      updatedAt: new Date().toISOString(),
    }
    await writeJsonAtomic(projectFile(folder, 'state'), state)
    await this.index(manifest.id)
    const s = await this.get(manifest.id)
    if (!s) throw new Error('project was not indexed')
    return s
  }

  async rename(id: string, name: string): Promise<ProjectSummary> {
    const m = await this.manifest(id)
    await writeJsonAtomic(projectFile(this.folderOf(id), 'manifest'), { ...m, name })
    await this.db
      .update(projects)
      .set({ name, updatedAt: new Date().toISOString() })
      .where(eq(projects.id, id))
    const s = await this.get(id)
    if (!s) throw new AppError('fileNotFound')
    return s
  }

  /** Sets or clears the part of the video to process (D-025). */
  async setRange(id: string, range: [number, number] | null): Promise<void> {
    const { range: _old, ...m } = await this.manifest(id)
    await writeJsonAtomic(
      projectFile(this.folderOf(id), 'manifest'),
      ProjectManifestSchema.parse(range ? { ...m, range } : m),
    )
  }

  async setState(id: string, patch: Partial<Omit<ProjectState, 'updatedAt'>>): Promise<void> {
    const folder = this.folderOf(id)
    const current =
      (await readJson(projectFile(folder, 'state'), ProjectStateSchema)) ??
      ({
        status: 'queued',
        stage: null,
        progress: null,
        errorCode: null,
        updatedAt: '',
      } as ProjectState)
    const next: ProjectState = { ...current, ...patch, updatedAt: new Date().toISOString() }
    await writeJsonAtomic(projectFile(folder, 'state'), next)
    await this.db
      .update(projects)
      .set({
        status: next.status,
        stage: next.stage,
        progress: next.progress,
        errorCode: next.errorCode,
        updatedAt: next.updatedAt,
      })
      .where(eq(projects.id, id))
  }

  /** Deletes the project folder (never the user's original video) and its row. */
  async delete(id: string): Promise<void> {
    await removeDir(this.folderOf(id))
    await this.db.delete(projects).where(eq(projects.id, id))
  }

  /** (Re)builds the index row for one project folder from its files. */
  async index(id: string): Promise<boolean> {
    const folder = this.folderOf(id)
    const manifest = await readJson(projectFile(folder, 'manifest'), ProjectManifestSchema).catch(
      (err) => {
        this.log.warn('unreadable project manifest', { id }, err)
        return null
      },
    )
    if (!manifest) return false
    const state = await readJson(projectFile(folder, 'state'), ProjectStateSchema).catch(() => null)
    const clips = await readJson(projectFile(folder, 'clips'), ClipsFileSchema).catch(() => null)
    const hasThumb = fs.existsSync(projectFile(folder, 'thumbnail'))
    const row: Row = {
      id: manifest.id,
      name: manifest.name,
      folder,
      sourceHash: manifest.source.hash,
      sourceKind: manifest.source.kind,
      language: manifest.language,
      createdAt: manifest.createdAt,
      updatedAt: state?.updatedAt ?? manifest.createdAt,
      durationSec: manifest.media?.durationSec ?? null,
      thumbnail: hasThumb ? PROJECT_FILES.thumbnail.split(path.sep).join('/') : null,
      status: state?.status ?? (clips ? 'ready' : 'queued'),
      stage: state?.stage ?? null,
      progress: state?.progress ?? null,
      errorCode: state?.errorCode ?? null,
      clipCount: clips?.clips.length ?? 0,
    }
    await this.db
      .insert(projects)
      .values(row)
      .onConflictDoUpdate({ target: projects.id, set: { ...row, id: undefined } })
    return true
  }

  /** Scans every project folder and makes the index match it (D-019). */
  async rebuildIndex(): Promise<{ indexed: number; removed: number }> {
    await fs.promises.mkdir(this.projectsRoot, { recursive: true })
    const entries = await fs.promises.readdir(this.projectsRoot, { withFileTypes: true })
    const ids = entries
      .filter((e) => e.isDirectory() && /^[A-Za-z0-9_-]+$/.test(e.name))
      .map((e) => e.name)
    let indexed = 0
    for (const id of ids) if (await this.index(id)) indexed++
    const known = new Set(ids)
    const rows = await this.db.select({ id: projects.id }).from(projects)
    let removed = 0
    for (const r of rows) {
      if (!known.has(r.id)) {
        await this.db.delete(projects).where(eq(projects.id, r.id))
        removed++
      }
    }
    return { indexed, removed }
  }
}

/**
 * Removes every project's `jobs/` scratch folder (render work folders). Called at startup,
 * when nothing can be running, so a hard kill mid-render leaves nothing behind for long.
 */
export async function sweepJobFolders(projectsRoot: string): Promise<number> {
  let removed = 0
  const entries = await fs.promises.readdir(projectsRoot, { withFileTypes: true }).catch(() => [])
  for (const e of entries) {
    if (!e.isDirectory()) continue
    const jobs = path.join(projectsRoot, e.name, PROJECT_FILES.jobsDir)
    if (!fs.existsSync(jobs)) continue
    await removeDir(jobs).catch(() => {})
    removed++
  }
  return removed
}
