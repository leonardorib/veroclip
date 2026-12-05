/**
 * Source time ↔ output time (D-023).
 *
 * Every stored time is in source-video seconds. A clip is an ordered list of kept
 * source ranges; the output timeline is those ranges played back to back. This module
 * is the one place that maps between the two. The editor timeline, the preview, the
 * caption generator and the render all go through it.
 */

/** A half-open span of source time, `[start, end)`, in seconds. */
export type Range = readonly [start: number, end: number]

/** Ranges shorter than this are dropped as noise (1 ms). */
const MIN_RANGE = 0.001

/**
 * Sorts ranges, drops empty ones and merges overlapping or touching ones.
 * Every other function here expects normalized ranges.
 */
export function normalizeRanges(ranges: readonly Range[]): Range[] {
  const sorted = ranges
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e - s >= MIN_RANGE)
    .map(([s, e]) => [Math.max(0, s), e] as [number, number])
    .sort((a, b) => a[0] - b[0])
  const out: [number, number][] = []
  for (const r of sorted) {
    const last = out[out.length - 1]
    if (last && r[0] <= last[1] + MIN_RANGE / 2) {
      last[1] = Math.max(last[1], r[1])
    } else {
      out.push([r[0], r[1]])
    }
  }
  return out
}

/** Total length of the output timeline. */
export function outputDuration(ranges: readonly Range[]): number {
  let total = 0
  for (const [s, e] of ranges) total += e - s
  return total
}

/** Source start and end of the whole clip (first kept start, last kept end). */
export function clipBounds(ranges: readonly Range[]): Range | null {
  const first = ranges[0]
  const last = ranges[ranges.length - 1]
  if (!first || !last) return null
  return [first[0], last[1]]
}

/**
 * Maps a source time to output time. Returns `null` when the time falls outside every
 * kept range (in a cut, or before or after the clip).
 */
export function sourceToOutput(ranges: readonly Range[], t: number): number | null {
  let offset = 0
  for (const [s, e] of ranges) {
    if (t >= s && t < e) return offset + (t - s)
    offset += e - s
  }
  // The very end of the last range maps to the end of the output.
  const last = ranges[ranges.length - 1]
  if (last && t === last[1]) return offset
  return null
}

/**
 * Like {@link sourceToOutput}, but a time inside a cut snaps forward to the start of
 * the next kept range, and times outside the clip clamp to its ends.
 */
export function sourceToOutputClamped(ranges: readonly Range[], t: number): number {
  let offset = 0
  for (const [s, e] of ranges) {
    if (t < s) return offset
    if (t < e) return offset + (t - s)
    offset += e - s
  }
  return offset
}

/** Maps an output time to source time. Times outside the output clamp to its ends. */
export function outputToSource(ranges: readonly Range[], t: number): number {
  const first = ranges[0]
  if (!first) return 0
  if (t <= 0) return first[0]
  let offset = 0
  for (const [s, e] of ranges) {
    const len = e - s
    if (t < offset + len) return s + (t - offset)
    offset += len
  }
  return ranges[ranges.length - 1]![1]
}

/** Index of the kept range that contains output time `t` (clamped). */
export function rangeIndexAtOutput(ranges: readonly Range[], t: number): number {
  let offset = 0
  for (let i = 0; i < ranges.length; i++) {
    const [s, e] = ranges[i]!
    offset += e - s
    if (t < offset) return i
  }
  return Math.max(0, ranges.length - 1)
}

/** A piece of a source span that survives in the output. */
export interface MappedPiece {
  srcStart: number
  srcEnd: number
  outStart: number
  outEnd: number
}

/**
 * Maps a source span (a word, a layout segment, a caption line) onto the output.
 * Returns the pieces that fall inside kept ranges, in output order. A span that
 * crosses a cut comes back as several pieces; a span inside a cut comes back empty.
 */
export function mapSpanToOutput(
  ranges: readonly Range[],
  start: number,
  end: number,
): MappedPiece[] {
  const pieces: MappedPiece[] = []
  let offset = 0
  for (const [s, e] of ranges) {
    const a = Math.max(s, start)
    const b = Math.min(e, end)
    if (b - a > 0) {
      pieces.push({ srcStart: a, srcEnd: b, outStart: offset + (a - s), outEnd: offset + (b - s) })
    }
    offset += e - s
  }
  return pieces
}

/** Output times at which a cut (a jump between kept ranges) happens. */
export function cutPoints(ranges: readonly Range[]): number[] {
  const cuts: number[] = []
  let offset = 0
  for (let i = 0; i < ranges.length - 1; i++) {
    const [s, e] = ranges[i]!
    offset += e - s
    cuts.push(offset)
  }
  return cuts
}

/**
 * Removes a source span from the kept ranges (the Trim panel's "remove sentence").
 * The result is normalized. Removing from the middle of a range splits it.
 */
export function removeSpan(ranges: readonly Range[], start: number, end: number): Range[] {
  const out: Range[] = []
  for (const [s, e] of ranges) {
    if (end <= s || start >= e) {
      out.push([s, e])
      continue
    }
    if (start > s) out.push([s, start])
    if (end < e) out.push([end, e])
  }
  return normalizeRanges(out)
}

/** Adds a source span to the kept ranges (the Trim panel's "restore" or "extend"). */
export function addSpan(ranges: readonly Range[], start: number, end: number): Range[] {
  return normalizeRanges([...ranges, [start, end]])
}

/** Formats seconds as `m:ss.d` or `h:mm:ss.d` (for numbered transcript lines and logs). */
export function formatTimestamp(seconds: number, decimals = 1): string {
  const sign = seconds < 0 ? '-' : ''
  const abs = Math.abs(seconds)
  const factor = 10 ** decimals
  const rounded = Math.round(abs * factor) / factor
  const h = Math.floor(rounded / 3600)
  const m = Math.floor((rounded % 3600) / 60)
  const s = rounded % 60
  const sStr =
    decimals > 0
      ? s.toFixed(decimals).padStart(decimals + 3, '0')
      : String(Math.round(s)).padStart(2, '0')
  if (h > 0) return `${sign}${h}:${String(m).padStart(2, '0')}:${sStr}`
  return `${sign}${m}:${sStr}`
}
