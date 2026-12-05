/**
 * Typed clip-finder errors. The app turns `kind` into a translated message with a next
 * step ("Your API key was rejected. Check it in Settings."); `message` is for developers
 * and logs.
 *
 * Privacy (D-017): these errors never carry the original provider error as `cause`,
 * because the AI SDK's errors include the request body (the transcript). Only a short,
 * redacted summary of the provider's reply is kept in `detail`.
 */
import { APICallError, LoadAPIKeyError, NoObjectGeneratedError, RetryError } from 'ai'

export const CLIP_FINDER_ERROR_KINDS = [
  /** The provider needs an API key and none was given. */
  'missing-key',
  /** The configuration can't work (no base URL for a custom endpoint, unknown prompt version…). */
  'invalid-config',
  /** 401/403: the key is wrong, revoked, or lacks access. */
  'key-rejected',
  /** The account has no credit or quota left (retrying won't help). */
  'quota-exceeded',
  /** 429 after retries. */
  'rate-limited',
  /** No reply in time, after retries. */
  'timeout',
  /** Offline, DNS failure, connection reset… after retries. */
  'network',
  /** Nothing is listening on the local Ollama (or other local server) address. */
  'ollama-not-running',
  /** The model ID doesn't exist for this provider (or isn't pulled in Ollama). */
  'model-not-found',
  /** The prompt is longer than the model's context window. */
  'context-too-long',
  /** 5xx from the provider, after retries. */
  'server-error',
  /** The model's reply couldn't be used, even after one repair retry. */
  'invalid-output',
  /** The caller aborted. */
  'cancelled',
  'unknown',
] as const
export type ClipFinderErrorKind = (typeof CLIP_FINDER_ERROR_KINDS)[number]

/** Kinds worth retrying with backoff. */
const RETRYABLE: ReadonlySet<ClipFinderErrorKind> = new Set([
  'rate-limited',
  'timeout',
  'network',
  'server-error',
])

export interface ClipFinderErrorInit {
  status?: number
  provider?: string
  /** Short, redacted summary of the provider's reply. */
  detail?: string
  /** Delay the provider asked for (`retry-after`), in ms. */
  retryAfterMs?: number
}

export class ClipFinderError extends Error {
  override readonly name = 'ClipFinderError'
  readonly kind: ClipFinderErrorKind
  readonly status?: number
  readonly provider?: string
  readonly detail?: string
  readonly retryAfterMs?: number

  constructor(kind: ClipFinderErrorKind, message: string, init: ClipFinderErrorInit = {}) {
    super(message)
    this.kind = kind
    if (init.status !== undefined) this.status = init.status
    if (init.provider !== undefined) this.provider = init.provider
    if (init.detail !== undefined) this.detail = init.detail
    if (init.retryAfterMs !== undefined) this.retryAfterMs = init.retryAfterMs
  }

  get retryable(): boolean {
    return RETRYABLE.has(this.kind)
  }
}

export function isClipFinderError(error: unknown): error is ClipFinderError {
  return error instanceof ClipFinderError
}

export interface ErrorContext {
  provider: string
  baseUrl?: string
  /** Secrets to scrub from any text kept in the error. */
  secrets?: readonly (string | undefined)[]
}

const KEY_PATTERNS = [
  /sk-[A-Za-z0-9_-]{8,}/g, // OpenAI, Anthropic (sk-ant-…), OpenRouter (sk-or-…)
  /AIza[0-9A-Za-z_-]{20,}/g, // Google
]

/** Removes API keys (given ones and anything key-shaped) from text. */
export function redact(text: string, secrets: readonly (string | undefined)[] = []): string {
  let out = text
  for (const s of secrets) {
    if (s && s.length >= 6) out = out.split(s).join('[redacted]')
  }
  for (const p of KEY_PATTERNS) out = out.replace(p, '[redacted]')
  return out
}

function summarize(text: string | undefined, ctx: ErrorContext): string | undefined {
  if (!text) return undefined
  const oneLine = redact(text, ctx.secrets).replace(/\s+/g, ' ').trim()
  return oneLine.length > 300 ? `${oneLine.slice(0, 297)}...` : oneLine
}

/** `retry-after` (seconds or an HTTP date) or `retry-after-ms`, in ms. */
export function parseRetryAfter(
  headers: Record<string, string> | undefined,
  now = Date.now(),
): number | undefined {
  if (!headers) return undefined
  const get = (name: string) => {
    for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === name) return v
    return undefined
  }
  const ms = get('retry-after-ms')
  if (ms && Number.isFinite(Number(ms))) return Math.max(0, Number(ms))
  const ra = get('retry-after')
  if (!ra) return undefined
  if (/^\d+(\.\d+)?$/.test(ra.trim())) return Math.max(0, Number(ra) * 1000)
  const date = Date.parse(ra)
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined
}

const LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0)$/i

function isLocalUrl(url: string | undefined): boolean {
  if (!url) return false
  try {
    return LOCAL_HOST.test(new URL(url).hostname)
  } catch {
    return false
  }
}

function errorCodes(error: unknown): string[] {
  const codes: string[] = []
  const seen = new Set<unknown>()
  let cur: unknown = error
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur)
    const code = (cur as { code?: unknown }).code
    if (typeof code === 'string') codes.push(code)
    const errno = (cur as { errno?: unknown }).errno
    if (typeof errno === 'string') codes.push(errno)
    // AggregateError (Node's happy-eyeballs connect) keeps the real errors in `errors`.
    const errors = (cur as { errors?: unknown }).errors
    if (Array.isArray(errors)) for (const e of errors) codes.push(...errorCodes(e))
    cur = (cur as { cause?: unknown }).cause
  }
  return codes
}

const TIMEOUT_CODES = new Set([
  'ETIMEDOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
])

function fromApiCallError(error: APICallError, ctx: ErrorContext): ClipFinderError {
  const status = error.statusCode
  const body = `${error.message} ${error.responseBody ?? ''}`
  const detail = summarize(error.responseBody || error.message, ctx)
  const base = { status, provider: ctx.provider, detail } as ClipFinderErrorInit
  const local = isLocalUrl(error.url) || isLocalUrl(ctx.baseUrl) || ctx.provider === 'ollama'

  if (status === undefined) {
    const codes = errorCodes(error)
    if (local && (codes.includes('ECONNREFUSED') || codes.includes('ConnectionRefused'))) {
      return new ClipFinderError(
        'ollama-not-running',
        `Nothing is listening at ${ctx.baseUrl ?? error.url}. Is Ollama running?`,
        base,
      )
    }
    if (codes.some((c) => TIMEOUT_CODES.has(c))) {
      return new ClipFinderError('timeout', 'The connection to the AI provider timed out.', base)
    }
    return new ClipFinderError('network', 'Could not reach the AI provider.', base)
  }

  if (status < 400) {
    // A 2xx/3xx the SDK couldn't read: usually a base URL that isn't an AI API.
    return new ClipFinderError(
      'invalid-config',
      "The endpoint's reply wasn't an AI API response. Check the base URL.",
      base,
    )
  }
  if (status === 401 || status === 403) {
    return new ClipFinderError('key-rejected', `The ${ctx.provider} API key was rejected.`, base)
  }
  if (
    status === 402 ||
    /insufficient_quota|credit balance|out of credits|billing_hard_limit/i.test(body)
  ) {
    return new ClipFinderError(
      'quota-exceeded',
      `The ${ctx.provider} account has no credit or quota left.`,
      base,
    )
  }
  if (
    status === 400 &&
    /api[ _-]?key (not valid|invalid)|invalid api[ _-]?key|API_KEY_INVALID/i.test(body)
  ) {
    return new ClipFinderError('key-rejected', `The ${ctx.provider} API key was rejected.`, base)
  }
  if (
    /context[ _-]?length|context window|maximum context|too many tokens|prompt is too long|input is too long|exceeds the context/i.test(
      body,
    )
  ) {
    return new ClipFinderError(
      'context-too-long',
      'The transcript chunk is too long for this model.',
      base,
    )
  }
  if (
    status === 404 ||
    (status === 400 &&
      /model/i.test(body) &&
      /not (be )?found|does not exist|not a valid model|invalid model|unknown model|no such model/i.test(
        body,
      ))
  ) {
    if (status === 404 && !/model/i.test(body)) {
      return new ClipFinderError(
        'invalid-config',
        'The AI endpoint was not found. Check the base URL.',
        base,
      )
    }
    return new ClipFinderError(
      'model-not-found',
      'The model was not found for this provider.',
      base,
    )
  }
  if (status === 408) return new ClipFinderError('timeout', 'The AI provider timed out.', base)
  if (status === 429) {
    const retryAfterMs = parseRetryAfter(error.responseHeaders)
    return new ClipFinderError('rate-limited', 'The AI provider is rate limiting requests.', {
      ...base,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    })
  }
  if (status >= 500) {
    return new ClipFinderError('server-error', `The AI provider failed (HTTP ${status}).`, base)
  }
  return new ClipFinderError('unknown', `The AI provider returned HTTP ${status}.`, base)
}

/** Maps any error thrown while calling a model to a typed `ClipFinderError`. */
export function classifyError(error: unknown, ctx: ErrorContext): ClipFinderError {
  if (error instanceof ClipFinderError) return error
  if (RetryError.isInstance(error)) return classifyError(error.lastError, ctx)
  if (APICallError.isInstance(error)) return fromApiCallError(error, ctx)
  if (LoadAPIKeyError.isInstance(error)) {
    return new ClipFinderError('missing-key', `No API key for ${ctx.provider}.`, {
      provider: ctx.provider,
    })
  }
  if (NoObjectGeneratedError.isInstance(error)) {
    return new ClipFinderError('invalid-output', 'The model reply was not valid clip data.', {
      provider: ctx.provider,
    })
  }
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return new ClipFinderError(
      error.name === 'TimeoutError' ? 'timeout' : 'cancelled',
      error.message,
      {
        provider: ctx.provider,
      },
    )
  }
  if (error instanceof TypeError && /fetch failed|failed to fetch|network/i.test(error.message)) {
    const codes = errorCodes(error)
    if (isLocalUrl(ctx.baseUrl) && codes.includes('ECONNREFUSED')) {
      return new ClipFinderError(
        'ollama-not-running',
        'Nothing is listening on the local server.',
        {
          provider: ctx.provider,
        },
      )
    }
    return new ClipFinderError('network', 'Could not reach the AI provider.', {
      provider: ctx.provider,
    })
  }
  const message = error instanceof Error ? error.message : String(error)
  return new ClipFinderError('unknown', summarize(message, ctx) ?? 'Unknown error', {
    provider: ctx.provider,
  })
}
