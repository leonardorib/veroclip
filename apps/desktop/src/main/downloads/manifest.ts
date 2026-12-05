/**
 * Download manifests (v0.md §3): a base URL plus, for each file, a relative path,
 * size and SHA-256. Base URLs point to the upstream releases, pinned; moving a file
 * to another host changes only its base URL.
 *
 * An entry installs into `<root>/<id>/`. Once every file is verified, a small marker
 * (`.installed.json`) records the manifest it came from, so later launches check
 * sizes only instead of re-hashing hundreds of MB.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { readJson, writeJsonAtomic } from '../storage/atomic'
import { type DownloadOptions, type DownloadProgress, downloadFile, partPath } from './downloader'

const RelativePath = z
  .string()
  .min(1)
  .refine(
    (p) =>
      !p.startsWith('/') &&
      !p.includes('\\') &&
      !/^[a-zA-Z]:/.test(p) &&
      p.split('/').every((s) => s !== '' && s !== '.' && s !== '..'),
    { message: 'must be a relative POSIX path inside the entry' },
  )

export const ManifestFileSchema = z.object({
  path: RelativePath,
  size: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
})
export type ManifestFile = z.infer<typeof ManifestFileSchema>

export const ManifestEntrySchema = z.object({
  /** Folder name under the root, e.g. `parakeet-tdt-0.6b-v3-int8`. */
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/),
  /** Ends with `/`; each file's URL is `baseUrl + path`. */
  baseUrl: z.url().refine((u) => u.endsWith('/'), { message: 'baseUrl must end with /' }),
  /** Shown in the about box (models have their own licenses, e.g. CC-BY-4.0). */
  license: z.string().optional(),
  files: z.array(ManifestFileSchema).min(1),
})
export type ManifestEntry = z.infer<typeof ManifestEntrySchema>

const MarkerSchema = z.object({
  id: z.string(),
  files: z.array(ManifestFileSchema),
  installedAt: z.string(),
})

const MARKER = '.installed.json'

export function entryDir(root: string, entry: Pick<ManifestEntry, 'id'>): string {
  return path.join(root, entry.id)
}

export function entryFilePath(root: string, entry: ManifestEntry, file: ManifestFile): string {
  return path.join(entryDir(root, entry), ...file.path.split('/'))
}

export function entryTotalBytes(entry: ManifestEntry): number {
  return entry.files.reduce((a, f) => a + f.size, 0)
}

function sameFiles(a: ManifestFile[], b: ManifestFile[]): boolean {
  if (a.length !== b.length) return false
  const key = (f: ManifestFile) => `${f.path}|${f.size}|${f.sha256}`
  const set = new Set(a.map(key))
  return b.every((f) => set.has(key(f)))
}

/** True when the marker matches this manifest and every file has the right size. */
export async function isInstalled(root: string, entry: ManifestEntry): Promise<boolean> {
  let marker: z.infer<typeof MarkerSchema> | null
  try {
    marker = await readJson(path.join(entryDir(root, entry), MARKER), MarkerSchema)
  } catch {
    return false
  }
  if (!marker || !sameFiles(marker.files, entry.files)) return false
  for (const f of entry.files) {
    try {
      if ((await fs.promises.stat(entryFilePath(root, entry, f))).size !== f.size) return false
    } catch {
      return false
    }
  }
  return true
}

export interface InstallProgress extends DownloadProgress {
  /** The file being downloaded. */
  file: string
}

export interface InstallOptions {
  onProgress?: (p: InstallProgress) => void
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  attempts?: number
  backoffMs?: number
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1024 * 1024 }))
    hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** Bytes already on disk (finished files and `.part` files), for a progress bar. */
async function bytesOnDisk(root: string, entry: ManifestEntry, file: ManifestFile) {
  const dest = entryFilePath(root, entry, file)
  for (const p of [dest, partPath(dest)]) {
    try {
      return Math.min((await fs.promises.stat(p)).size, file.size)
    } catch {
      // try the next
    }
  }
  return 0
}

/**
 * Downloads and verifies every file of the entry that isn't installed yet. Safe to
 * call again after a failure or a cancel: it resumes.
 */
export async function installEntry(
  root: string,
  entry: ManifestEntry,
  options: InstallOptions = {},
): Promise<void> {
  ManifestEntrySchema.parse(entry)
  if (await isInstalled(root, entry)) return
  const dir = entryDir(root, entry)
  await fs.promises.mkdir(dir, { recursive: true })
  await fs.promises.rm(path.join(dir, MARKER), { force: true })

  const total = entryTotalBytes(entry)
  const done = new Map<string, number>()
  for (const f of entry.files) done.set(f.path, await bytesOnDisk(root, entry, f))
  const report = (file: string) =>
    options.onProgress?.({
      file,
      bytes: [...done.values()].reduce((a, b) => a + b, 0),
      total,
    })

  for (const f of entry.files) {
    const dest = entryFilePath(root, entry, f)
    await fs.promises.mkdir(path.dirname(dest), { recursive: true })
    // A file finished by an earlier, interrupted run is re-hashed once (no marker yet).
    const existing = await fs.promises.stat(dest).catch(() => null)
    if (existing && existing.size === f.size && (await sha256File(dest)) === f.sha256) {
      done.set(f.path, f.size)
      report(f.path)
      continue
    }
    if (existing) await fs.promises.rm(dest, { force: true })
    const o: DownloadOptions = {
      url: new URL(f.path, entry.baseUrl).toString(),
      dest,
      size: f.size,
      sha256: f.sha256,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
      attempts: options.attempts,
      backoffMs: options.backoffMs,
      onProgress: (p) => {
        done.set(f.path, p.bytes)
        report(f.path)
      },
    }
    await downloadFile(o)
    done.set(f.path, f.size)
    report(f.path)
  }
  await writeJsonAtomic(path.join(dir, MARKER), {
    id: entry.id,
    files: entry.files,
    installedAt: new Date().toISOString(),
  })
}
