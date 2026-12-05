/**
 * Resumable, checksum-verified file downloads (v0.md §3 "Download manifest").
 * Generic: models today, yt-dlp and other tools later.
 *
 * - Data goes to `<dest>.part`. A later attempt resumes it with an HTTP Range request;
 *   a server that ignores Range restarts the file from zero.
 * - The SHA-256 covers the whole file (the existing part is hashed before resuming).
 * - Only a file with the expected size and hash is renamed to `dest` (atomic).
 * - Network errors, 5xx, 408 and 429 are retried with exponential backoff; the
 *   `.part` file is kept between attempts and across aborts.
 */
import { createHash, type Hash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { withFsRetry } from '../storage/atomic'

export type DownloadErrorCode =
  | 'checksum'
  | 'size'
  | 'http'
  | 'network'
  | 'disk-full'
  | 'aborted'
  | 'filesystem'

/** `code` lets callers show a translated, actionable message. */
export class DownloadError extends Error {
  override name = 'DownloadError'
  constructor(
    readonly code: DownloadErrorCode,
    message: string,
    readonly status?: number,
    options?: { cause?: unknown },
  ) {
    super(message, options)
  }
}

export interface DownloadProgress {
  bytes: number
  total: number
}

export interface DownloadOptions {
  url: string
  dest: string
  size: number
  sha256: string
  onProgress?: (p: DownloadProgress) => void
  signal?: AbortSignal
  /** Attempts in total (default 5). */
  attempts?: number
  /** First backoff delay in ms (doubles each retry, default 1000). */
  backoffMs?: number
  /** Defaults to the global fetch; the app can pass Electron's `net.fetch` (proxy aware). */
  fetchImpl?: typeof fetch
}

export function partPath(dest: string): string {
  return `${dest}.part`
}

async function fileSize(file: string): Promise<number> {
  try {
    return (await fs.promises.stat(file)).size
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw err
  }
}

async function hashExisting(file: string, hash: Hash, signal?: AbortSignal): Promise<void> {
  const stream = fs.createReadStream(file, { highWaterMark: 1024 * 1024 })
  for await (const chunk of stream) {
    if (signal?.aborted) {
      stream.destroy()
      throw abortError()
    }
    hash.update(chunk as Buffer)
  }
}

function abortError(): DownloadError {
  return new DownloadError('aborted', 'download cancelled')
}

function fsError(err: unknown): DownloadError {
  const code = (err as NodeJS.ErrnoException).code
  if (code === 'ENOSPC' || code === 'EDQUOT')
    return new DownloadError('disk-full', 'not enough disk space', undefined, { cause: err })
  return new DownloadError(
    'filesystem',
    `could not write the file (${code ?? 'error'})`,
    undefined,
    {
      cause: err,
    },
  )
}

function isRetryable(err: unknown): boolean {
  if (!(err instanceof DownloadError)) return true
  if (err.code === 'network') return true
  if (err.code === 'http')
    return err.status === 408 || err.status === 429 || (err.status ?? 0) >= 500
  return false
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(abortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** One attempt: resume or start `.part`, stream to it, return the final hash. */
async function attempt(o: DownloadOptions, fetchImpl: typeof fetch): Promise<void> {
  const part = partPath(o.dest)
  let have = await fileSize(part)
  if (have > o.size) {
    await withFsRetry(() => fs.promises.rm(part, { force: true }))
    have = 0
  }

  // Hash what's already there before opening the connection, so a slow disk can't
  // stall a response we're holding open.
  let hash = createHash('sha256')
  if (have > 0) await hashExisting(part, hash, o.signal)
  if (have === o.size) return finish(o, part, hash.digest('hex'))

  const headers: Record<string, string> = {}
  if (have > 0) headers.Range = `bytes=${have}-`
  let res: Response
  try {
    res = await fetchImpl(o.url, { headers, signal: o.signal, redirect: 'follow' })
  } catch (err) {
    if (o.signal?.aborted) throw abortError()
    throw new DownloadError('network', `network error: ${(err as Error).message}`, undefined, {
      cause: err,
    })
  }

  let append = false
  if (have > 0 && res.status === 206) {
    const range = res.headers.get('content-range') ?? ''
    const m = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(range)
    if (m && Number(m[1]) === have) append = true
    else {
      await res.body?.cancel()
      // A Range answer we can't trust: start over on the next attempt.
      await withFsRetry(() => fs.promises.rm(part, { force: true }))
      throw new DownloadError('network', `unexpected Content-Range "${range}"`)
    }
  } else if (have > 0 && res.status === 416) {
    await res.body?.cancel()
    await withFsRetry(() => fs.promises.rm(part, { force: true }))
    throw new DownloadError('network', 'the server rejected the resume range; restarting')
  } else if (res.status !== 200) {
    await res.body?.cancel()
    throw new DownloadError('http', `HTTP ${res.status} for ${o.url}`, res.status)
  }
  if (!res.body) throw new DownloadError('network', 'empty response body')

  if (!append) {
    have = 0
    hash = createHash('sha256')
  }

  let bytes = have
  const total = o.size
  o.onProgress?.({ bytes, total })
  let lastReport = 0
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      bytes += chunk.length
      if (bytes > total) {
        cb(new DownloadError('size', `received more than the expected ${total} bytes`))
        return
      }
      hash.update(chunk)
      const now = Date.now()
      if (now - lastReport > 100) {
        lastReport = now
        o.onProgress?.({ bytes, total })
      }
      cb(null, chunk)
    },
  })

  await fs.promises.mkdir(path.dirname(part), { recursive: true }).catch((err) => {
    throw fsError(err)
  })
  const out = fs.createWriteStream(part, { flags: append ? 'a' : 'w' })
  try {
    await pipeline(
      Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>),
      meter,
      out,
      { signal: o.signal },
    )
  } catch (err) {
    if (o.signal?.aborted) throw abortError()
    if (err instanceof DownloadError) {
      if (err.code === 'size') await withFsRetry(() => fs.promises.rm(part, { force: true }))
      throw err
    }
    const code = (err as NodeJS.ErrnoException).code
    if (code && /^E[A-Z]+$/.test(code) && code !== 'ECONNRESET' && code !== 'ETIMEDOUT')
      throw fsError(err)
    throw new DownloadError('network', `connection lost: ${(err as Error).message}`, undefined, {
      cause: err,
    })
  }
  o.onProgress?.({ bytes, total })
  if (bytes !== total) {
    throw new DownloadError('network', `connection closed after ${bytes} of ${total} bytes`)
  }
  await finish(o, part, hash.digest('hex'))
}

async function finish(o: DownloadOptions, part: string, digest: string): Promise<void> {
  if (digest !== o.sha256.toLowerCase()) {
    await withFsRetry(() => fs.promises.rm(part, { force: true }))
    throw new DownloadError(
      'checksum',
      `checksum mismatch for ${path.basename(o.dest)}: expected ${o.sha256}, got ${digest}`,
    )
  }
  try {
    await withFsRetry(() => fs.promises.rename(part, o.dest))
  } catch (err) {
    throw fsError(err)
  }
}

/**
 * Downloads `url` to `dest`, verifying size and SHA-256. Resolves once `dest` holds
 * the verified file. Rejects with a `DownloadError`.
 */
export async function downloadFile(options: DownloadOptions): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch
  const attempts = options.attempts ?? 5
  let delay = options.backoffMs ?? 1000
  let checksumFailures = 0
  for (let i = 1; ; i++) {
    if (options.signal?.aborted) throw abortError()
    try {
      await attempt(options, fetchImpl)
      return
    } catch (err) {
      if (options.signal?.aborted) throw abortError()
      const e =
        err instanceof DownloadError
          ? err
          : new DownloadError('network', (err as Error).message ?? String(err), undefined, {
              cause: err,
            })
      // A bad checksum gets one fresh retry (the part was deleted): a resumed file can
      // be corrupt even when each request succeeded.
      const retry = isRetryable(e) || (e.code === 'checksum' && ++checksumFailures === 1)
      if (i >= attempts || !retry) throw e
      await sleep(delay, options.signal)
      delay *= 2
    }
  }
}
