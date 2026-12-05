/**
 * Atomic file writes (D-019): write a temporary file next to the target, flush it,
 * then rename over the target. A crash mid-write leaves the old file intact.
 * Windows can refuse the rename for a moment when antivirus or the indexer holds the
 * file, so renames and removals retry briefly.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { z } from 'zod'

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES', 'EAGAIN'])

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms))
}

export async function withFsRetry<T>(fn: () => Promise<T>, attempts = 6): Promise<T> {
  let delay = 25
  for (let i = 0; ; i++) {
    try {
      return await fn()
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (i >= attempts - 1 || !code || !RETRYABLE.has(code)) throw err
      await sleep(delay)
      delay *= 2
    }
  }
}

/** `mode` sets the new file's permissions on macOS and Linux (Windows ignores it). */
export async function writeFileAtomic(
  file: string,
  data: string | Uint8Array,
  mode?: number,
): Promise<void> {
  const dir = path.dirname(file)
  await fs.promises.mkdir(dir, { recursive: true })
  const tmp = path.join(
    dir,
    `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`,
  )
  const handle = await fs.promises.open(tmp, 'w', mode)
  try {
    await handle.writeFile(data)
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await withFsRetry(() => fs.promises.rename(tmp, file))
  } catch (err) {
    await fs.promises.rm(tmp, { force: true })
    throw err
  }
}

export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`)
}

/** Reads and validates a JSON file. Returns null when it doesn't exist. */
export async function readJson<S extends z.ZodType>(
  file: string,
  schema: S,
): Promise<z.output<S> | null> {
  let raw: string
  try {
    raw = await fs.promises.readFile(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  return schema.parse(JSON.parse(raw))
}

export async function removeDir(dir: string): Promise<void> {
  await withFsRetry(() => fs.promises.rm(dir, { recursive: true, force: true }))
}
