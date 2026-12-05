/**
 * Groups the speech segments found by voice detection into decode chunks.
 *
 * Decoding each short segment alone loses context (and punctuation suffers), while
 * one huge chunk costs memory. So consecutive segments separated by a short pause are
 * merged into chunks of up to `maxChunk` samples, and long silences are skipped. Each
 * chunk gets a little padding, never overlapping its neighbours, so words at its edges
 * aren't clipped. All values are sample indices in the source audio.
 */

export interface SampleRange {
  start: number
  end: number
}

export interface ChunkPlannerOptions {
  /** Longest chunk, in samples (unless one speech segment alone is longer). */
  maxChunk: number
  /** Pauses up to this long (samples) stay inside a chunk. */
  maxGap: number
  /** Padding added on both sides of a chunk (samples). */
  pad: number
}

export class ChunkPlanner {
  private current: SampleRange | null = null
  private lastEmittedEnd = 0

  constructor(private readonly options: ChunkPlannerOptions) {}

  /**
   * Adds the next speech segment (in order). Returns the chunk that is now final, if
   * any. The caller must have fed the audio at least up to `segment.end + pad`.
   */
  push(segment: SampleRange): SampleRange | null {
    if (segment.end <= segment.start) return null
    const cur = this.current
    if (!cur) {
      this.current = { ...segment }
      return null
    }
    const merged = segment.end - cur.start <= this.options.maxChunk
    const closeEnough = segment.start - cur.end <= this.options.maxGap
    if (merged && closeEnough) {
      cur.end = Math.max(cur.end, segment.end)
      return null
    }
    this.current = { ...segment }
    return this.emit(cur, segment.start)
  }

  /** Ends the stream. Returns the last chunk, if any. */
  finish(totalSamples: number): SampleRange | null {
    const cur = this.current
    this.current = null
    return cur ? this.emit(cur, totalSamples) : null
  }

  /** The first sample still needed by a chunk not yet emitted, or null. */
  pendingStart(): number | null {
    return this.current
      ? Math.max(this.lastEmittedEnd, this.current.start - this.options.pad)
      : null
  }

  private emit(chunk: SampleRange, limit: number): SampleRange {
    const start = Math.max(this.lastEmittedEnd, chunk.start - this.options.pad, 0)
    // Pad the end, but leave half the pause to the next chunk's start padding.
    const nextRoom = chunk.end + Math.max(0, Math.floor((limit - chunk.end) / 2))
    const end = Math.max(start + 1, Math.min(chunk.end + this.options.pad, nextRoom, limit))
    this.lastEmittedEnd = end
    return { start, end }
  }
}

/** Merges ranges that touch or overlap (in seconds). Input must be sorted by start. */
export function mergeRanges(ranges: [number, number][], joinGap = 0): [number, number][] {
  const out: [number, number][] = []
  for (const [s, e] of ranges) {
    const last = out[out.length - 1]
    if (last && s - last[1] <= joinGap) last[1] = Math.max(last[1], e)
    else out.push([s, e])
  }
  return out
}

/**
 * Splits a range longer than `maxLen` samples into pieces of at most `maxLen`, cutting
 * at the quietest 200 ms frame (lowest RMS) in the last half of each piece, so words are
 * rarely cut. Needed because one voice-detection segment can be longer than a chunk
 * (continuous speech, laughter, music), and Parakeet's attention memory grows with the
 * square of the chunk length: a ~40 min PT-BR podcast crashed the worker (2026-11-08).
 * `samples` holds the range's audio (samples[0] is `range.start`).
 */
export function splitLongRange(
  range: SampleRange,
  samples: Float32Array,
  maxLen: number,
  sampleRate: number,
): SampleRange[] {
  const out: SampleRange[] = []
  const frame = Math.max(1, Math.round(sampleRate * 0.2))
  let start = range.start
  while (range.end - start > maxLen) {
    const lo = start + Math.floor(maxLen / 2)
    const hi = start + maxLen - frame
    let best = hi
    let bestEnergy = Number.POSITIVE_INFINITY
    for (let f = lo; f <= hi; f += frame) {
      let sum = 0
      const from = f - range.start
      for (let i = from; i < from + frame && i < samples.length; i++)
        sum += samples[i]! * samples[i]!
      if (sum < bestEnergy) {
        bestEnergy = sum
        best = f
      }
    }
    const cut = best + Math.floor(frame / 2)
    out.push({ start, end: cut })
    start = cut
  }
  out.push({ start, end: range.end })
  return out
}
