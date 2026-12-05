/**
 * Groq's audio quota (D-025, research/cloud-transcription.md).
 *
 * Transcription responses carry undocumented headers: `x-ratelimit-limit-audio-seconds`
 * (the hourly allowance), `…-remaining-audio-seconds` and `…-reset-audio-seconds`. The
 * allowance refills continuously at `limit / 3600` audio seconds per second (measured
 * 2026-11-10). Nothing reports the daily limit; a 429 is the only sign of it.
 *
 * The headers may disappear; everything here tolerates their absence.
 */

/** Groq's free plan allowance per hour, as of 2026-11-10. A limit at or under it reads as the free plan. */
export const GROQ_FREE_AUDIO_SECONDS_PER_HOUR = 7200

/** Groq bills at least this many seconds per request. */
export const GROQ_MIN_BILLED_SECONDS = 10

/** About $0.04 per hour of audio for whisper-large-v3-turbo (2026-11-10). */
export const GROQ_USD_PER_AUDIO_HOUR = 0.04

export interface QuotaHeaders {
  limitAudioSec: number | null
  remainingAudioSec: number | null
  resetAudioSec: number | null
  limitRequests: number | null
  remainingRequests: number | null
  resetRequestsSec: number | null
  /** From `retry-after` (seconds), only on a 429. */
  retryAfterSec: number | null
}

/**
 * Parses Groq's reset durations: "7.5s", "2m30.5s", "1h2m3s", "120ms". Plain numbers are
 * seconds. Returns null for anything else.
 */
export function parseDuration(value: string | null | undefined): number | null {
  if (value == null) return null
  const v = value.trim()
  if (!v) return null
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v)
  const re = /(\d+(?:\.\d+)?)(ms|h|m|s)/g
  let total = 0
  let consumed = 0
  for (let m = re.exec(v); m; m = re.exec(v)) {
    const n = Number(m[1])
    total += m[2] === 'h' ? n * 3600 : m[2] === 'm' ? n * 60 : m[2] === 'ms' ? n / 1000 : n
    consumed += m[0].length
  }
  return consumed === v.length ? total : null
}

function num(value: string | null | undefined): number | null {
  if (value == null || value.trim() === '') return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** Reads the quota headers of one response (any `Headers`-like object). */
export function parseQuotaHeaders(h: { get(name: string): string | null }): QuotaHeaders {
  return {
    limitAudioSec: num(h.get('x-ratelimit-limit-audio-seconds')),
    remainingAudioSec: num(h.get('x-ratelimit-remaining-audio-seconds')),
    resetAudioSec: parseDuration(h.get('x-ratelimit-reset-audio-seconds')),
    limitRequests: num(h.get('x-ratelimit-limit-requests')),
    remainingRequests: num(h.get('x-ratelimit-remaining-requests')),
    resetRequestsSec: parseDuration(h.get('x-ratelimit-reset-requests')),
    retryAfterSec: parseDuration(h.get('retry-after')),
  }
}

export function isFreePlan(limitAudioSec: number | null): boolean | null {
  if (limitAudioSec == null) return null
  return limitAudioSec <= GROQ_FREE_AUDIO_SECONDS_PER_HOUR
}

export function billedSeconds(audioSec: number): number {
  return Math.max(GROQ_MIN_BILLED_SECONDS, audioSec)
}

/** A point-in-time reading of the allowance, kept between runs (settings) and during one. */
export interface QuotaSnapshot {
  limitAudioSec: number
  remainingAudioSec: number
  /** Epoch ms when it was read. */
  at: number
}

/** The allowance available at `now`, counting the refill since the snapshot. */
export function availableAt(s: QuotaSnapshot, now: number): number {
  const refill = (Math.max(0, now - s.at) / 1000) * (s.limitAudioSec / 3600)
  return Math.min(s.limitAudioSec, s.remainingAudioSec + refill)
}

/** Seconds to wait until `audioSec` fits in the allowance (0 if it already does). */
export function waitFor(s: QuotaSnapshot, audioSec: number, now: number): number {
  const need = Math.min(audioSec, s.limitAudioSec) - availableAt(s, now)
  if (need <= 0) return 0
  return need / (s.limitAudioSec / 3600)
}

/**
 * Tracks the allowance during a run with several requests in flight: each request
 * reserves its seconds when it starts, and each response's headers replace the estimate
 * (minus what other requests still have in flight).
 */
export class QuotaTracker {
  private snapshot: QuotaSnapshot | null
  private inFlight = 0

  constructor(
    initial: QuotaSnapshot | null,
    private readonly now: () => number = Date.now,
  ) {
    this.snapshot = initial
  }

  /** Null until a response (or a saved snapshot) told us the limit. */
  get limit(): number | null {
    return this.snapshot?.limitAudioSec ?? null
  }

  current(): QuotaSnapshot | null {
    if (!this.snapshot) return null
    const t = this.now()
    return {
      limitAudioSec: this.snapshot.limitAudioSec,
      remainingAudioSec: Math.max(0, availableAt(this.snapshot, t) - this.inFlight),
      at: t,
    }
  }

  /** Seconds to wait before sending `audioSec` more. 0 when unknown (try, and let a 429 say). */
  waitBeforeSending(audioSec: number): number {
    const s = this.current()
    return s ? waitFor(s, billedSeconds(audioSec), s.at) : 0
  }

  reserve(audioSec: number): void {
    this.inFlight += billedSeconds(audioSec)
  }

  /** A request finished (or failed); `headers` is null when the response had none. */
  settle(audioSec: number, headers: QuotaHeaders | null, charged: boolean): void {
    this.inFlight = Math.max(0, this.inFlight - billedSeconds(audioSec))
    const t = this.now()
    if (headers?.limitAudioSec != null && headers.remainingAudioSec != null) {
      this.snapshot = {
        limitAudioSec: headers.limitAudioSec,
        remainingAudioSec: headers.remainingAudioSec,
        at: t,
      }
    } else if (charged && this.snapshot) {
      const avail = availableAt(this.snapshot, t)
      this.snapshot = {
        ...this.snapshot,
        remainingAudioSec: Math.max(0, avail - billedSeconds(audioSec)),
        at: t,
      }
    }
  }
}
