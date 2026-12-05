/**
 * Pure helpers for the analysis page: which encoded samples to decode for a source
 * range, and which decoded frames to analyze. No DOM, so they're unit-tested in Node.
 */

/** The fields of an MP4 sample this module needs (mp4box's `Sample` has them). */
export interface SampleInfo {
  /** Presentation time, in `timescale` units. */
  cts: number
  /** Decode time, in `timescale` units. */
  dts: number
  timescale: number
  is_sync: boolean
  offset: number
  size: number
}

export interface DecodeSpan {
  /** First sample to decode (a sync sample), in decode order. */
  first: number
  /** One past the last sample to decode. */
  end: number
}

/**
 * The samples to decode so every frame presented in `[start, end)` comes out: from the
 * last keyframe at or before `start` up to (not including) the first keyframe whose
 * presentation time is past `end`. Samples are in decode order. Returns null when the
 * range is outside the video.
 */
export function decodeSpan(
  samples: readonly SampleInfo[],
  start: number,
  end: number,
): DecodeSpan | null {
  if (samples.length === 0 || end <= start) return null
  let first = -1
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!
    if (!s.is_sync) continue
    if (s.cts / s.timescale <= start + 1e-6) first = i
    else break
  }
  if (first < 0) first = samples.findIndex((s) => s.is_sync)
  if (first < 0) return null
  let stop = samples.length
  for (let i = first + 1; i < samples.length; i++) {
    const s = samples[i]!
    if (s.is_sync && s.cts / s.timescale >= end) {
      stop = i
      break
    }
  }
  const head = samples[first]!
  if (head.cts / head.timescale >= end) return null
  return { first, end: stop }
}

/** The contiguous byte span covering samples `[first, end)` (they may interleave with audio). */
export function byteSpan(
  samples: readonly SampleInfo[],
  span: DecodeSpan,
): { start: number; end: number } {
  let lo = Number.POSITIVE_INFINITY
  let hi = 0
  for (let i = span.first; i < span.end; i++) {
    const s = samples[i]!
    lo = Math.min(lo, s.offset)
    hi = Math.max(hi, s.offset + s.size)
  }
  return { start: lo, end: hi }
}

/**
 * Splits a decode span into chunks of whole GOPs (each chunk starts on a sync sample)
 * of at most about `maxBytes`, so a long range never sits in memory at once.
 */
export function gopChunks(
  samples: readonly SampleInfo[],
  span: DecodeSpan,
  maxBytes: number,
): DecodeSpan[] {
  const out: DecodeSpan[] = []
  let chunkStart = span.first
  let bytes = 0
  for (let i = span.first; i < span.end; i++) {
    const s = samples[i]!
    if (s.is_sync && i > chunkStart && bytes >= maxBytes) {
      out.push({ first: chunkStart, end: i })
      chunkStart = i
      bytes = 0
    }
    bytes += s.size
  }
  if (chunkStart < span.end) out.push({ first: chunkStart, end: span.end })
  return out
}

/**
 * Picks frames to analyze at a target rate from a stream of decoded frames (in
 * presentation order), inside `[start, end)`. `frameDuration` is the source frame
 * period; a frame is taken when it's the first one at or after the next target time
 * (with half a frame of tolerance).
 */
export class FrameSampler {
  private next: number

  constructor(
    private readonly start: number,
    private readonly end: number,
    private readonly fps: number,
    private readonly frameDuration: number,
  ) {
    this.next = start
  }

  take(t: number): boolean {
    if (t < this.start - this.frameDuration / 2 || t >= this.end) return false
    if (t + this.frameDuration / 2 < this.next) return false
    const step = 1 / this.fps
    while (this.next <= t + this.frameDuration / 2) this.next += step
    return true
  }
}

/** Plans the source ranges as sorted, merged, non-empty spans. */
export function sortedRanges(ranges: readonly (readonly [number, number])[]): [number, number][] {
  const sorted = ranges
    .filter(([s, e]) => e > s)
    .map(([s, e]) => [s, e] as [number, number])
    .sort((a, b) => a[0] - b[0])
  const out: [number, number][] = []
  for (const r of sorted) {
    const last = out[out.length - 1]
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else out.push(r)
  }
  return out
}

/**
 * The shift (ms) from a job's source times to the landmarker clock: the job's first
 * frame lands at least `gapMs` after `clock` (the last timestamp sent), and never earlier
 * than its own source time. MediaPipe's VIDEO mode needs strictly increasing timestamps
 * for a landmarker's whole life, while jobs come in any order of source time.
 */
export function jobClockOffset(clock: number, firstSourceSec: number, gapMs = 1000): number {
  return Math.max(0, clock + gapMs - Math.round(firstSourceSec * 1000))
}
