/**
 * What the editor preview draws for one layout segment, in OUTPUT pixels (PLAN.md §5,
 * "Preview/export parity"). Built from the same functions the ffmpeg command uses —
 * `resolveCrop`, `cropAspects`, `splitPanels`, `fitPlacement` — so the preview and the
 * export frame the same pixels. The renderer only scales these rectangles to its canvas
 * and to the preview copy's resolution.
 */
import { fitPlacement, type PixelRect, resolveCrop, type Size } from './crop'
import type { LayoutSegment } from './models'
import { cropAspects, FIT_BACKGROUND, splitPanels } from './render-layout'

/** The preview copy's frame rate: the source's, rounded, at most this (PLAN.md §5). */
export const PREVIEW_MAX_FPS = 30

/** Frames per second of the preview copy made from a source of `sourceFps`. */
export function previewFps(sourceFps: number): number {
  return Math.max(1, Math.min(PREVIEW_MAX_FPS, Math.round(sourceFps)))
}

export interface DrawOp {
  /** Rectangle in SOURCE pixels. */
  src: PixelRect
  /** Rectangle in OUTPUT pixels. */
  dst: PixelRect
  /** Gaussian blur sigma in output pixels, and a brightness factor (fit background). */
  blur?: number
  brightness?: number
}

export function previewDrawOps(
  source: Size,
  out: Size,
  segment: Pick<LayoutSegment, 'layout' | 'crops'>,
): DrawOp[] {
  const full: PixelRect = { x: 0, y: 0, w: out.width, h: out.height }
  if (segment.layout === 'fit') {
    const outAspect = out.width / out.height
    const fg = fitPlacement(source, out)
    return [
      {
        src: resolveCrop(source, outAspect, { cx: 0.5, cy: 0.5 }),
        dst: full,
        blur: FIT_BACKGROUND.blur * out.width,
        brightness: FIT_BACKGROUND.brightness,
      },
      { src: { x: 0, y: 0, w: source.width, h: source.height }, dst: fg },
    ]
  }
  const aspects = cropAspects(segment.layout, out)
  if (segment.layout === 'single') {
    const crop = segment.crops[0] ?? { cx: 0.5, cy: 0.5 }
    return [{ src: resolveCrop(source, aspects[0]!, crop), dst: full }]
  }
  const [top, bottom] = splitPanels(out)
  return [
    {
      src: resolveCrop(source, aspects[0]!, segment.crops[0] ?? { cx: 0.3, cy: 0.5 }),
      dst: { x: 0, y: 0, w: top.width, h: top.height },
    },
    {
      src: resolveCrop(source, aspects[1]!, segment.crops[1] ?? { cx: 0.7, cy: 0.5 }),
      dst: { x: 0, y: top.height, w: bottom.width, h: bottom.height },
    },
  ]
}
