/**
 * Cloud and local transcription on one window grid (D-025).
 *
 * The audio is cut into fixed, overlapping windows (the same 10-minute windows as local
 * transcription). Groq takes windows from the start as its allowance allows; Parakeet
 * takes windows from the end when the cloud wouldn't reach them sooner; they meet in the
 * middle. When Groq stops (bad key, spend cap, daily limit, offline), Parakeet takes the
 * rest. The video always finishes unless both engines fail.
 *
 * Pure scheduling: the engines are injected, so tests drive it with fakes and fake timers.
 */
import type { Word } from '@veroclip/core'
import type { CloudErrorCode } from './cloud/client'
import { CloudSttError } from './cloud/client'
import { isFreePlan, type QuotaHeaders, type QuotaTracker } from './cloud/quota'
import { chooseCut, OVERLAP_SEC, WINDOW_SEC } from './windowed'

/** How much audio before a cut the next window must have (voice detection context). */
const LEAD_IN_SEC = 2
/** A 429 asking to wait longer than this is the daily limit, not the hourly one. */
export const DAILY_LIMIT_RETRY_SEC = 15 * 60
const TRANSIENT_RETRIES_MS = [2_000, 8_000, 30_000]

export interface GridWindow {
  index: number
  startSec: number
  endSec: number
}

/** Fixed windows over `[from, to)`: starts every `windowSec`, each `overlapSec` longer. */
export function planGrid(
  from: number,
  to: number,
  windowSec = WINDOW_SEC,
  overlapSec = OVERLAP_SEC,
): GridWindow[] {
  if (to - from <= windowSec + overlapSec) return [{ index: 0, startSec: from, endSec: to }]
  const out: GridWindow[] = []
  for (let k = 0; ; k++) {
    const startSec = from + k * windowSec
    const endSec = Math.min(to, startSec + windowSec + overlapSec)
    out.push({ index: k, startSec, endSec })
    if (endSec >= to) break
  }
  return out
}

export type EngineKind = 'cloud' | 'local'

export interface WindowWords {
  words: Word[]
  engine: EngineKind
}

export interface StitchedPart {
  start: number
  end: number
  engine: EngineKind
}

/**
 * The middle of the longest silence between speech regions whose middle lies in
 * [from, to], or null when there's none.
 */
export function silenceCut(
  speech: readonly (readonly [number, number])[],
  from: number,
  to: number,
): number | null {
  let best = -1
  let cut: number | null = null
  for (let i = 0; i + 1 < speech.length; i++) {
    const gapStart = speech[i]![1]
    const gapEnd = speech[i + 1]![0]
    const mid = (gapStart + gapEnd) / 2
    if (mid < from || mid > to) continue
    if (gapEnd - gapStart > best) {
      best = gapEnd - gapStart
      cut = mid
    }
  }
  return cut
}

const normWord = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '')

const mid = (w: Word) => (w.start + w.end) / 2

/** How far apart two windows' timings of the same word may be (seen: ~2 s near a request's end). */
const ALIGN_SLACK_SEC = 5
/** A switch point needs this many consecutive matching words, so a lone "de" can't anchor it. */
const ALIGN_RUN = 3
/** Preferred switch point: this far into the next window. */
const SWITCH_AFTER_SEC = 5

/**
 * Where to switch from window `a` to window `b` in their overlap: aligned by text, so a
 * word both windows heard is kept once even when they time it differently. Returns the
 * last index kept from `a` and the first index kept from `b`, or null when the texts
 * don't line up (then a time cut is used).
 */
export function alignSwitch(
  a: readonly Word[],
  b: readonly Word[],
  from: number,
  to: number,
  target: number,
): { lastA: number; firstB: number } | null {
  const ia: number[] = []
  const ib: number[] = []
  a.forEach((w, i) => {
    if (mid(w) >= from && mid(w) <= to && normWord(w.text)) ia.push(i)
  })
  b.forEach((w, i) => {
    if (mid(w) >= from - ALIGN_SLACK_SEC && mid(w) <= to + ALIGN_SLACK_SEC && normWord(w.text))
      ib.push(i)
  })
  if (!ia.length || !ib.length) return null
  const ta = ia.map((i) => normWord(a[i]!.text))
  const tb = ib.map((i) => normWord(b[i]!.text))
  const n = ta.length
  const m = tb.length
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i]![j] =
        ta[i] === tb[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
  const pairs: [number, number][] = []
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (ta[i] === tb[j]) {
      pairs.push([i, j])
      i++
      j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++
    else j++
  }
  // Pairs inside a run of consecutive matches (in both sequences).
  let best: [number, number] | null = null
  let bestDist = Number.POSITIVE_INFINITY
  for (let p = 0; p < pairs.length; p++) {
    let lo = p
    while (
      lo > 0 &&
      pairs[lo - 1]![0] === pairs[lo]![0] - 1 &&
      pairs[lo - 1]![1] === pairs[lo]![1] - 1
    )
      lo--
    let hi = p
    while (
      hi + 1 < pairs.length &&
      pairs[hi + 1]![0] === pairs[hi]![0] + 1 &&
      pairs[hi + 1]![1] === pairs[hi]![1] + 1
    )
      hi++
    if (hi - lo + 1 < ALIGN_RUN) continue
    const [i, j] = pairs[p]!
    const dist = Math.abs(mid(a[ia[i]!]!) - target)
    if (dist < bestDist) {
      bestDist = dist
      best = [ia[i]!, ib[j]!]
    }
  }
  return best ? { lastA: best[0], firstB: best[1] + 1 } : null
}

/**
 * Joins the windows' words. Between two windows, in their overlap (away from both
 * windows' edges):
 * 1. the words are aligned by text, and the switch happens at a word both heard
 *    (nearest the longest silence), so nothing is lost or counted twice even when the
 *    windows time words differently: Whisper can be ~2 s off near a request's end;
 * 2. if the texts don't line up, a time cut: the longest silence between `speech`
 *    regions (voice detection), else the longest gap between words; words are assigned
 *    by their middle (with `speech`) or their start.
 */
export function stitchGrid(
  windows: readonly GridWindow[],
  results: ReadonlyMap<number, WindowWords>,
  speech?: readonly (readonly [number, number])[],
): { words: Word[]; parts: StitchedPart[] } {
  const bySpeech = !!speech?.length
  const at = (w: Word) => (bySpeech ? mid(w) : w.start)
  const words: Word[] = []
  const parts: StitchedPart[] = []
  const lists = windows.map((w) => {
    const r = results.get(w.index)
    if (!r) throw new Error(`window ${w.index} has no result`)
    return r
  })
  // Index of the first word each window keeps (from the previous boundary).
  let first = 0
  let partStart = windows[0]?.startSec ?? 0
  for (let k = 0; k < windows.length; k++) {
    const w = windows[k]!
    const r = lists[k]!
    const next = windows[k + 1]
    let last = r.words.length - 1
    let nextFirst = 0
    let partEnd = w.endSec
    if (next) {
      const from = next.startSec + LEAD_IN_SEC
      const to = Math.max(from, w.endSec - 5)
      const timeCut =
        (bySpeech ? silenceCut(speech!, from, to) : null) ?? chooseCut(r.words, from, to)
      const nr = lists[k + 1]!
      // Switch early in the overlap: Whisper's timings get worse toward the end of a
      // request (seen ~2 s off 11 s before the end), and the next window is fine a few
      // seconds after its start.
      const sw = alignSwitch(r.words, nr.words, from, to, next.startSec + SWITCH_AFTER_SEC)
      if (sw && sw.lastA >= first) {
        last = sw.lastA
        nextFirst = sw.firstB
        const after = nr.words[sw.firstB]
        partEnd = after ? (r.words[last]!.end + after.start) / 2 : r.words[last]!.end
      } else {
        last = -1
        for (let i = 0; i < r.words.length; i++) if (at(r.words[i]!) < timeCut) last = i
        nextFirst = nr.words.findIndex((x) => at(x) >= timeCut)
        if (nextFirst < 0) nextFirst = nr.words.length
        partEnd = timeCut
      }
    }
    for (let i = first; i <= last; i++) {
      const x = r.words[i]!
      // Keep starts in order across a switch (two windows' clocks can disagree).
      const prev = words.at(-1)
      if (prev && x.start < prev.start)
        words.push({ ...x, start: prev.start, end: Math.max(x.end, prev.start) })
      else words.push(x)
    }
    parts.push({ start: partStart, end: partEnd, engine: r.engine })
    partStart = partEnd
    first = nextFirst
  }
  return { words, parts }
}

export interface CloudWindowResult {
  words: Word[]
  quota: QuotaHeaders | null
}

export type CloudStopReason = 'unauthorized' | 'spend-cap' | 'daily-limit' | 'offline' | 'failed'

export type CloudNotice =
  | {
      kind: 'waiting'
      /** Seconds until the allowance covers the next window. */
      seconds: number
      limitAudioSec: number | null
      freePlan: boolean | null
    }
  | { kind: 'resumed' }
  | { kind: 'stopped'; reason: CloudStopReason }

export interface HybridProgress {
  fraction: number
  totalSec: number
  cloudSec: number
  localSec: number
}

export interface HybridOptions {
  windows: readonly GridWindow[]
  /** One window through the cloud. Throws `CloudSttError`. */
  cloud: (
    w: GridWindow,
    o: { signal: AbortSignal; temperature: number },
  ) => Promise<CloudWindowResult>
  /** One window through Parakeet, or null when the models aren't installed. */
  local:
    | ((w: GridWindow, o: { signal: AbortSignal; onProgress(f: number): void }) => Promise<Word[]>)
    | null
  quota: QuotaTracker
  /** Seconds of local work per second of audio on this machine. */
  localRtf: number
  /** Whether a cloud window's words look right (no loop, enough words). */
  accept?: (w: GridWindow, words: Word[]) => boolean | Promise<boolean>
  concurrency?: number
  signal?: AbortSignal
  onProgress?(p: HybridProgress): void
  onNotice?(n: CloudNotice): void
  onWindow?(w: GridWindow, engine: EngineKind, error?: CloudErrorCode): void
}

export interface HybridResult {
  results: Map<number, WindowWords>
  cloudSec: number
  localSec: number
  cloudStopped: CloudStopReason | null
  /** The last quota headers seen (for the settings snapshot and the plan hint). */
  lastQuota: QuotaHeaders | null
}

export class HybridFailure extends Error {
  override name = 'HybridFailure'
  constructor(
    readonly reason: CloudStopReason | 'local-failed',
    message: string,
  ) {
    super(message)
  }
}

type State = 'pending' | 'cloud' | 'local' | 'done'

class Cancelled extends Error {
  override name = 'Cancelled'
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Cancelled())
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(new Cancelled())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export async function transcribeHybrid(o: HybridOptions): Promise<HybridResult> {
  const controller = new AbortController()
  const outer = o.signal
  const onOuterAbort = () => controller.abort()
  if (outer?.aborted) controller.abort()
  else outer?.addEventListener('abort', onOuterAbort, { once: true })
  const signal = controller.signal

  const windows = [...o.windows].sort((a, b) => a.startSec - b.startSec)
  const dur = (w: GridWindow) => w.endSec - w.startSec
  const totalSec = windows.reduce((n, w) => n + dur(w), 0)
  const state = new Map<number, State>(windows.map((w) => [w.index, 'pending']))
  /** Windows the cloud gave bad words for twice: only Parakeet may take them. */
  const localOnly = new Set<number>()
  /** Windows Parakeet failed on: only the cloud may take them. */
  const cloudOnly = new Set<number>()
  const results = new Map<number, WindowWords>()
  let cloudStopped: CloudStopReason | null = null
  let cloudLanesLeft = o.concurrency ?? 3
  let cloudSec = 0
  let localSec = 0
  let localPartial = 0
  let waitingNotice = false
  let lastQuota: QuotaHeaders | null = null
  let badRequests = 0
  /** Epoch ms until which the cloud can't send (a 429, or waiting for the allowance). */
  let cloudBlockedUntil = 0
  let fatal: Error | null = null

  // Wakes every lane when something changes.
  let wakers: (() => void)[] = []
  const changed = () => {
    const w = wakers
    wakers = []
    for (const f of w) f()
  }
  const waitChange = (ms: number) =>
    Promise.race([new Promise<void>((r) => wakers.push(r)), sleep(ms, signal)])

  const progress = () =>
    o.onProgress?.({
      fraction: Math.min(1, (cloudSec + localSec + localPartial) / Math.max(1e-9, totalSec)),
      totalSec,
      cloudSec,
      localSec: localSec + localPartial,
    })
  const pending = () => windows.filter((w) => state.get(w.index) === 'pending')
  const allDone = () => windows.every((w) => state.get(w.index) === 'done')
  const cloudAlive = () => cloudStopped === null && cloudLanesLeft > 0

  const finish = (w: GridWindow, words: Word[], engine: EngineKind) => {
    state.set(w.index, 'done')
    results.set(w.index, { words, engine })
    if (engine === 'cloud') cloudSec += dur(w)
    else localSec += dur(w)
    o.onWindow?.(w, engine)
    progress()
    changed()
  }

  const stopCloud = (reason: CloudStopReason) => {
    if (cloudStopped) return
    cloudStopped = reason
    o.onNotice?.({ kind: 'stopped', reason })
    changed()
  }

  let lastWaitingAt = 0
  const notifyWaiting = (seconds: number) => {
    // Once when the wait starts, then at most every 30 s (several lanes wait at once).
    if (waitingNotice && Date.now() - lastWaitingAt < 30_000) return
    waitingNotice = true
    lastWaitingAt = Date.now()
    const limit = o.quota.limit
    o.onNotice?.({ kind: 'waiting', seconds, limitAudioSec: limit, freePlan: isFreePlan(limit) })
  }

  const cloudLane = async (): Promise<void> => {
    try {
      while (!signal.aborted && cloudStopped === null) {
        const next = pending().find((w) => !localOnly.has(w.index))
        if (!next) {
          if (
            allDone() ||
            !windows.some((w) => state.get(w.index) !== 'done' && !localOnly.has(w.index))
          )
            return
          await waitChange(5_000)
          continue
        }
        const wait = o.quota.waitBeforeSending(dur(next))
        if (wait > 0) {
          cloudBlockedUntil = Date.now() + wait * 1000
          notifyWaiting(wait)
          await waitChange(Math.min(wait * 1000, 30_000))
          continue
        }
        if (waitingNotice) {
          waitingNotice = false
          o.onNotice?.({ kind: 'resumed' })
        }
        state.set(next.index, 'cloud')
        await runCloudWindow(next)
      }
    } finally {
      cloudLanesLeft--
      changed()
    }
  }

  const runCloudWindow = async (w: GridWindow): Promise<void> => {
    let temperature = 0
    let transient = 0
    for (;;) {
      o.quota.reserve(dur(w))
      try {
        const r = await o.cloud(w, { signal, temperature })
        o.quota.settle(dur(w), r.quota, true)
        lastQuota = r.quota ?? lastQuota
        if (!o.accept || (await o.accept(w, r.words))) {
          finish(w, r.words, 'cloud')
          return
        }
        // Whisper looped or lost the speech: once more with a little randomness, then
        // Parakeet (or keep it when Parakeet can't run).
        if (temperature === 0) {
          temperature = 0.4
          continue
        }
        if (o.local && !cloudOnly.has(w.index)) {
          localOnly.add(w.index)
          state.set(w.index, 'pending')
          changed()
        } else finish(w, r.words, 'cloud')
        return
      } catch (err) {
        if (signal.aborted) throw new Cancelled()
        if (!(err instanceof CloudSttError)) throw err
        o.quota.settle(dur(w), err.quota, false)
        if (err.quota) lastQuota = err.quota
        o.onWindow?.(w, 'cloud', err.code)
        const release = () => {
          state.set(w.index, 'pending')
          changed()
        }
        switch (err.code) {
          case 'cancelled':
            throw new Cancelled()
          case 'unauthorized':
            release()
            stopCloud('unauthorized')
            return
          case 'spend-cap':
            release()
            stopCloud('spend-cap')
            return
          case 'rate-limited': {
            const ra = err.retryAfterSec ?? 60
            release()
            if (ra > DAILY_LIMIT_RETRY_SEC) stopCloud('daily-limit')
            else {
              cloudBlockedUntil = Date.now() + ra * 1000
              notifyWaiting(ra)
              await waitChange(ra * 1000)
            }
            return
          }
          case 'server':
          case 'network':
          case 'timeout': {
            const delay = TRANSIENT_RETRIES_MS[transient++]
            if (delay === undefined) {
              release()
              stopCloud(err.code === 'network' ? 'offline' : 'failed')
              return
            }
            await sleep(delay, signal)
            continue
          }
          default: {
            // A request the provider rejects (bad-request, too-large, bad-response).
            badRequests++
            if (o.local && !cloudOnly.has(w.index)) localOnly.add(w.index)
            release()
            if (badRequests >= 2 || !o.local) stopCloud('failed')
            return
          }
        }
      }
    }
  }

  /** Whether Parakeet should take the last pending window now. */
  const localShouldTake = (w: GridWindow): boolean => {
    if (localOnly.has(w.index)) return true
    if (cloudOnly.has(w.index)) return false
    if (!cloudAlive()) return true
    const blockedSec = Math.max(0, cloudBlockedUntil - Date.now()) / 1000
    // Unknown allowance (no headers yet): only a known wait counts.
    const q = o.quota.current()
    let cloudEtaSec = blockedSec
    if (q) {
      const cloudPendingSec = pending()
        .filter((p) => !localOnly.has(p.index))
        .reduce((n, p) => n + dur(p), 0)
      const rate = q.limitAudioSec / 3600
      cloudEtaSec = Math.max(cloudEtaSec, Math.max(0, cloudPendingSec - q.remainingAudioSec) / rate)
    }
    return cloudEtaSec > dur(w) * o.localRtf
  }

  const localLane = async (): Promise<void> => {
    const local = o.local
    if (!local) return
    while (!signal.aborted && !allDone()) {
      const p = pending()
      const candidate = [...p].reverse().find((w) => !cloudOnly.has(w.index))
      if (!candidate || !localShouldTake(candidate)) {
        if (!candidate && !p.length && !windows.some((w) => state.get(w.index) === 'cloud')) return
        await waitChange(5_000)
        continue
      }
      state.set(candidate.index, 'local')
      changed()
      try {
        const words = await local(candidate, {
          signal,
          onProgress: (f) => {
            localPartial = f * dur(candidate)
            progress()
          },
        })
        localPartial = 0
        finish(candidate, words, 'local')
      } catch (err) {
        localPartial = 0
        if (signal.aborted) throw new Cancelled()
        if (!cloudAlive()) throw new HybridFailure('local-failed', (err as Error).message)
        cloudOnly.add(candidate.index)
        state.set(candidate.index, 'pending')
        changed()
      }
    }
  }

  const lanes: Promise<void>[] = []
  const guard = (p: Promise<void>) =>
    p.catch((err) => {
      fatal ??= err as Error
      controller.abort()
    })
  try {
    progress()
    for (let i = 0; i < (o.concurrency ?? 3); i++) lanes.push(guard(cloudLane()))
    lanes.push(guard(localLane()))
    // Wait until every window is done, or nothing can make progress any more.
    while (!allDone()) {
      if (fatal) break
      if (signal.aborted) throw new Cancelled()
      const anyCloud = cloudAlive()
      const localUsable = !!o.local
      const stuck = windows.filter((w) => state.get(w.index) === 'pending')
      if (!anyCloud && stuck.length) {
        if (!localUsable)
          throw new HybridFailure(
            cloudStopped ?? 'failed',
            'the cloud stopped and Parakeet is unavailable',
          )
        if (stuck.every((w) => cloudOnly.has(w.index)))
          throw new HybridFailure('local-failed', 'Parakeet failed and the cloud stopped')
      }
      await waitChange(1_000).catch(() => {})
    }
    if (fatal) throw fatal
    if (signal.aborted) throw new Cancelled()
    return { results, cloudSec, localSec, cloudStopped, lastQuota }
  } catch (err) {
    controller.abort()
    if (err instanceof Cancelled || outer?.aborted)
      throw new CloudSttError('cancelled', 'cancelled')
    throw err
  } finally {
    controller.abort()
    await Promise.allSettled(lanes)
    outer?.removeEventListener('abort', onOuterAbort)
  }
}
