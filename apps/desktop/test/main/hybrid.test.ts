import type { Word } from '@veroclip/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CloudSttError } from '../../src/main/transcription/cloud/client'
import { type QuotaHeaders, QuotaTracker } from '../../src/main/transcription/cloud/quota'
import {
  type CloudNotice,
  type GridWindow,
  planGrid,
  stitchGrid,
  transcribeHybrid,
  type WindowWords,
} from '../../src/main/transcription/hybrid'

/** A 0.4 s word every 0.5 s, with a 1.5 s pause every 20 words, over [0, total). */
function sourceWords(total: number): Word[] {
  const out: Word[] = []
  let t = 0
  let n = 0
  while (t + 0.4 < total) {
    out.push({ text: `w${n}`, start: t, end: t + 0.4 })
    n++
    t += n % 20 === 0 ? 1.9 : 0.5
  }
  return out
}

/** What an engine returns for a window: the words inside it, plus garbage at its start. */
function wordsIn(all: Word[], w: GridWindow): Word[] {
  const words = all.filter((x) => x.start >= w.startSec && x.end <= w.endSec)
  if (w.startSec > 0) words.unshift({ text: 'garbage', start: w.startSec, end: w.startSec + 0.2 })
  return words
}

describe('planGrid', () => {
  it('uses one window for short audio', () => {
    expect(planGrid(0, 500)).toEqual([{ index: 0, startSec: 0, endSec: 500 }])
    expect(planGrid(0, 630)).toEqual([{ index: 0, startSec: 0, endSec: 630 }])
  })
  it('cuts long audio into fixed, overlapping windows', () => {
    expect(planGrid(0, 1500)).toEqual([
      { index: 0, startSec: 0, endSec: 630 },
      { index: 1, startSec: 600, endSec: 1230 },
      { index: 2, startSec: 1200, endSec: 1500 },
    ])
    expect(planGrid(100, 1000).map((w) => [w.startSec, w.endSec])).toEqual([
      [100, 730],
      [700, 1000],
    ])
  })
})

describe('stitchGrid', () => {
  it('keeps every word once, whichever engine did each window', () => {
    const all = sourceWords(2000)
    const windows = planGrid(0, 2000)
    const results = new Map<number, WindowWords>()
    windows.forEach((w, i) => {
      results.set(w.index, { words: wordsIn(all, w), engine: i % 2 ? 'local' : 'cloud' })
    })
    const { words, parts } = stitchGrid(windows, results)
    expect(words.map((w) => w.text)).toEqual(all.map((w) => w.text))
    expect(parts.map((p) => p.engine)).toEqual(['cloud', 'local', 'cloud', 'local'])
    for (let i = 1; i < parts.length; i++) expect(parts[i]!.start).toBe(parts[i - 1]!.end)
    expect(parts[0]!.start).toBe(0)
    expect(parts.at(-1)!.end).toBe(2000)
  })
})

/** A fake Groq with the allowance measured on 2026-11-10: it refills at limit/3600 per second. */
function fakeGroq(opts: { limit: number; remaining: number; latencyMs?: number; all: Word[] }) {
  let remaining = opts.remaining
  let at = Date.now()
  const rate = opts.limit / 3600
  const available = () => Math.min(opts.limit, remaining + ((Date.now() - at) / 1000) * rate)
  const calls: number[] = []
  const headers = (): QuotaHeaders => ({
    limitAudioSec: opts.limit,
    remainingAudioSec: Math.floor(available()),
    resetAudioSec: null,
    limitRequests: 2000,
    remainingRequests: 1999,
    resetRequestsSec: null,
    retryAfterSec: null,
  })
  const run = async (w: GridWindow, o: { signal: AbortSignal; temperature: number }) => {
    calls.push(w.index)
    const d = Math.max(10, w.endSec - w.startSec)
    const avail = available()
    if (avail < d) {
      throw new CloudSttError('rate-limited', 'HTTP 429', 429, {
        ...headers(),
        retryAfterSec: Math.ceil((d - avail) / rate),
      })
    }
    remaining = avail - d
    at = Date.now()
    await new Promise((r) => setTimeout(r, opts.latencyMs ?? 2000))
    if (o.signal.aborted) throw new CloudSttError('cancelled', 'cancelled')
    return { words: wordsIn(opts.all, w), quota: headers() }
  }
  return { run, calls }
}

function fakeLocal(all: Word[], rtf: number, calls: number[]) {
  return async (w: GridWindow, o: { signal: AbortSignal; onProgress(f: number): void }) => {
    calls.push(w.index)
    const ms = (w.endSec - w.startSec) * rtf * 1000
    await new Promise((r) => setTimeout(r, ms))
    o.onProgress(1)
    if (o.signal.aborted) throw new Error('cancelled')
    return wordsIn(all, w)
  }
}

async function settle<T>(p: Promise<T>, maxSteps = 20_000): Promise<T> {
  let done = false
  let value: T | undefined
  let error: unknown
  p.then(
    (v) => {
      done = true
      value = v
    },
    (e) => {
      done = true
      error = e
    },
  )
  for (let i = 0; i < maxSteps && !done; i++) await vi.advanceTimersByTimeAsync(1000)
  if (!done) throw new Error('did not finish')
  if (error) throw error
  return value as T
}

describe('stitchGrid with speech regions', () => {
  // Whisper-like words: each one runs until the next starts (no gaps, even over pauses),
  // while voice detection still sees the pauses.
  const gapped = sourceWords(1300)
  const speech: [number, number][] = []
  for (const w of gapped) {
    const last = speech.at(-1)
    if (last && w.start - last[1] < 0.3) last[1] = w.end
    else speech.push([w.start, w.end])
  }
  const all = gapped.map((w, i, a) => ({ ...w, end: a[i + 1]?.start ?? w.end }))
  const windows = planGrid(0, 1300)
  const results = new Map<number, WindowWords>()
  windows.forEach((w, i) => {
    // The second window times every word 0.15 s later than the first.
    const shift = i === 1 ? 0.15 : 0
    const words = wordsIn(all, w).map((x) => ({ ...x, start: x.start + shift, end: x.end + shift }))
    results.set(w.index, { words, engine: 'cloud' })
  })

  it('cuts in a silence both windows agree on, even when they time words differently', () => {
    const { words } = stitchGrid(windows, results, speech)
    expect(words.map((w) => w.text)).toEqual(all.map((w) => w.text))
  })

  it('keeps a word once when one window times it 2 s early (a reference podcast, 2026-11-11)', () => {
    // Groq's word timings around 619 s from the two windows, as returned (words replaced).
    const w0 = [
      ['linha', 615.76, 616.14],
      ['de', 616.14, 616.9],
      ['produção', 616.9, 617.34],
      ['de', 616.94, 617.74],
      ['tecido', 617.74, 618.32],
      ['isso', 617.86, 619.64],
      ['é', 619.64, 620.74],
      ['muito', 620.34, 622.14],
      ['diferente', 622.14, 622.86],
    ]
    const w1 = [
      ['uma', 615.3, 615.72],
      ['linha', 615.72, 616.16],
      ['de', 616.16, 616.9],
      ['produção', 616.9, 617.32],
      ['de', 617.32, 617.74],
      ['tecido.', 617.74, 618.32],
      ['Isso', 620.32, 620.48],
      ['é', 620.48, 621.54],
      ['muito', 621.54, 622.3],
      ['diferente,', 622.3, 623],
    ]
    const toWords = (xs: (string | number)[][]) =>
      xs.map(([text, start, end]) => ({
        text: text as string,
        start: start as number,
        end: end as number,
      }))
    const grid = planGrid(0, 1230)
    const res = new Map<number, WindowWords>([
      [0, { words: toWords(w0), engine: 'cloud' }],
      [1, { words: toWords(w1), engine: 'cloud' }],
    ])
    const speech: [number, number][] = [
      [609.67, 616.36],
      [616.97, 618.6],
      [619.49, 620.01],
      [620.33, 623.43],
    ]
    for (const sp of [speech, undefined]) {
      const text = stitchGrid(grid, res, sp).words.map((w) =>
        w.text.toLowerCase().replace(/[.,]/g, ''),
      )
      expect(text.filter((t) => t === 'isso')).toHaveLength(1)
      expect(text.filter((t) => t === 'tecido')).toHaveLength(1)
      expect(text.join(' ')).toContain('tecido isso é muito diferente')
      // The second window's timing of "Isso" (620.32), not the first's (617.86).
      const isso = stitchGrid(grid, res, sp).words.find((w) => w.text.toLowerCase() === 'isso')!
      expect(isso.start).toBeCloseTo(620.32)
    }
  })
})

describe('transcribeHybrid', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-10T12:00:00Z'))
  })
  afterEach(() => vi.useRealTimers())

  const total = 9000 // 2.5 h
  const all = sourceWords(total)
  const windows = planGrid(0, total)

  it('uses only the cloud when the allowance covers the video', async () => {
    const groq = fakeGroq({ limit: 400_000, remaining: 400_000, all })
    const localCalls: number[] = []
    const t0 = Date.now()
    const r = await settle(
      transcribeHybrid({
        windows,
        cloud: groq.run,
        local: fakeLocal(all, 0.4, localCalls),
        quota: new QuotaTracker(null),
        localRtf: 0.4,
      }),
    )
    expect(localCalls).toEqual([])
    expect(r.localSec).toBe(0)
    expect(r.cloudStopped).toBeNull()
    expect(stitchGrid(windows, r.results).words.map((w) => w.text)).toEqual(all.map((w) => w.text))
    // 15 windows, 3 at a time, 2 s each.
    expect(Date.now() - t0).toBeLessThan(30_000)
  })

  it('finishes a 2.5 h video on the free plan with 1 h left, sooner than either engine alone', async () => {
    const groq = fakeGroq({ limit: 7200, remaining: 3600, all })
    const localCalls: number[] = []
    const notices: CloudNotice[] = []
    const t0 = Date.now()
    const r = await settle(
      transcribeHybrid({
        windows,
        cloud: groq.run,
        local: fakeLocal(all, 0.4, localCalls),
        quota: new QuotaTracker(null),
        localRtf: 0.4,
        onNotice: (n) => notices.push(n),
      }),
    )
    const elapsed = (Date.now() - t0) / 1000
    expect(r.cloudSec).toBeGreaterThan(0)
    expect(r.localSec).toBeGreaterThan(0)
    expect(localCalls[0]).toBe(windows.at(-1)!.index) // Parakeet starts from the end
    expect(stitchGrid(windows, r.results).words.map((w) => w.text)).toEqual(all.map((w) => w.text))
    // Local alone: 9000 × 0.4 = 3600 s. Cloud alone: (9450 − 3600) / 2 ≈ 2900 s of waiting.
    expect(elapsed).toBeLessThan(2000)
    expect(notices.some((n) => n.kind === 'waiting' && n.freePlan === true)).toBe(true)
    // Throttled: not one per lane per wake-up.
    expect(notices.length).toBeLessThan(elapsed / 30 + 10)
  })

  it('hands everything to Parakeet when the key is rejected', async () => {
    const localCalls: number[] = []
    const notices: CloudNotice[] = []
    const r = await settle(
      transcribeHybrid({
        windows: planGrid(0, 1800),
        cloud: async () => {
          throw new CloudSttError('unauthorized', 'HTTP 401', 401)
        },
        local: fakeLocal(all, 0.1, localCalls),
        quota: new QuotaTracker(null),
        localRtf: 0.1,
        onNotice: (n) => notices.push(n),
      }),
    )
    expect(r.cloudStopped).toBe('unauthorized')
    expect(r.cloudSec).toBe(0)
    expect(localCalls.sort()).toEqual([0, 1, 2])
    expect(notices).toContainEqual({ kind: 'stopped', reason: 'unauthorized' })
  })

  it('treats a long retry-after as the daily limit', async () => {
    let n = 0
    const r = await settle(
      transcribeHybrid({
        windows: planGrid(0, 1800),
        cloud: async (w) => {
          if (n++ === 0) return { words: wordsIn(all, w), quota: null }
          throw new CloudSttError('rate-limited', 'HTTP 429', 429, {
            limitAudioSec: null,
            remainingAudioSec: null,
            resetAudioSec: null,
            limitRequests: null,
            remainingRequests: null,
            resetRequestsSec: null,
            retryAfterSec: 3 * 3600,
          })
        },
        local: fakeLocal(all, 0.1, []),
        quota: new QuotaTracker(null),
        localRtf: 0.1,
        concurrency: 1,
      }),
    )
    expect(r.cloudStopped).toBe('daily-limit')
    expect(r.cloudSec).toBe(630)
  })

  it('fails clearly when the cloud stops and Parakeet is not installed', async () => {
    const err = await settle(
      transcribeHybrid({
        windows: planGrid(0, 1800),
        cloud: async () => {
          throw new CloudSttError('spend-cap', 'HTTP 400', 400)
        },
        local: null,
        quota: new QuotaTracker(null),
        localRtf: 0.4,
      }),
    ).catch((e) => e)
    expect(err.name).toBe('HybridFailure')
    expect(err.reason).toBe('spend-cap')
  })

  it('retries a looping window once, then gives it to Parakeet', async () => {
    const temps: number[] = []
    const localCalls: number[] = []
    const r = await settle(
      transcribeHybrid({
        windows: planGrid(0, 600),
        cloud: async (w, o) => {
          temps.push(o.temperature)
          return { words: wordsIn(all, w), quota: null }
        },
        accept: () => false,
        local: fakeLocal(all, 0.1, localCalls),
        quota: new QuotaTracker(null),
        localRtf: 0.1,
      }),
    )
    expect(temps).toEqual([0, 0.4])
    expect(localCalls).toEqual([0])
    expect(r.results.get(0)!.engine).toBe('local')
  })

  it('retries transient failures, then stops the cloud as offline', async () => {
    let calls = 0
    const r = await settle(
      transcribeHybrid({
        windows: planGrid(0, 600),
        cloud: async () => {
          calls++
          throw new CloudSttError('network', 'fetch failed')
        },
        local: fakeLocal(all, 0.1, []),
        quota: new QuotaTracker(null),
        localRtf: 0.1,
        concurrency: 1,
      }),
    )
    expect(calls).toBe(4)
    expect(r.cloudStopped).toBe('offline')
    expect(r.results.get(0)!.engine).toBe('local')
  })

  it('stops when cancelled', async () => {
    const ac = new AbortController()
    const p = transcribeHybrid({
      windows,
      cloud: fakeGroq({ limit: 7200, remaining: 0, all }).run,
      local: fakeLocal(all, 0.4, []),
      quota: new QuotaTracker(null),
      localRtf: 0.4,
      signal: ac.signal,
    })
    setTimeout(() => ac.abort(), 5_000)
    const err = await settle(p).catch((e) => e)
    expect(err.code).toBe('cancelled')
  })
})
