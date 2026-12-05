/**
 * Crop math shared by the CSS preview and the ffmpeg export (PLAN.md §5).
 *
 * Layout segments store crops as normalized centers (0–1) plus an optional zoom, so
 * they're independent of resolution. `resolveCrop` is the ONE function that turns that
 * into pixels. The preview positions the video from the same rectangle
 * (`previewPlacement`), and the export passes it to ffmpeg's crop filter, so the two
 * always match. Every pixel value is even, because H.264 rejects odd dimensions.
 */

export interface Size {
  width: number
  height: number
}

/** A crop position: the window's center in normalized source coordinates (0–1). */
export interface CropCenter {
  cx: number
  cy: number
  /** Punch-in zoom, 1 = the largest window that fits. */
  zoom?: number
}

export interface PixelRect {
  x: number
  y: number
  w: number
  h: number
}

export type AspectId = '9:16' | '1:1' | '4:5'

export const ASPECT_IDS: readonly AspectId[] = ['9:16', '1:1', '4:5']

/** Output frame size for each format, at full quality. */
export const OUTPUT_SIZES: Record<AspectId, Size> = {
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
  '4:5': { width: 1080, height: 1350 },
}

export const MIN_ZOOM = 1
export const MAX_ZOOM = 4

/** Rounds to the nearest even integer. */
export function even(n: number): number {
  return Math.round(n / 2) * 2
}

/** Rounds down to an even integer. */
export function floorEven(n: number): number {
  return Math.floor(n / 2) * 2
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n))
}

/** Output size scaled for a quality preset (keeps even dimensions). */
export function scaledOutputSize(aspect: AspectId, scale = 1): Size {
  const base = OUTPUT_SIZES[aspect]
  return { width: even(base.width * scale), height: even(base.height * scale) }
}

/**
 * The crop window size for a target aspect ratio (width / height): the largest window
 * of that shape that fits in the source, divided by the zoom. Even pixel values.
 */
export function cropWindowSize(src: Size, targetAspect: number, zoom = 1): Size {
  const z = clamp(zoom, MIN_ZOOM, MAX_ZOOM)
  const srcAspect = src.width / src.height
  let w: number
  let h: number
  if (srcAspect >= targetAspect) {
    // Wider source (the usual 16:9 → 9:16 case): full height.
    h = src.height / z
    w = h * targetAspect
  } else {
    // Narrower source (already vertical, or square into a wider target): full width.
    w = src.width / z
    h = w / targetAspect
  }
  w = Math.min(floorEven(src.width), Math.max(2, even(w)))
  h = Math.min(floorEven(src.height), Math.max(2, even(h)))
  return { width: w, height: h }
}

/**
 * Turns a normalized crop center into a pixel rectangle inside the source frame.
 * The window is clamped so it never leaves the frame; all values are even.
 */
export function resolveCrop(src: Size, targetAspect: number, crop: CropCenter): PixelRect {
  const { width: w, height: h } = cropWindowSize(src, targetAspect, crop.zoom ?? 1)
  const maxX = floorEven(src.width - w)
  const maxY = floorEven(src.height - h)
  const x = clamp(even(crop.cx * src.width - w / 2), 0, maxX)
  const y = clamp(even(crop.cy * src.height - h / 2), 0, maxY)
  return { x, y, w, h }
}

/** The inverse of {@link resolveCrop}: the normalized center of a pixel rectangle. */
export function centerOfRect(src: Size, rect: PixelRect, zoom = 1): CropCenter {
  return {
    cx: clamp((rect.x + rect.w / 2) / src.width, 0, 1),
    cy: clamp((rect.y + rect.h / 2) / src.height, 0, 1),
    zoom,
  }
}

/**
 * Clamps a crop center so its window stays inside the frame. The editor calls this
 * while dragging, so the stored center always matches what's shown.
 */
export function clampCenter(src: Size, targetAspect: number, crop: CropCenter): CropCenter {
  const rect = resolveCrop(src, targetAspect, crop)
  return centerOfRect(src, rect, crop.zoom ?? 1)
}

/**
 * How to place the full source video inside a panel so that exactly `rect` shows.
 * Values are percentages of the panel's own width and height, so the preview needs
 * no pixel measurements: give the `<video>` `position:absolute`, these sizes and
 * offsets, and put it in an `overflow:hidden` panel with the output's aspect ratio.
 */
export interface PreviewPlacement {
  widthPct: number
  heightPct: number
  leftPct: number
  topPct: number
}

export function previewPlacement(src: Size, rect: PixelRect): PreviewPlacement {
  return {
    widthPct: (src.width / rect.w) * 100,
    heightPct: (src.height / rect.h) * 100,
    leftPct: (-rect.x / rect.w) * 100,
    topPct: (-rect.y / rect.h) * 100,
  }
}

/** The "fit" layout: the whole source scaled to the output width, centered vertically. */
export function fitPlacement(src: Size, out: Size): PixelRect {
  const w = out.width
  const h = Math.min(out.height, even((src.height / src.width) * out.width))
  return { x: 0, y: even((out.height - h) / 2), w, h }
}
