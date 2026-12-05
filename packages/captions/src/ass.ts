/**
 * Caption layout → ASS subtitle file (D-013). The same file is burned in by libass in
 * ffmpeg (export) and drawn by JASSUB (libass in WebAssembly) in the preview, so it only
 * uses standard libass features.
 *
 * Each word is its own positioned event (`\an5\pos`), split into explicit states
 * (before, while and after it's spoken) instead of `\k` karaoke: that gives exact
 * control over color, scale and the box behind the word. Output is deterministic: the
 * same input gives a byte-identical file.
 */
import { type CaptionInput, type CaptionLayout, inkExtent, layoutCaptions } from './layout'
import { assFontSize } from './measure'
import type { CaptionStyle, Color } from './template'

// ─── Formatting helpers ──────────────────────────────────────────────────────────────

/** A number with at most two decimals and no trailing zeros. */
export function num(n: number): string {
  const r = Math.round(n * 100) / 100
  return Object.is(r, -0) ? '0' : String(r)
}

/** Seconds → integer centiseconds, the precision of ASS times. */
export function toCs(seconds: number): number {
  return Math.max(0, Math.round(seconds * 100))
}

/** Centiseconds → `H:MM:SS.cc`. */
export function assTime(cs: number): string {
  const h = Math.floor(cs / 360000)
  const m = Math.floor((cs % 360000) / 6000)
  const s = Math.floor((cs % 6000) / 100)
  const c = cs % 100
  const p2 = (v: number) => String(v).padStart(2, '0')
  return `${h}:${p2(m)}:${p2(s)}.${p2(c)}`
}

function hex2(n: number): string {
  return n.toString(16).toUpperCase().padStart(2, '0')
}

function rgba(color: Color): { r: number; g: number; b: number; a: number } {
  const v = color.slice(1)
  return {
    r: Number.parseInt(v.slice(0, 2), 16),
    g: Number.parseInt(v.slice(2, 4), 16),
    b: Number.parseInt(v.slice(4, 6), 16),
    a: v.length === 8 ? Number.parseInt(v.slice(6, 8), 16) : 255,
  }
}

/** `#RRGGBB[AA]` → ASS style color `&HAABBGGRR` (ASS alpha: 00 opaque, FF transparent). */
export function assStyleColor(color: Color): string {
  const { r, g, b, a } = rgba(color)
  return `&H${hex2(255 - a)}${hex2(b)}${hex2(g)}${hex2(r)}`
}

/** `#RRGGBB[AA]` → override tags for a color slot (1 = fill, 3 = outline, 4 = shadow). */
export function assColorTags(slot: 1 | 3 | 4, color: Color): string {
  const { r, g, b, a } = rgba(color)
  return `\\${slot}c&H${hex2(b)}${hex2(g)}${hex2(r)}&\\${slot}a&H${hex2(255 - a)}&`
}

/**
 * Escapes user text for an ASS Dialogue line: `{` and `}` would start and end override
 * blocks, and a backslash before `n`, `N` or `h` would become a line break or a hard
 * space. Line breaks and tabs never reach here (cleanText collapses them), but are
 * turned into spaces defensively.
 */
export function escapeAssText(text: string): string {
  let out = ''
  const chars = [...text]
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!
    const next = chars[i + 1]
    if (c === '{' || c === '}') out += `\\${c}`
    else if (c === '\\') out += next === 'n' || next === 'N' || next === 'h' ? '\\⁠' : '\\'
    else if (c === '\n' || c === '\r' || c === '\t') out += ' '
    else out += c
  }
  return out
}

/** A rounded rectangle as an ASS drawing (`\p1`), with its top-left corner at 0,0. */
export function roundedRectPath(width: number, height: number, radius: number): string {
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  const r = Math.round(Math.max(0, Math.min(radius, w / 2, h / 2)))
  if (r === 0) return `m 0 0 l ${w} 0 l ${w} ${h} l 0 ${h}`
  // Cubic Bézier approximation of a quarter circle.
  const k = Math.round(r * 0.4477) // r * (1 - 0.5523)
  return [
    `m ${r} 0`,
    `l ${w - r} 0`,
    `b ${w - k} 0 ${w} ${k} ${w} ${r}`,
    `l ${w} ${h - r}`,
    `b ${w} ${h - k} ${w - k} ${h} ${w - r} ${h}`,
    `l ${r} ${h}`,
    `b ${k} ${h} 0 ${h - k} 0 ${h - r}`,
    `l 0 ${r}`,
    `b 0 ${k} ${k} 0 ${r} 0`,
  ].join(' ')
}

// ─── The file ────────────────────────────────────────────────────────────────────

const STYLE_FORMAT =
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding'
const EVENT_FORMAT =
  'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'

/** Layers: line backgrounds under highlight boxes under text. */
const LAYER_BACKGROUND = 0
const LAYER_BOX = 1
const LAYER_TEXT = 2

interface Event {
  layer: number
  start: number
  end: number
  style: string
  text: string
}

function styleLine(
  name: string,
  font: string,
  size: number,
  fill: Color,
  outline: Color,
  back: Color,
  outlineWidth: number,
  shadow: number,
): string {
  const f = assStyleColor(fill)
  return `Style: ${name},${font},${num(size)},${f},${f},${assStyleColor(outline)},${assStyleColor(back)},0,0,0,0,100,100,0,0,1,${num(outlineWidth)},${num(shadow)},5,0,0,0,1`
}

/** The fill a word gets when it isn't the active word. */
function restingColor(style: CaptionStyle, keyword: boolean): Color {
  return keyword && style.keywordColor ? style.keywordColor : style.textColor
}

/** Adds an event, or extends the previous one when it's identical and adjacent. */
function pushEvent(events: Event[], e: Event): void {
  if (e.end <= e.start) return
  const last = events[events.length - 1]
  if (
    last &&
    last.end === e.start &&
    last.layer === e.layer &&
    last.style === e.style &&
    last.text === e.text
  ) {
    last.end = e.end
    return
  }
  events.push(e)
}

/** Writes an ASS file for a computed layout. */
export function layoutToAss(layout: CaptionLayout, input: Pick<CaptionInput, 'template'>): string {
  const { style, face, output, scale } = layout
  const pop = input.template.pop
  const baseFs = assFontSize(face.id, layout.fontPx)
  const outlineWidth = style.outlineWidth * scale
  const shadowDepth = style.shadowDepth * scale
  const pad = style.boxPadding * scale
  const radius = style.boxRadius * scale

  const header = [
    '[Script Info]',
    '; Generated by VeroClip (packages/captions). Times are output-timeline seconds.',
    'ScriptType: v4.00+',
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    'Kerning: yes',
    'YCbCr Matrix: None',
    `PlayResX: ${output.width}`,
    `PlayResY: ${output.height}`,
    `LayoutResX: ${output.width}`,
    `LayoutResY: ${output.height}`,
    '',
    '[V4+ Styles]',
    STYLE_FORMAT,
    styleLine(
      'Text',
      face.family,
      baseFs,
      style.textColor,
      style.outlineColor,
      style.shadowColor,
      outlineWidth,
      shadowDepth,
    ),
    styleLine(
      'Box',
      face.family,
      baseFs,
      style.highlightBoxColor ?? '#00000000',
      '#00000000',
      '#00000000',
      0,
      0,
    ),
    styleLine(
      'Background',
      face.family,
      baseFs,
      style.backgroundColor ?? '#00000000',
      '#00000000',
      '#00000000',
      0,
      0,
    ),
    '',
    '[Events]',
    EVENT_FORMAT,
  ]

  const events: Event[] = []
  for (const page of layout.pages) {
    const p0 = toCs(page.start)
    const p1 = toCs(page.end)
    if (p1 <= p0) continue
    const k = page.fontPx / layout.fontPx
    const fsTag = k === 1 ? '' : `\\fs${num(baseFs * k)}`
    const m = {
      ascent: layout.metrics.ascent * k,
      descent: layout.metrics.descent * k,
      capHeight: layout.metrics.capHeight * k,
      xHeight: layout.metrics.xHeight * k,
    }
    const [inkTop, inkBottom] = inkExtent(style, m, page.fontPx)
    // With \an5 libass centers the line box (winAscent above the baseline, winDescent below).
    const textOffset = (m.ascent - m.descent) / 2
    const boxPad = pad * k
    const boxHeight = inkBottom - inkTop + 2 * boxPad

    for (const line of page.lines) {
      const inkMid = line.baseline + (inkTop + inkBottom) / 2
      if (style.backgroundColor) {
        const w = line.width + 2 * boxPad
        pushEvent(events, {
          layer: LAYER_BACKGROUND,
          start: p0,
          end: p1,
          style: 'Background',
          text: `{\\an5\\pos(${num(line.left + line.width / 2)},${num(inkMid)})\\p1}${roundedRectPath(w, boxHeight, radius * k)}`,
        })
      }
      for (const word of line.words) {
        const a0 = Math.min(Math.max(toCs(word.activeStart), p0), p1)
        const a1 = Math.min(Math.max(toCs(word.activeEnd), a0), p1)
        const pos = `\\an5\\pos(${num(word.x)},${num(line.baseline - textOffset)})`
        const resting = restingColor(style, word.keyword)
        const restFill = resting === style.textColor ? '' : assColorTags(1, resting)
        const restText = `{${pos}${fsTag}${restFill}}${escapeAssText(word.text)}`

        const activeColor = style.highlightColor ?? resting
        const activeFill = activeColor === style.textColor ? '' : assColorTags(1, activeColor)
        let popTags = ''
        if (pop) {
          // Long words pop less, so they never run into their neighbours.
          const peak = num(Math.min(pop.peakScale, word.maxScale) * 100)
          const rest = num(Math.min(pop.restScale, word.maxScale) * 100)
          const rise = pop.riseMs
          popTags = `\\t(0,${rise},\\fscx${peak}\\fscy${peak})\\t(${rise},${rise + pop.settleMs},\\fscx${rest}\\fscy${rest})`
        }
        const activeText = `{${pos}${fsTag}${activeFill}${popTags}}${escapeAssText(word.text)}`

        pushEvent(events, { layer: LAYER_TEXT, start: p0, end: a0, style: 'Text', text: restText })
        pushEvent(events, {
          layer: LAYER_TEXT,
          start: a0,
          end: a1,
          style: 'Text',
          text: activeText,
        })
        pushEvent(events, { layer: LAYER_TEXT, start: a1, end: p1, style: 'Text', text: restText })

        if (style.highlightBoxColor && a1 > a0) {
          const w = word.width + 2 * boxPad
          events.push({
            layer: LAYER_BOX,
            start: a0,
            end: a1,
            style: 'Box',
            text: `{\\an5\\pos(${num(word.x)},${num(inkMid)})\\p1}${roundedRectPath(w, boxHeight, radius * k)}`,
          })
        }
      }
    }
  }

  const lines = events.map(
    (e) =>
      `Dialogue: ${e.layer},${assTime(e.start)},${assTime(e.end)},${e.style},,0,0,0,,${e.text}`,
  )
  return `${[...header, ...lines].join('\n')}\n`
}

/**
 * Generates the ASS captions for a clip: words mapped to the output timeline, grouped into
 * pages, wrapped, positioned, and written with the template's highlight.
 */
export function generateAss(input: CaptionInput): string {
  return layoutToAss(layoutCaptions(input), input)
}
