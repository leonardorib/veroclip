/**
 * Cloud speech-to-text through an OpenAI-compatible `/audio/transcriptions` endpoint
 * (D-025): Groq by default; another Whisper host is a different base URL and model.
 *
 * Plain Node (fetch, FormData), no Electron. Runs in the main process only; the key
 * never leaves it and is never logged.
 */
import { z } from 'zod'
import { parseQuotaHeaders, type QuotaHeaders } from './quota'

export const GROQ_BASE_URL = 'https://api.groq.com/openai/v1'
export const GROQ_MODEL = 'whisper-large-v3-turbo'
export const GROQ_ENGINE_NAME = 'groq'

export const CLOUD_ERROR_CODES = [
  /** 401/403: the key is wrong or revoked. */
  'unauthorized',
  /** 429: an hourly or daily limit; `retryAfterSec` says how long. */
  'rate-limited',
  /** 400 `blocked_api_access`: the account's monthly spend cap. */
  'spend-cap',
  /** 413: the file is over the size limit (a bug on our side: windows are small). */
  'too-large',
  'bad-request',
  /** 5xx and 498 (capacity): retry later. Groq doesn't bill them. */
  'server',
  /** No connection, DNS, TLS. */
  'network',
  'timeout',
  /** The response didn't have the expected shape (no word timings, not JSON). */
  'bad-response',
  'cancelled',
] as const
export type CloudErrorCode = (typeof CLOUD_ERROR_CODES)[number]

export class CloudSttError extends Error {
  override name = 'CloudSttError'
  constructor(
    readonly code: CloudErrorCode,
    message: string,
    readonly status: number | null = null,
    readonly quota: QuotaHeaders | null = null,
  ) {
    super(message)
  }

  get retryAfterSec(): number | null {
    return this.quota?.retryAfterSec ?? null
  }

  /** Worth retrying the same request later. */
  get transient(): boolean {
    return this.code === 'server' || this.code === 'network' || this.code === 'timeout'
  }
}

export interface CloudSttConfig {
  baseUrl: string
  model: string
  apiKey: string
  fetch?: typeof fetch
  /** Per-request timeout (default 3 minutes). */
  timeoutMs?: number
}

export interface CloudSttRequest {
  audio: Uint8Array
  filename: string
  mime: string
  /** ISO 639-1 ('pt', 'en'). */
  language: string
  temperature?: number
  signal?: AbortSignal
}

/** Times are seconds from the start of the uploaded file. */
export interface CloudWord {
  text: string
  start: number
  end: number
}

export interface CloudSttResult {
  text: string
  words: CloudWord[]
  /** The audio duration the provider saw, seconds. */
  duration: number | null
  quota: QuotaHeaders
}

const ResponseSchema = z.object({
  text: z.string(),
  duration: z.number().nonnegative().optional(),
  words: z.array(
    z.object({ word: z.string(), start: z.number().nonnegative(), end: z.number().nonnegative() }),
  ),
})

const ErrorBodySchema = z
  .object({
    error: z
      .object({ message: z.string().optional(), type: z.string().optional() })
      .passthrough()
      .optional(),
  })
  .passthrough()

function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path}`
}

function combineSignals(signal: AbortSignal | undefined, timeoutMs: number) {
  const timeout = AbortSignal.timeout(timeoutMs)
  return { timeout, signal: signal ? AbortSignal.any([signal, timeout]) : timeout }
}

async function errorFromResponse(res: Response, quota: QuotaHeaders): Promise<CloudSttError> {
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    // Not JSON; the status says enough.
  }
  const parsed = ErrorBodySchema.safeParse(body)
  const err = parsed.success ? parsed.data.error : undefined
  const code = typeof err?.code === 'string' ? err.code : ''
  const message = err?.message ?? ''
  const s = res.status
  const detail = `HTTP ${s}${code ? ` ${code}` : ''}`
  if (s === 401 || s === 403) return new CloudSttError('unauthorized', detail, s, quota)
  if (s === 429) return new CloudSttError('rate-limited', detail, s, quota)
  if (s === 413) return new CloudSttError('too-large', detail, s, quota)
  if (s === 400 && (code === 'blocked_api_access' || /blocked_api_access/.test(message)))
    return new CloudSttError('spend-cap', detail, s, quota)
  if (s === 498 || s >= 500) return new CloudSttError('server', detail, s, quota)
  return new CloudSttError('bad-request', detail, s, quota)
}

function thrownToError(err: unknown, timeout: AbortSignal, user?: AbortSignal): CloudSttError {
  if (user?.aborted) return new CloudSttError('cancelled', 'cancelled')
  if (timeout.aborted) return new CloudSttError('timeout', 'request timed out')
  const e = err as Error
  return new CloudSttError('network', e?.message ?? 'network error')
}

export class CloudSttClient {
  private readonly fetch: typeof fetch

  constructor(private readonly config: CloudSttConfig) {
    this.fetch = config.fetch ?? globalThis.fetch
  }

  get model(): string {
    return this.config.model
  }

  /** Transcribes one file with word timestamps. Throws `CloudSttError`. */
  async transcribe(req: CloudSttRequest): Promise<CloudSttResult> {
    const form = new FormData()
    // `file` must come first: when it follows `model`, Groq leaves out the headers that
    // report the audio allowance (2026-11-11).
    form.append('file', new Blob([req.audio], { type: req.mime }), req.filename)
    form.append('model', this.config.model)
    form.append('response_format', 'verbose_json')
    form.append('timestamp_granularities[]', 'word')
    form.append('language', req.language)
    form.append('temperature', String(req.temperature ?? 0))
    const { timeout, signal } = combineSignals(req.signal, this.config.timeoutMs ?? 180_000)
    let res: Response
    try {
      res = await this.fetch(joinUrl(this.config.baseUrl, 'audio/transcriptions'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.config.apiKey}` },
        body: form,
        signal,
      })
    } catch (err) {
      throw thrownToError(err, timeout, req.signal)
    }
    const quota = parseQuotaHeaders(res.headers)
    if (!res.ok) throw await errorFromResponse(res, quota)
    let body: unknown
    try {
      body = await res.json()
    } catch (err) {
      if (req.signal?.aborted || timeout.aborted) throw thrownToError(err, timeout, req.signal)
      throw new CloudSttError('bad-response', 'response is not JSON', res.status, quota)
    }
    const parsed = ResponseSchema.safeParse(body)
    if (!parsed.success)
      throw new CloudSttError('bad-response', 'no word timings in the response', res.status, quota)
    return {
      text: parsed.data.text,
      words: parsed.data.words.map((w) => ({ text: w.word.trim(), start: w.start, end: w.end })),
      duration: parsed.data.duration ?? null,
      quota,
    }
  }

  /** Cheap key check (lists models; not billed). Throws `CloudSttError`. */
  async checkKey(signal?: AbortSignal): Promise<void> {
    const t = combineSignals(signal, this.config.timeoutMs ?? 30_000)
    let res: Response
    try {
      res = await this.fetch(joinUrl(this.config.baseUrl, 'models'), {
        headers: { Authorization: `Bearer ${this.config.apiKey}` },
        signal: t.signal,
      })
    } catch (err) {
      throw thrownToError(err, t.timeout, signal)
    }
    if (!res.ok) throw await errorFromResponse(res, parseQuotaHeaders(res.headers))
  }
}
