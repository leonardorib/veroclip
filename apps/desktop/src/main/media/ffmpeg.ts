/** Runs ffmpeg with progress, cancellation, the encoder allowlist and clear errors. */
import { AppError } from '@shared/errors'
import { assertAllowedEncoders } from './encoders'
import { CancelledError, ProcessError, runProcess } from './process'

export interface FfmpegOptions {
  cwd?: string
  signal?: AbortSignal
  /** Expected output duration, to turn `out_time` into a 0–1 fraction. */
  durationSec?: number
  onProgress?(fraction: number, outTimeSec: number): void
  /**
   * Stops ffmpeg when its output time hasn't advanced for this many seconds, counted from
   * the start: a hung encoder would otherwise hold the job forever.
   */
  stallSec?: number
}

/** ffmpeg was stopped because its output time stopped advancing (`stallSec`). */
export class FfmpegStalledError extends Error {
  constructor(readonly stallSec: number) {
    super(`ffmpeg made no progress for ${stallSec} s`)
    this.name = 'FfmpegStalledError'
  }
}

/** The arguments actually passed to ffmpeg (exported for tests). */
export function ffmpegArgs(args: readonly string[]): string[] {
  assertAllowedEncoders(args)
  return ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats', ...args]
}

export function classifyFfmpegFailure(stderr: string): AppError {
  if (/No space left on device|ENOSPC|There is not enough space/i.test(stderr))
    return new AppError('diskFull')
  if (/No such file or directory|does not exist/i.test(stderr)) return new AppError('fileNotFound')
  if (
    /Invalid data found when processing input|moov atom not found|could not find codec parameters/i.test(
      stderr,
    )
  ) {
    return new AppError('unsupportedFile')
  }
  return new AppError(
    'generic',
    `ffmpeg failed: ${stderr.trim().split('\n').slice(-3).join(' | ')}`,
  )
}

export async function runFfmpeg(
  ffmpeg: string,
  args: readonly string[],
  options: FfmpegOptions = {},
): Promise<void> {
  const full = ffmpegArgs(args)
  let lastReport = 0
  // The stall watchdog aborts its own signal, which follows the caller's.
  const stallMs = (options.stallSec ?? 0) * 1000
  const watchdog = stallMs > 0 ? new AbortController() : null
  const followCaller = () => watchdog?.abort()
  if (options.signal?.aborted) followCaller()
  options.signal?.addEventListener('abort', followCaller, { once: true })
  let lastOutUs = -1
  let lastAdvance = Date.now()
  let stalled = false
  const timer = watchdog
    ? setInterval(
        () => {
          if (Date.now() - lastAdvance <= stallMs) return
          stalled = true
          watchdog.abort()
        },
        Math.min(1000, stallMs / 2),
      )
    : null
  let result: Awaited<ReturnType<typeof runProcess>>
  try {
    result = await runProcess(ffmpeg, full, {
      cwd: options.cwd,
      signal: watchdog?.signal ?? options.signal,
      onStdoutLine: (line) => {
        if (!line.startsWith('out_time_us=')) return
        const us = Number(line.slice('out_time_us='.length))
        if (!Number.isFinite(us) || us < 0) return
        if (us > lastOutUs) {
          lastOutUs = us
          lastAdvance = Date.now()
        }
        if (!options.onProgress) return
        const t = us / 1e6
        const now = Date.now()
        if (now - lastReport < 200) return
        lastReport = now
        const fraction = options.durationSec ? Math.min(1, t / options.durationSec) : 0
        options.onProgress(fraction, t)
      },
    })
  } catch (err) {
    if (stalled && err instanceof CancelledError && !options.signal?.aborted) {
      throw new FfmpegStalledError(options.stallSec ?? 0)
    }
    throw err
  } finally {
    if (timer) clearInterval(timer)
    options.signal?.removeEventListener('abort', followCaller)
  }
  if (result.code !== 0) {
    const err = classifyFfmpegFailure(result.stderrTail)
    throw err.code === 'generic' ? new ProcessError(err.message, result) : err
  }
  options.onProgress?.(1, options.durationSec ?? 0)
}
