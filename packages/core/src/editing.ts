/**
 * Pure edit operations on a clip's layout (the editor's Reframe panel and timeline,
 * design.md and PLAN.md §5). Every function returns a new value; the editor keeps these
 * as immutable data so undo/redo (zundo) is just history.
 *
 * Invariants kept by every operation:
 * - segments are sorted, contiguous and non-overlapping, and cover the clip's source
 *   span (first kept start → last kept end);
 * - a segment the user touches gets `source: 'user'`, so re-running the automatic pass
 *   keeps it (PLAN.md §5);
 * - crop count matches the layout (single 1, split 2, fit 0).
 */
import type { CropCenter } from './crop'
import { type ClipLayout, CROPS_PER_LAYOUT, type LayoutKind, type LayoutSegment } from './models'
import { clipBounds, type Range } from './time'

/** Shortest segment the editor allows, in seconds. */
export const MIN_SEGMENT = 0.2

const CENTER: CropCenter = { cx: 0.5, cy: 0.5 }

function withSegments(layout: ClipLayout, segments: LayoutSegment[]): ClipLayout {
  return { ...layout, segments }
}

/** Crops for a layout, reusing the existing ones where possible. */
export function cropsFor(kind: LayoutKind, existing: readonly CropCenter[]): CropCenter[] {
  const n = CROPS_PER_LAYOUT[kind]
  if (n === 0) return []
  if (n === 1) return [existing[0] ?? CENTER]
  // Split: top and bottom. Default to the left and right thirds (two people side by side).
  return [existing[0] ?? { cx: 0.3, cy: 0.5 }, existing[1] ?? { cx: 0.7, cy: 0.5 }]
}

/** A single-segment layout covering the clip (the default before the auto pass runs). */
export function defaultLayout(ranges: readonly Range[], base?: Partial<ClipLayout>): ClipLayout {
  const b = clipBounds(ranges) ?? [0, 1]
  return {
    aspect: base?.aspect ?? '9:16',
    focus: base?.focus ?? 'speaker',
    allowed: base?.allowed ?? ['single', 'split', 'fit'],
    segments: [{ start: b[0], end: b[1], layout: 'single', crops: [CENTER], source: 'auto' }],
  }
}

/** Index of the segment containing source time `t` (clamped to the first/last). */
export function segmentIndexAt(layout: ClipLayout, t: number): number {
  const segs = layout.segments
  for (let i = 0; i < segs.length; i++) if (t < segs[i]!.end) return i
  return Math.max(0, segs.length - 1)
}

/** Splits the segment under `t` in two (the timeline's "S" shortcut). No-op too close to an edge. */
export function splitSegmentAt(layout: ClipLayout, t: number): ClipLayout {
  const i = segmentIndexAt(layout, t)
  const s = layout.segments[i]
  if (!s || t - s.start < MIN_SEGMENT || s.end - t < MIN_SEGMENT) return layout
  const segments = [...layout.segments]
  segments.splice(
    i,
    1,
    { ...s, end: t, source: 'user' },
    { ...s, start: t, source: 'user', crops: [...s.crops] },
  )
  return withSegments(layout, segments)
}

/** Snaps `t` to the nearest target within `tolerance` seconds. */
export function snapTime(t: number, targets: readonly number[], tolerance: number): number {
  let best = t
  let bestDist = tolerance
  for (const x of targets) {
    const d = Math.abs(x - t)
    if (d <= bestDist) {
      best = x
      bestDist = d
    }
  }
  return best
}

/**
 * Moves the boundary between segment `i` and `i + 1` to `t`, snapped to camera cuts and
 * word boundaries and clamped so neither side gets shorter than MIN_SEGMENT.
 */
export function moveBoundary(
  layout: ClipLayout,
  i: number,
  t: number,
  snapTargets: readonly number[] = [],
  tolerance = 0.15,
): ClipLayout {
  const a = layout.segments[i]
  const b = layout.segments[i + 1]
  if (!a || !b) return layout
  const lo = a.start + MIN_SEGMENT
  const hi = b.end - MIN_SEGMENT
  if (hi < lo) return layout
  const snapped = snapTime(t, snapTargets, tolerance)
  const x = Math.min(hi, Math.max(lo, snapped))
  const segments = [...layout.segments]
  segments[i] = { ...a, end: x, source: 'user' }
  segments[i + 1] = { ...b, start: x, source: 'user' }
  return withSegments(layout, segments)
}

/** Removes segment `i` by merging it into its neighbour (the previous one when there is one). */
export function mergeSegment(layout: ClipLayout, i: number): ClipLayout {
  if (layout.segments.length < 2 || !layout.segments[i]) return layout
  const segments = [...layout.segments]
  const removed = segments[i]!
  if (i > 0) segments[i - 1] = { ...segments[i - 1]!, end: removed.end, source: 'user' }
  else segments[1] = { ...segments[1]!, start: removed.start, source: 'user' }
  segments.splice(i, 1)
  return withSegments(layout, segments)
}

export function setSegmentLayout(layout: ClipLayout, i: number, kind: LayoutKind): ClipLayout {
  const s = layout.segments[i]
  if (!s) return layout
  const segments = [...layout.segments]
  segments[i] = { ...s, layout: kind, crops: cropsFor(kind, s.crops), source: 'user' }
  return withSegments(layout, segments)
}

/** Sets one crop of segment `i` (the user dragging the crop rectangle). */
export function setSegmentCrop(
  layout: ClipLayout,
  i: number,
  cropIndex: number,
  crop: CropCenter,
): ClipLayout {
  const s = layout.segments[i]
  if (!s || cropIndex >= s.crops.length) return layout
  const crops = [...s.crops]
  crops[cropIndex] = { ...crop }
  const segments = [...layout.segments]
  segments[i] = { ...s, crops, source: 'user' }
  return withSegments(layout, segments)
}

/** "Apply to every segment in this shot": copies segment `i`'s layout and crops to its shot. */
export function applyToShot(layout: ClipLayout, i: number): ClipLayout {
  const s = layout.segments[i]
  if (!s || s.shot === undefined) return layout
  return withSegments(
    layout,
    layout.segments.map((x) =>
      x.shot === s.shot
        ? { ...x, layout: s.layout, crops: s.crops.map((c) => ({ ...c })), source: 'user' }
        : x,
    ),
  )
}

/** "Reset to auto": puts back the automatic segments that overlap segment `i`'s span. */
export function resetSegment(layout: ClipLayout, i: number, auto: ClipLayout): ClipLayout {
  const s = layout.segments[i]
  if (!s) return layout
  const replacement = auto.segments
    .filter((a) => a.end > s.start && a.start < s.end)
    .map((a) => ({
      ...a,
      start: Math.max(a.start, s.start),
      end: Math.min(a.end, s.end),
      source: 'auto' as const,
    }))
    .filter((a) => a.end - a.start > 1e-6)
  if (!replacement.length) return layout
  const segments = [...layout.segments]
  segments.splice(i, 1, ...replacement)
  return withSegments(layout, segments)
}

/**
 * Keeps the segments covering the clip after its kept ranges change (the Trim panel
 * extends or shortens the clip): drops segments outside the new span and stretches the
 * first and last ones to its edges.
 */
export function fitSegmentsToRanges(layout: ClipLayout, ranges: readonly Range[]): ClipLayout {
  const b = clipBounds(ranges)
  if (!b) return layout
  const [start, end] = b
  let segments = layout.segments
    .filter((s) => s.end > start && s.start < end)
    .map((s) => ({ ...s, start: Math.max(s.start, start), end: Math.min(s.end, end) }))
  if (!segments.length) return { ...defaultLayout(ranges, layout) }
  segments = segments.filter((s) => s.end - s.start > 1e-6)
  segments[0] = { ...segments[0]!, start }
  segments[segments.length - 1] = { ...segments[segments.length - 1]!, end }
  return withSegments(layout, segments)
}

/** Checks the invariants above (tests and a guard before saving). */
export function layoutProblems(layout: ClipLayout, ranges: readonly Range[]): string[] {
  const problems: string[] = []
  const b = clipBounds(ranges)
  const segs = layout.segments
  if (!segs.length) problems.push('no segments')
  if (b && segs.length) {
    if (Math.abs(segs[0]!.start - b[0]) > 1e-6)
      problems.push('first segment does not start at the clip start')
    if (Math.abs(segs[segs.length - 1]!.end - b[1]) > 1e-6)
      problems.push('last segment does not end at the clip end')
  }
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!
    if (s.end <= s.start) problems.push(`segment ${i} is empty`)
    if (s.crops.length !== CROPS_PER_LAYOUT[s.layout])
      problems.push(`segment ${i} has the wrong crop count`)
    const next = segs[i + 1]
    if (next && Math.abs(next.start - s.end) > 1e-6)
      problems.push(`gap or overlap after segment ${i}`)
  }
  return problems
}
