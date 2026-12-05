/** Precomputed metrics for one bundled font face (generated; see scripts/build-font-metrics.mjs). */
export interface FontMetrics {
  /** The family name libass matches (name ID 1). */
  family: string
  unitsPerEm: number
  /** OS/2 usWinAscent / usWinDescent. libass sizes text so `\fs` = winAscent + winDescent. */
  winAscent: number
  winDescent: number
  capHeight: number
  xHeight: number
  /** Advance width per character, in font units. Missing characters use a fallback. */
  advances: Readonly<Record<string, number>>
  /** Kerning (and ligature) adjustment per character pair, in font units. Only non-zero pairs. */
  kerning: Readonly<Record<string, number>>
}
