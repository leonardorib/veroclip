/**
 * Long files are transcribed in windows, each in a fresh utility process.
 *
 * Why: onnxruntime's memory arena grows by doubling and never shrinks. In Electron,
 * whose allocator (PartitionAlloc) traps on very large single allocations, the worker
 * crashed (SIGTRAP, exit code 5) after ~17 minutes of continuous speech on two eval
 * lectures (2026-11-08). A process per window releases everything, and also caps peak
 * memory on the 8 GB target laptop.
 *
 * Windows overlap. Each one is cut in the longest silence between words near its end;
 * a window keeps the words that start at or after the previous cut and before its own,
 * so no word is split or counted twice.
 */
import type { Word } from '@veroclip/core'
import type { z } from 'zod'
import type { EngineResultSchema } from './protocol'

type EngineResult = z.infer<typeof EngineResultSchema>

export const WINDOW_SEC = 600
export const OVERLAP_SEC = 30
/** How much audio before the cut the next window starts with (voice detection context). */
const LEAD_IN_SEC = 2

export interface WindowRun {
  startSec: number
  endSec: number
}

/**
 * The cut between two windows: the middle of the longest gap between consecutive words
 * whose middle lies in [from, to]. With no gap there (e.g. silence), `to`.
 */
export function chooseCut(words: readonly Word[], from: number, to: number): number {
  let best = -1
  let cut = to
  for (let i = 0; i + 1 < words.length; i++) {
    const a = words[i]!
    const b = words[i + 1]!
    const mid = (a.end + b.start) / 2
    if (mid < from || mid > to) continue
    const gap = b.start - a.end
    if (gap > best) {
      best = gap
      cut = mid
    }
  }
  return cut
}

export interface WindowedOptions {
  durationSec: number
  /** Only `[fromSec, toSec)` of the file (D-025: part of a video). Defaults: all of it. */
  fromSec?: number
  toSec?: number
  windowSec?: number
  overlapSec?: number
  /** Overall progress 0–1. */
  onProgress?(fraction: number): void
}

/** Runs `run` over consecutive overlapping windows and stitches the results. */
export async function transcribeWindowed(
  run: (w: WindowRun, onProgress: (fraction: number) => void) => Promise<EngineResult>,
  o: WindowedOptions,
): Promise<EngineResult> {
  const windowSec = o.windowSec ?? WINDOW_SEC
  const overlapSec = o.overlapSec ?? OVERLAP_SEC
  const from = Math.max(0, o.fromSec ?? 0)
  const total = Math.min(o.durationSec, o.toSec ?? o.durationSec)
  const span = Math.max(1e-9, total - from)
  if (total - from <= windowSec + overlapSec)
    return run({ startSec: from, endSec: total }, (f) => o.onProgress?.(f))

  const words: Word[] = []
  const speech: [number, number][] = []
  let engine: EngineResult['engine'] | null = null
  const stats = {
    loadSeconds: 0,
    transcribeSeconds: 0,
    audioSeconds: total - from,
    speechSeconds: 0,
    chunks: 0,
    threads: 0,
  }
  let prevCut = from
  let start = from
  for (;;) {
    const end = Math.min(total, start + windowSec + overlapSec)
    const last = end >= total
    const r = await run({ startSec: start, endSec: end }, (f) =>
      o.onProgress?.(Math.min(1, (start - from + f * (end - start)) / span)),
    )
    engine ??= r.engine
    const cut = last ? Number.POSITIVE_INFINITY : chooseCut(r.words, end - overlapSec, end - 5)
    for (const w of r.words) if (w.start >= prevCut && w.start < cut) words.push(w)
    for (const [a, b] of r.speech) {
      const s = Math.max(a, prevCut)
      const e = Math.min(b, cut)
      if (e > s) speech.push([s, e])
    }
    stats.loadSeconds += r.stats.loadSeconds
    stats.transcribeSeconds += r.stats.transcribeSeconds
    stats.chunks += r.stats.chunks
    stats.threads = r.stats.threads
    if (last) break
    prevCut = cut
    // Never move backwards, even if the cut fell early.
    start = Math.max(start + 1, cut - LEAD_IN_SEC)
  }
  stats.speechSeconds = speech.reduce((n, [a, b]) => n + (b - a), 0)
  return { words, speech, duration: o.durationSec, engine: engine!, stats }
}
