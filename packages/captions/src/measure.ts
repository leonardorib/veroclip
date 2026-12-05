/**
 * Text measurement from the bundled fonts' precomputed metrics (no font parsing at
 * runtime, so this runs in the main process, the renderer and on Workers alike).
 *
 * Sizes here are "em pixels" (CSS `font-size`). libass sizes text differently: its `\fs`
 * is the height winAscent + winDescent, so the ASS writer converts with
 * {@link assFontSize}. Widths are advance widths plus kerning, which is what libass
 * (HarfBuzz) uses to lay out and align a line.
 */

import type { FontMetrics } from './font-types'
import { fontMetrics } from './fonts'

const fallbackCache = new Map<FontMetrics, number>()

/** Advance used for characters the table doesn't cover (font units). */
function fallbackAdvance(m: FontMetrics): number {
  const cached = fallbackCache.get(m)
  if (cached !== undefined) return cached
  let sum = 0
  let n = 0
  for (const ch of 'abcdefghijklmnopqrstuvwxyz') {
    const a = m.advances[ch]
    if (a !== undefined) {
      sum += a
      n++
    }
  }
  const value = n > 0 ? sum / n : m.unitsPerEm * 0.6
  fallbackCache.set(m, value)
  return value
}

/** CJK, emoji and other wide characters: libass falls back to another font; assume 1 em. */
function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0x1f000 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  )
}

/** Width of `text` in font units. */
export function measureUnits(faceId: string, text: string): number {
  const m = fontMetrics(faceId)
  let width = 0
  let prev: string | null = null
  for (const ch of text.normalize('NFC')) {
    const cp = ch.codePointAt(0)!
    // Combining marks and zero-width characters take no space.
    if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || cp === 0x2060) {
      continue
    }
    const adv = m.advances[ch]
    width += adv ?? (isWide(cp) ? m.unitsPerEm : fallbackAdvance(m))
    if (prev !== null) width += m.kerning[prev + ch] ?? 0
    prev = ch
  }
  return width
}

/** Advance width of `text` in pixels at `emPx`. */
export function measureText(faceId: string, text: string, emPx: number): number {
  const m = fontMetrics(faceId)
  return (measureUnits(faceId, text) * emPx) / m.unitsPerEm
}

/** Vertical metrics in pixels at `emPx`. */
export interface VerticalMetrics {
  /** libass's line box above the baseline (winAscent). */
  ascent: number
  /** libass's line box below the baseline (winDescent). */
  descent: number
  capHeight: number
  xHeight: number
}

export function verticalMetrics(faceId: string, emPx: number): VerticalMetrics {
  const m = fontMetrics(faceId)
  const k = emPx / m.unitsPerEm
  return {
    ascent: m.winAscent * k,
    descent: m.winDescent * k,
    capHeight: m.capHeight * k,
    xHeight: m.xHeight * k,
  }
}

/** The ASS `\fs` value that renders this face at `emPx` (libass: `\fs` = winAscent + winDescent). */
export function assFontSize(faceId: string, emPx: number): number {
  const m = fontMetrics(faceId)
  return (emPx * (m.winAscent + m.winDescent)) / m.unitsPerEm
}
