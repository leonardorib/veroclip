/**
 * Re-running the automatic pass must keep the user's edits (PLAN.md §5): segments with
 * `source: 'user'` are kept exactly as they are, and the new automatic segments fill
 * only the time the user hasn't edited.
 */
import type { ClipLayout, LayoutSegment } from '../models'
import { normalizeRanges, type Range } from '../time'

/** Automatic pieces shorter than this left between user segments are dropped (s). */
const MIN_PIECE = 0.05

/**
 * Merges a fresh automatic layout into the previous one. User segments that still
 * overlap the clip's kept ranges stay untouched; automatic segments are cut around them.
 * The settings (aspect, focus, allowed layouts) come from the new automatic pass.
 */
export function mergeLayouts(
  previous: ClipLayout | null | undefined,
  auto: ClipLayout,
  ranges?: readonly Range[],
): ClipLayout {
  const kept = ranges ? normalizeRanges(ranges) : null
  const overlapsClip = (g: LayoutSegment) =>
    !kept || kept.some(([s, e]) => g.start < e && g.end > s)
  const user = (previous?.segments ?? [])
    .filter((g) => g.source === 'user' && overlapsClip(g))
    .sort((a, b) => a.start - b.start)

  const out: LayoutSegment[] = user.map((g) => ({ ...g, crops: g.crops.map((c) => ({ ...c })) }))
  for (const g of auto.segments) {
    if (g.source === 'user') continue
    for (const [s, e] of subtract([g.start, g.end], user)) {
      if (e - s < MIN_PIECE) continue
      out.push({ ...g, start: s, end: e, crops: g.crops.map((c) => ({ ...c })) })
    }
  }
  out.sort((a, b) => a.start - b.start || (a.source === 'user' ? -1 : 1))
  return { ...auto, allowed: [...auto.allowed], segments: out }
}

/** `[s, e)` minus every user segment's span. */
function subtract(span: [number, number], cut: readonly LayoutSegment[]): [number, number][] {
  let pieces: [number, number][] = [span]
  for (const u of cut) {
    const next: [number, number][] = []
    for (const [s, e] of pieces) {
      if (u.end <= s || u.start >= e) {
        next.push([s, e])
        continue
      }
      if (u.start > s) next.push([s, u.start])
      if (u.end < e) next.push([u.end, e])
    }
    pieces = next
  }
  return pieces
}

/** The segment shown at source time `t` (the editor's playback lookup), or null. */
export function segmentAt(layout: ClipLayout, t: number): LayoutSegment | null {
  let found: LayoutSegment | null = null
  for (const g of layout.segments) {
    if (t >= g.start && t < g.end) {
      // A user segment wins over an automatic one at the same time.
      if (!found || g.source === 'user') found = g
    }
  }
  return found
}
