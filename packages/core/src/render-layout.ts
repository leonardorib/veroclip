/**
 * Layout segments → render pieces (D-023, PLAN.md §5).
 *
 * Layout segments are stored in source time and don't have to line up with a clip's
 * kept ranges: a segment can span a cut, and a trim can leave part of a range with no
 * segment at all. The render (and the preview) needs the opposite view: the output
 * timeline as a list of pieces, each inside ONE kept range and under ONE layout. This
 * module computes that view, plus the panel sizes of the split layout and the look of
 * the fit layout's background, so the preview and the export share them.
 */
import { type CropCenter, floorEven, type Size } from './crop'
import type { LayoutKind, LayoutSegment } from './models'
import { normalizeRanges, type Range } from './time'

/** A stretch of the output that comes from one kept range and uses one layout. */
export interface LayoutPiece {
  /** Index of the kept range (after normalization) this piece comes from. */
  rangeIndex: number
  srcStart: number
  srcEnd: number
  outStart: number
  outEnd: number
  layout: LayoutKind
  crops: CropCenter[]
}

/** What a piece looks like when no segment covers it (no layout planned yet). */
export interface LayoutChoice {
  layout: LayoutKind
  crops: CropCenter[]
}

export const DEFAULT_LAYOUT: LayoutChoice = { layout: 'single', crops: [{ cx: 0.5, cy: 0.5 }] }

export interface LayoutPiecesOptions {
  /**
   * Pieces shorter than this (seconds) are merged into a neighbour in the same range,
   * so the render never has to cut a piece of a frame or two. Default 0.1 s.
   */
  minPieceSec?: number
  /** Used when there are no segments at all. */
  fallback?: LayoutChoice
}

type Governing = Pick<LayoutSegment, 'layout' | 'crops'>

/** The segment that decides the layout at source time `t`. */
function segmentAt(segments: readonly LayoutSegment[], t: number): Governing | null {
  let containing: LayoutSegment | null = null
  let previous: LayoutSegment | null = null
  let next: LayoutSegment | null = null
  for (const s of segments) {
    // Overlapping segments: the one that starts last wins.
    if (t >= s.start && t < s.end && (!containing || s.start >= containing.start)) containing = s
    if (s.end <= t && (!previous || s.end >= previous.end)) previous = s
    if (s.start > t && (!next || s.start < next.start)) next = s
  }
  // A gap between segments keeps the previous layout; before the first, the first one.
  return containing ?? previous ?? next
}

function sameLayout(a: Governing, b: Governing): boolean {
  if (a.layout !== b.layout || a.crops.length !== b.crops.length) return false
  return a.crops.every((c, i) => {
    const d = b.crops[i]!
    return c.cx === d.cx && c.cy === d.cy && (c.zoom ?? 1) === (d.zoom ?? 1)
  })
}

/**
 * Splits the clip's output timeline into pieces at every kept-range boundary and every
 * layout change. Pieces are in output order, contiguous, and cover the whole output.
 */
export function layoutPieces(
  ranges: readonly Range[],
  segments: readonly LayoutSegment[],
  options: LayoutPiecesOptions = {},
): LayoutPiece[] {
  const minPiece = options.minPieceSec ?? 0.1
  const fallback = options.fallback ?? DEFAULT_LAYOUT
  const kept = normalizeRanges(ranges)
  const pieces: LayoutPiece[] = []
  let offset = 0
  kept.forEach(([s, e], rangeIndex) => {
    const cuts = new Set<number>([s, e])
    for (const seg of segments) {
      if (seg.start > s && seg.start < e) cuts.add(seg.start)
      if (seg.end > s && seg.end < e) cuts.add(seg.end)
    }
    const points = [...cuts].sort((a, b) => a - b)
    const inRange: LayoutPiece[] = []
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i]!
      const b = points[i + 1]!
      const g = segmentAt(segments, (a + b) / 2) ?? fallback
      const last = inRange[inRange.length - 1]
      if (last && sameLayout(last, g)) {
        last.srcEnd = b
        continue
      }
      inRange.push({
        rangeIndex,
        srcStart: a,
        srcEnd: b,
        outStart: 0,
        outEnd: 0,
        layout: g.layout,
        crops: g.crops.map((c) => ({ ...c })),
      })
    }
    // Merge slivers into a neighbour: the previous piece, or the next one for the first.
    for (let i = 0; i < inRange.length && inRange.length > 1; ) {
      const p = inRange[i]!
      if (p.srcEnd - p.srcStart >= minPiece) {
        i++
        continue
      }
      if (i > 0) inRange[i - 1]!.srcEnd = p.srcEnd
      else inRange[1]!.srcStart = p.srcStart
      inRange.splice(i, 1)
      // Merging can make two neighbours equal; join them.
      if (i > 0 && i < inRange.length && sameLayout(inRange[i - 1]!, inRange[i]!)) {
        inRange[i - 1]!.srcEnd = inRange[i]!.srcEnd
        inRange.splice(i, 1)
      }
      i = Math.max(0, i - 1)
    }
    for (const p of inRange) {
      p.outStart = offset + (p.srcStart - s)
      p.outEnd = offset + (p.srcEnd - s)
      pieces.push(p)
    }
    offset += e - s
  })
  return pieces
}

/**
 * The two panels of the split layout, top then bottom. Both heights are even, so a
 * 4:5 frame (1350 px tall) splits into 674 + 676 rather than two odd halves.
 */
export function splitPanels(out: Size): [Size, Size] {
  const top = floorEven(out.height / 2)
  return [
    { width: out.width, height: top },
    { width: out.width, height: out.height - top },
  ]
}

/** The output aspect ratio (width / height) each crop of a layout must have. */
export function cropAspects(layout: LayoutKind, out: Size): number[] {
  if (layout === 'single') return [out.width / out.height]
  if (layout === 'split') return splitPanels(out).map((p) => p.width / p.height)
  return []
}

/**
 * The fit layout's background: the centered cover crop of the source, blurred and
 * dimmed. `blur` is the Gaussian sigma as a fraction of the output width (the preview
 * uses CSS `blur()` with the same radius), `brightness` multiplies the luma.
 */
export const FIT_BACKGROUND = { blur: 0.03, brightness: 0.7 } as const
