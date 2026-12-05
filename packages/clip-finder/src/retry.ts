/**
 * Retries with exponential backoff for transient failures (429, 5xx, timeouts, network
 * blips), a per-attempt timeout, and cancellation through an AbortSignal. The AI SDK's
 * own retries are turned off (`maxRetries: 0`) so this is the only retry layer.
 */
import { ClipFinderError, classifyError, type ErrorContext } from './errors'

export interface RetryOptions {
  /** Total attempts for transient errors (default 4: one try plus three retries). */
  maxAttempts?: number
  /** First backoff delay (default 1 s); doubles each retry, with ±25% jitter. */
  baseDelayMs?: number
  /** Longest single backoff delay (default 30 s). A longer `retry-after` fails fast. */
  maxDelayMs?: number
  /** Per-attempt timeout (default 3 min; the direct runner uses 10 min for Ollama). */
  timeoutMs?: number
  /** Retry an attempt that timed out (default true; the direct runner turns it off for local models). */
  retryTimeouts?: boolean
  /** Injectable sleep, for tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  /** Injectable randomness for jitter, for tests. */
  random?: () => number
  /** Called before each retry (for logging or progress). */
  onRetry?: (info: { attempt: number; delayMs: number; error: ClipFinderError }) => void
}

export const DEFAULT_TIMEOUT_MS = 180_000

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ClipFinderError('cancelled', 'Clip finding was cancelled.'))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new ClipFinderError('cancelled', 'Clip finding was cancelled.'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Runs `fn` with a fresh per-attempt AbortSignal (aborted on timeout or when `signal`
 * aborts) and retries transient failures. Always throws a `ClipFinderError`.
 */
export async function withRetries<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  ctx: ErrorContext & { signal?: AbortSignal | undefined },
  options: RetryOptions = {},
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 4)
  const baseDelay = options.baseDelayMs ?? 1000
  const maxDelay = options.maxDelayMs ?? 30_000
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const sleep = options.sleep ?? defaultSleep
  const random = options.random ?? Math.random
  const outer = ctx.signal

  for (let attempt = 1; ; attempt++) {
    if (outer?.aborted) {
      throw new ClipFinderError('cancelled', 'Clip finding was cancelled.', {
        provider: ctx.provider,
      })
    }
    const controller = new AbortController()
    let timedOut = false
    const onAbort = () => controller.abort(outer?.reason)
    outer?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new ClipFinderError('timeout', 'The AI provider took too long.'))
    }, timeoutMs)

    let error: ClipFinderError
    try {
      return await fn(controller.signal)
    } catch (raw) {
      if (outer?.aborted) {
        error = new ClipFinderError('cancelled', 'Clip finding was cancelled.', {
          provider: ctx.provider,
        })
      } else if (timedOut) {
        error = new ClipFinderError(
          'timeout',
          `The AI provider didn't answer within ${Math.round(timeoutMs / 1000)} s.`,
          { provider: ctx.provider },
        )
      } else {
        error = classifyError(raw, ctx)
      }
    } finally {
      clearTimeout(timer)
      outer?.removeEventListener('abort', onAbort)
    }

    if (!error.retryable || attempt >= maxAttempts) throw error
    if (error.kind === 'timeout' && options.retryTimeouts === false) throw error
    let delayMs = Math.min(maxDelay, baseDelay * 2 ** (attempt - 1)) * (0.75 + random() * 0.5)
    if (error.retryAfterMs !== undefined) {
      // The provider said when to come back. Waiting much longer than our cap isn't worth it.
      if (error.retryAfterMs > maxDelay * 2) throw error
      delayMs = Math.max(delayMs, error.retryAfterMs)
    }
    delayMs = Math.round(delayMs)
    options.onRetry?.({ attempt, delayMs, error })
    await sleep(delayMs, outer)
  }
}
