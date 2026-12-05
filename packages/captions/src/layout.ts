/**
 * Caption layout, independent of the renderer: which words are on screen when (pages),
 * how they wrap into lines, and where each word sits in output pixels. The ASS writer
 * draws this layout; a canvas renderer could draw the same one.
 *
 * Words are positioned one by one (not left to the renderer's line layout), so the
 * highlight box always sits behind its word and a popping word grows in place without
 * pushing its neighbours.
 */
import { normalizeRanges, outputDuration, type Range, type Word } from '@veroclip/core'
import { type FontFace, resolveFontFace } from './fonts'
import { measureText, type VerticalMetrics, verticalMetrics } from './measure'
import { type CaptionStyle, type CaptionTemplate, REFERENCE_WIDTH, resolveStyle } from './template'
import { markKeywords, type TimedWord, timeWords } from './timing'

export interface OutputSize {
  width: number
  height: number
}

export interface CaptionInput {
  template: CaptionTemplate
  /** Style overrides (the clip's `CaptionSettings.style`); invalid fields are ignored. */
  style?: unknown
  /** The transcript's words (indices are the keys of `textEdits`). Times in source seconds. */
  words: readonly Word[]
  /** The clip's kept source ranges (D-023). */
  ranges: readonly Range[]
  output: OutputSize
  /** The clip's keywords, drawn in the style's keyword color. */
  keywords?: readonly string[]
  /** Text replacements by transcript word index; timings are kept. */
  textEdits?: Readonly<Record<string, string>>
}

export interface LaidOutWord {
  /** Transcript index. */
  index: number
  /** Text as drawn (uppercased if the style says so). */
  text: string
  keyword: boolean
  /** When this word is the active (spoken) word, output seconds. `activeEnd` may equal `activeStart`. */
  activeStart: number
  activeEnd: number
  /** Horizontal center and advance width, output pixels. */
  x: number
  width: number
  /**
   * The largest scale this word can be drawn at (around its center) without running
   * into its neighbours or out of the frame. Animations that grow the word cap at this.
   */
  maxScale: number
}

export interface LaidOutLine {
  /** Baseline, output pixels from the top. */
  baseline: number
  /** Left edge and width of the line's advance box, output pixels. */
  left: number
  width: number
  words: LaidOutWord[]
}

export interface CaptionPage {
  /** On screen from `start` to `end`, output seconds. */
  start: number
  end: number
  /** Font size for this page, output pixels (smaller than the style's when a word is too wide). */
  fontPx: number
  lines: LaidOutLine[]
  /** The block's center, output pixels (the style's position, kept inside the frame). */
  centerX: number
  centerY: number
  /** Where the center may go for this page: the block stays inside the margins. */
  centerRange: { minX: number; maxX: number; minY: number; maxY: number }
  /** The block's outer box (ink, plus the outline or box padding), output pixels. */
  box: { left: number; top: number; width: number; height: number }
}

export interface CaptionLayout {
  style: CaptionStyle
  face: FontFace
  output: OutputSize
  /** Output pixels per reference pixel. */
  scale: number
  /** Font size at full scale, output pixels. */
  fontPx: number
  /** Vertical metrics at `fontPx`. */
  metrics: VerticalMetrics
  pages: CaptionPage[]
}

/** Output pixels per reference pixel: sizes follow the output width. */
export function outputScale(output: OutputSize): number {
  return output.width / REFERENCE_WIDTH
}

export function displayText(text: string, style: CaptionStyle): string {
  return style.uppercase ? text.toUpperCase() : text
}

// ─── Line wrapping ────────────────────────────────────────────────────────────────

export interface WrapLimits {
  maxLines: number
  maxChars: number
  /** Output pixels. */
  maxWidth: number
  spaceWidth: number
}

export interface WrapItem {
  text: string
  width: number
}

function lineWidth(items: readonly WrapItem[], a: number, b: number, space: number): number {
  let w = 0
  for (let i = a; i < b; i++) w += items[i]!.width
  return w + Math.max(0, b - a - 1) * space
}

function lineChars(items: readonly WrapItem[], a: number, b: number): number {
  let n = 0
  for (let i = a; i < b; i++) n += [...items[i]!.text].length
  return n + Math.max(0, b - a - 1)
}

/**
 * Splits items into at most `maxLines` lines, each within `maxChars` and `maxWidth` (a
 * single word that's too long gets a line of its own). Uses the fewest lines, then the
 * most even line widths; a tie goes to the shorter top line (bottom-heavy, as subtitles do). Returns the line break indices (`[0, ..., n]`) or `null` if
 * the items don't fit.
 */
export function wrapLines(items: readonly WrapItem[], limits: WrapLimits): number[] | null {
  const n = items.length
  if (n === 0) return [0]
  const fits = (a: number, b: number): boolean =>
    b - a === 1 ||
    (lineChars(items, a, b) <= limits.maxChars &&
      lineWidth(items, a, b, limits.spaceWidth) <= limits.maxWidth)
  for (let lines = 1; lines <= Math.min(limits.maxLines, n); lines++) {
    // best[k][i]: smallest possible widest line when the first i items make k lines.
    const best: number[][] = []
    const from: number[][] = []
    for (let k = 0; k <= lines; k++) {
      best.push(new Array(n + 1).fill(Number.POSITIVE_INFINITY))
      from.push(new Array(n + 1).fill(-1))
    }
    best[0]![0] = 0
    for (let k = 1; k <= lines; k++) {
      for (let i = 1; i <= n; i++) {
        for (let j = k - 1; j < i; j++) {
          const prev = best[k - 1]![j]!
          if (!Number.isFinite(prev) || !fits(j, i)) continue
          const v = Math.max(prev, lineWidth(items, j, i, limits.spaceWidth))
          if (v < best[k]![i]! - 1e-9) {
            best[k]![i] = v
            from[k]![i] = j
          }
        }
      }
    }
    if (Number.isFinite(best[lines]![n]!)) {
      const breaks = [n]
      let i = n
      for (let k = lines; k > 0; k--) {
        i = from[k]![i]!
        breaks.unshift(i)
      }
      return breaks
    }
  }
  return null
}

// ─── Paging ───────────────────────────────────────────────────────────────────────

/** Splits words where a page must end: sentence ends and long pauses. */
export function splitAtHardBreaks(
  words: readonly TimedWord[],
  pauseBreak: number,
  breakAtSentenceEnd: boolean,
): TimedWord[][] {
  const chunks: TimedWord[][] = []
  let cur: TimedWord[] = []
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!
    cur.push(w)
    const next = words[i + 1]
    if (!next || (breakAtSentenceEnd && w.sentenceEnd) || next.start - w.end >= pauseBreak) {
      chunks.push(cur)
      cur = []
    }
  }
  return chunks
}

const PAGE_COST = 1000
const BALANCE_WEIGHT = 5
const SOFT_BREAK_BONUS = 80

/**
 * Splits a chunk into pages: the fewest pages that fit, then pages of even size, then
 * breaks after commas. A tie goes to the shorter first page. `fits(a, b)` says whether words `[a, b)` fit on one page.
 */
export function paginate(
  count: number,
  maxWords: number,
  fits: (a: number, b: number) => boolean,
  softBreakAfter: (i: number) => boolean,
): [number, number][] {
  const cost = new Array<number>(count + 1).fill(Number.POSITIVE_INFINITY)
  const from = new Array<number>(count + 1).fill(-1)
  cost[0] = 0
  for (let i = 1; i <= count; i++) {
    for (let j = Math.max(0, i - maxWords); j < i; j++) {
      if (!Number.isFinite(cost[j]!)) continue
      // A page that doesn't fit is still allowed when it's a single word (it shrinks).
      if (i - j > 1 && !fits(j, i)) continue
      const size = i - j
      let c = cost[j]! + PAGE_COST + BALANCE_WEIGHT * size * size
      if (i < count && softBreakAfter(i - 1)) c -= SOFT_BREAK_BONUS
      if (c < cost[i]! - 1e-9) {
        cost[i] = c
        from[i] = j
      }
    }
  }
  const pages: [number, number][] = []
  let i = count
  while (i > 0) {
    const j = from[i]!
    pages.unshift([j, i])
    i = j
  }
  return pages
}

// ─── Layout ───────────────────────────────────────────────────────────────────────

/** Vertical extent of the ink of a line, relative to its baseline (negative = above). */
export function inkExtent(
  style: CaptionStyle,
  m: VerticalMetrics,
  fontPx: number,
): [number, number] {
  // Uppercase text sits between the baseline and the cap height. Mixed case also has
  // descenders; leave room for them so boxes don't cut "g" and "p".
  return [-m.capHeight, style.uppercase ? 0 : 0.2 * fontPx]
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi)
}

/** The page on screen at an output time, or null between pages. */
export function pageAt(layout: CaptionLayout, t: number): CaptionPage | null {
  return layout.pages.find((p) => t >= p.start && t < p.end) ?? null
}

export function layoutCaptions(input: CaptionInput): CaptionLayout {
  const { template, output } = input
  const style = resolveStyle(template, input.style)
  const face = resolveFontFace(style.fontFamily, style.fontWeight)
  const scale = outputScale(output)
  const fontPx = style.fontSize * scale
  const metrics = verticalMetrics(face.id, fontPx)
  const ranges = normalizeRanges(input.ranges)
  const total = outputDuration(ranges)

  const words = timeWords(input.words, ranges, input.textEdits)
  markKeywords(words, input.keywords ?? [])

  // Room for a line: the frame minus margins, the outline, and any box padding.
  const hasBox = style.highlightBoxColor !== null || style.backgroundColor !== null
  const pad = (hasBox ? style.boxPadding : 0) * scale
  const outline = style.outlineWidth * scale
  const edge = Math.max(outline, pad)
  /** The left and right limits of the ink, output pixels. */
  const sideMargin = style.marginX * scale + edge
  const maxWidth = Math.max(fontPx, output.width - 2 * sideMargin)
  // A popping word must still fit the frame at its largest.
  const popGrowth = template.pop ? Math.max(template.pop.peakScale, template.pop.restScale) : 1

  const items = words.map((w) => {
    const text = displayText(w.text, style)
    return { text, width: measureText(face.id, text, fontPx) * popGrowth }
  })
  // The gap between words: a space, plus room for a popping word to grow into, and wide
  // enough that a highlight box doesn't touch the neighbouring words.
  let spaceWidth = measureText(face.id, ' ', fontPx)
  if (template.pop) spaceWidth += (template.pop.peakScale - 1) * fontPx
  if (style.highlightBoxColor !== null) {
    spaceWidth = Math.max(spaceWidth, style.boxPadding * scale + outline + 0.12 * fontPx)
  }
  const limits: WrapLimits = {
    maxLines: style.maxLines,
    maxChars: style.maxCharsPerLine,
    maxWidth,
    spaceWidth,
  }

  const pageRanges: [number, number][] = []
  let offset = 0
  for (const chunk of splitAtHardBreaks(
    words,
    template.paging.pauseBreak,
    template.paging.breakAtSentenceEnd,
  )) {
    const base = offset
    const pages = paginate(
      chunk.length,
      style.wordsPerPage,
      (a, b) => wrapLines(items.slice(base + a, base + b), limits) !== null,
      (i) => chunk[i]!.softBreak,
    )
    for (const [a, b] of pages) pageRanges.push([base + a, base + b])
    offset += chunk.length
  }

  const pages: CaptionPage[] = []
  for (let p = 0; p < pageRanges.length; p++) {
    const [a, b] = pageRanges[p]!
    const pageWords = words.slice(a, b)
    const firstWord = pageWords[0]!
    const lastWord = pageWords[pageWords.length - 1]!
    const nextStart = pageRanges[p + 1] ? words[pageRanges[p + 1]![0]]!.start : total
    const start = firstWord.start
    let end = Math.min(nextStart, Math.max(lastWord.end, start) + template.paging.linger, total)
    if (end <= start) end = Math.min(start + 0.1, Math.max(nextStart, start + 0.01))

    // Wrap at full size; shrink the page if a single word is wider than the frame allows.
    const pageItems = items.slice(a, b)
    const breaks =
      wrapLines(pageItems, limits) ?? pageItems.map((_, i) => i).concat(pageItems.length)
    const lineCount = breaks.length - 1
    let widest = 0
    for (let l = 0; l < lineCount; l++) {
      widest = Math.max(widest, lineWidth(pageItems, breaks[l]!, breaks[l + 1]!, spaceWidth))
    }
    const shrink = widest > maxWidth ? maxWidth / widest : 1
    const pagePx = fontPx * shrink
    const m = shrink === 1 ? metrics : verticalMetrics(face.id, pagePx)
    const space = spaceWidth * shrink

    const lineWords = []
    for (let l = 0; l < lineCount; l++) {
      const from = breaks[l]!
      const to = breaks[l + 1]!
      const widths = pageWords.slice(from, to).map((w, k) => {
        const text = pageItems[from + k]!.text
        return { w, text, width: measureText(face.id, text, pagePx) }
      })
      const width = widths.reduce((s, x) => s + x.width, 0) + (widths.length - 1) * space
      lineWords.push({ widths, width })
    }
    const blockWidth = Math.max(0, ...lineWords.map((l) => l.width))

    // The block is centered on the style's position, kept inside the frame.
    const lineHeight = pagePx * style.lineSpacing
    const [inkTop, inkBottom] = inkExtent(style, m, pagePx)
    const inkHeight = inkBottom - inkTop
    const blockHeight = (lineCount - 1) * lineHeight + inkHeight
    const safe = output.height * 0.03 + edge
    const centerRange = {
      minX: Math.min(output.width / 2, sideMargin + blockWidth / 2),
      maxX: Math.max(output.width / 2, output.width - sideMargin - blockWidth / 2),
      minY: safe + blockHeight / 2,
      maxY: output.height - safe - blockHeight / 2,
    }
    const centerX = clamp(
      (style.positionX / 100) * output.width,
      centerRange.minX,
      centerRange.maxX,
    )
    const centerY = Math.min(
      Math.max((style.position / 100) * output.height, centerRange.minY),
      centerRange.maxY,
    )
    const firstBaseline = centerY - blockHeight / 2 - inkTop

    const lines: LaidOutLine[] = []
    for (let l = 0; l < lineCount; l++) {
      const lineItems: LaidOutWord[] = []
      const { widths, width } = lineWords[l]!
      const left = centerX - width / 2
      // A growing word may use up to 60 % of the gap on each side; alone on its line, it
      // may grow until the nearer side margin.
      let x = left
      for (const { w, text, width: ww } of widths) {
        const room =
          widths.length > 1
            ? 0.6 * space
            : Math.max(0, Math.min(x - sideMargin, output.width - sideMargin - (x + ww)))
        lineItems.push({
          index: w.index,
          text,
          keyword: w.keyword,
          activeStart: 0,
          activeEnd: 0,
          x: x + ww / 2,
          width: ww,
          maxScale: ww > 0 ? 1 + (2 * room) / ww : 1,
        })
        x += ww + space
      }
      lines.push({ baseline: firstBaseline + l * lineHeight, left, width, words: lineItems })
    }

    // The active word stays active until the next one starts, so the highlight never blinks.
    const flat = lines.flatMap((l) => l.words)
    for (let k = 0; k < flat.length; k++) {
      const activeStart = Math.min(Math.max(pageWords[k]!.start, start), end)
      const activeEnd = k + 1 < flat.length ? Math.min(pageWords[k + 1]!.start, end) : end
      flat[k]!.activeStart = activeStart
      flat[k]!.activeEnd = Math.max(activeStart, activeEnd)
    }
    pages.push({
      start,
      end,
      fontPx: pagePx,
      lines,
      centerX,
      centerY,
      centerRange,
      box: {
        left: centerX - blockWidth / 2 - edge,
        top: centerY - blockHeight / 2 - edge,
        width: blockWidth + 2 * edge,
        height: blockHeight + 2 * edge,
      },
    })
  }

  return { style, face, output, scale, fontPx, metrics, pages }
}
