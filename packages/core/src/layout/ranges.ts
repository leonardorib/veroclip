/**
 * Range helpers for the analysis stages: which source ranges to analyze for a clip
 * (its kept ranges plus padding, PLAN.md §4 "Efficiency"), and what's still missing
 * from a cached analysis.
 */
import { normalizeRanges, type Range } from '../time'

/** Padding analyzed around each clip range, so boundaries can move a little (s). */
export const ANALYSIS_PADDING = 2

/** The clip ranges grown by `pad` on each side, clamped to the video, merged. */
export function paddedRanges(
  ranges: readonly Range[],
  pad = ANALYSIS_PADDING,
  duration = Number.POSITIVE_INFINITY,
): [number, number][] {
  return normalizeRanges(
    ranges.map(([s, e]) => [Math.max(0, s - pad), Math.min(duration, e + pad)] as const),
  ).map(([s, e]) => [s, e])
}

/** `wanted` minus `have`: the parts not analyzed yet. Pieces under `minLength` are dropped. */
export function missingRanges(
  wanted: readonly Range[],
  have: readonly Range[],
  minLength = 0.05,
): [number, number][] {
  const h = normalizeRanges(have)
  const out: [number, number][] = []
  for (const [ws, we] of normalizeRanges(wanted)) {
    let cursor = ws
    for (const [hs, he] of h) {
      if (he <= cursor || hs >= we) continue
      if (hs > cursor) out.push([cursor, hs])
      cursor = Math.max(cursor, he)
      if (cursor >= we) break
    }
    if (cursor < we) out.push([cursor, we])
  }
  return out.filter(([s, e]) => e - s >= minLength)
}

/**
 * Parses `a-b,c-d` (seconds, or `m:ss`/`h:mm:ss`) into ranges. Throws on bad input.
 * Used by the dev CLI.
 */
export function parseRangesArg(arg: string): [number, number][] {
  const out: [number, number][] = []
  for (const part of arg.split(',')) {
    const m = /^\s*([\d:.]+)\s*-\s*([\d:.]+)\s*$/.exec(part)
    if (!m) throw new Error(`bad range: ${part}`)
    const s = parseTime(m[1]!)
    const e = parseTime(m[2]!)
    if (!(e > s)) throw new Error(`range end must be after its start: ${part}`)
    out.push([s, e])
  }
  return out
}

export function parseTime(text: string): number {
  const parts = text.split(':')
  if (parts.length > 3 || parts.some((p) => p === '' || !/^\d*\.?\d*$/.test(p))) {
    throw new Error(`bad time: ${text}`)
  }
  let t = 0
  for (const p of parts) t = t * 60 + Number(p)
  if (!Number.isFinite(t)) throw new Error(`bad time: ${text}`)
  return t
}
