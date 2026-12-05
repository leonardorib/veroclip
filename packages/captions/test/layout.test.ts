import { describe, expect, it } from 'vitest'
import {
  layoutCaptions,
  pageAt,
  paginate,
  splitAtHardBreaks,
  type WrapItem,
  wrapLines,
} from '../src/layout'
import { getTemplate, TEMPLATES } from '../src/templates'
import { timeWords } from '../src/timing'
import { PORTRAIT, RANGES, WORDS, w } from './fixtures'

const item = (text: string): WrapItem => ({ text, width: text.length * 10 })
const items = (s: string) => s.split(' ').map(item)

describe('wrapLines', () => {
  const limits = { maxLines: 2, maxChars: 100, maxWidth: 200, spaceWidth: 10 }

  it('uses one line when everything fits', () => {
    expect(wrapLines(items('aa bb cc'), limits)).toEqual([0, 3])
  })

  it('uses the fewest lines, then the most even widths', () => {
    // 4 words of 60 px: 270 px on one line is too wide; 2 + 2 is the even split.
    expect(wrapLines(items('aaaaaa bbbbbb cccccc dddddd'), limits)).toEqual([0, 2, 4])
    // A long first word: the break goes after it.
    expect(wrapLines(items('aaaaaaaaaaaaaaa bb cc'), limits)).toEqual([0, 1, 3])
  })

  it('respects the character limit', () => {
    const narrow = { ...limits, maxWidth: 10_000, maxChars: 8 }
    // A tie between two splits goes to the shorter top line (bottom-heavy).
    expect(wrapLines(items('aaa bbb ccc'), narrow)).toEqual([0, 1, 3])
  })

  it('gives a too-long word its own line', () => {
    expect(wrapLines(items('aaaaaaaaaaaaaaaaaaaaaaaaa bb'), limits)).toEqual([0, 1, 2])
  })

  it('returns null when the words need more lines than allowed', () => {
    expect(wrapLines(items('aaaaaaaaaaaaaaa bbbbbbbbbbbbbbb ccccccccccccccc'), limits)).toBeNull()
  })
})

describe('paging', () => {
  it('splits at sentence ends and long pauses', () => {
    const words = timeWords(
      [w('One', 0, 0.2), w('two.', 0.3, 0.5), w('Three', 0.6, 0.8), w('four', 2, 2.2)],
      [[0, 3]],
    )
    const chunks = splitAtHardBreaks(words, 0.6, true)
    expect(chunks.map((c) => c.map((x) => x.text))).toEqual([['One', 'two.'], ['Three'], ['four']])
    const noSentence = splitAtHardBreaks(words, 0.6, false)
    expect(noSentence.map((c) => c.length)).toEqual([3, 1])
  })

  it('makes the fewest, evenest pages', () => {
    const fitsAll = () => true
    const never = () => false
    // A tie goes to the shorter first page.
    expect(paginate(5, 4, fitsAll, never)).toEqual([
      [0, 2],
      [2, 5],
    ])
    expect(paginate(8, 4, fitsAll, never)).toEqual([
      [0, 4],
      [4, 8],
    ])
    expect(paginate(3, 1, fitsAll, never)).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
    ])
  })

  it('prefers to break after a comma when the page count is the same', () => {
    const fitsAll = () => true
    expect(paginate(6, 4, fitsAll, (i) => i === 1)).toEqual([
      [0, 2],
      [2, 6],
    ])
  })

  it('splits pages that do not fit', () => {
    const fitsTwo = (a: number, b: number) => b - a <= 2
    expect(paginate(5, 10, fitsTwo, () => false)).toHaveLength(3)
  })
})

describe('layoutCaptions', () => {
  it('lays out every surviving word once, in order, within the template limits', () => {
    for (const template of TEMPLATES) {
      const layout = layoutCaptions({ template, words: WORDS, ranges: RANGES, output: PORTRAIT })
      const placed = layout.pages.flatMap((p) => p.lines.flatMap((l) => l.words))
      expect(placed.map((x) => x.index)).toEqual(timeWords(WORDS, RANGES).map((x) => x.index))
      for (const page of layout.pages) {
        expect(page.lines.length).toBeLessThanOrEqual(template.style.maxLines)
        const count = page.lines.reduce((n, l) => n + l.words.length, 0)
        expect(count).toBeLessThanOrEqual(template.style.wordsPerPage)
      }
    }
  })

  it('never puts the end of one sentence and the start of the next on a page', () => {
    const layout = layoutCaptions({
      template: getTemplate('clean'),
      words: WORDS,
      ranges: RANGES,
      output: PORTRAIT,
    })
    for (const page of layout.pages) {
      const texts = page.lines.flatMap((l) => l.words.map((x) => x.text))
      const endIdx = texts.findIndex((t) => /[.!?]$/.test(t))
      expect(endIdx === -1 || endIdx === texts.length - 1).toBe(true)
    }
  })

  it('times pages and active words without gaps or overlaps', () => {
    for (const template of TEMPLATES) {
      const layout = layoutCaptions({ template, words: WORDS, ranges: RANGES, output: PORTRAIT })
      let prevEnd = 0
      for (const page of layout.pages) {
        expect(page.start).toBeGreaterThanOrEqual(prevEnd - 1e-9)
        expect(page.end).toBeGreaterThan(page.start)
        prevEnd = page.end
        const flat = page.lines.flatMap((l) => l.words)
        expect(flat[0]!.activeStart).toBeCloseTo(page.start)
        expect(flat[flat.length - 1]!.activeEnd).toBeCloseTo(page.end)
        for (let i = 1; i < flat.length; i++) {
          expect(flat[i]!.activeStart).toBeCloseTo(flat[i - 1]!.activeEnd)
        }
      }
      // Nothing is shown past the end of the clip.
      expect(prevEnd).toBeLessThanOrEqual(8.2 + 1e-9)
    }
  })

  it('keeps every word inside the frame, shrinking a word that is too wide', () => {
    const long = [w('Inconstitucionalissimamente', 0, 1), w('ok', 1, 1.2)]
    for (const template of TEMPLATES) {
      for (const output of [
        PORTRAIT,
        { width: 720, height: 1280 },
        { width: 1080, height: 1080 },
      ]) {
        const layout = layoutCaptions({ template, words: long, ranges: [[0, 2]], output })
        const margin = layout.style.marginX * layout.scale
        for (const page of layout.pages) {
          for (const line of page.lines) {
            expect(line.left).toBeGreaterThanOrEqual(margin - 1)
            expect(line.left + line.width).toBeLessThanOrEqual(output.width - margin + 1)
            expect(line.baseline).toBeGreaterThan(0)
            expect(line.baseline).toBeLessThan(output.height)
          }
        }
      }
    }
  })

  it('scales with the output width', () => {
    const template = getTemplate('karaoke')
    const full = layoutCaptions({ template, words: WORDS, ranges: RANGES, output: PORTRAIT })
    const small = layoutCaptions({
      template,
      words: WORDS,
      ranges: RANGES,
      output: { width: 720, height: 1280 },
    })
    expect(small.fontPx).toBeCloseTo((full.fontPx * 720) / 1080)
    const a = full.pages[0]!.lines[0]!
    const b = small.pages[0]!.lines[0]!
    expect(b.width).toBeCloseTo((a.width * 720) / 1080, 3)
    expect(b.baseline).toBeCloseTo((a.baseline * 720) / 1080, 3)
  })

  it('places the caption block at the style position, clamped to the frame', () => {
    const template = getTemplate('one-word')
    const mid = layoutCaptions({
      template,
      style: { position: 50 },
      words: WORDS,
      ranges: RANGES,
      output: PORTRAIT,
    })
    const line = mid.pages[0]!.lines[0]!
    const inkMid = line.baseline - mid.metrics.capHeight / 2
    expect(inkMid).toBeCloseTo(960, 0)
    const bottom = layoutCaptions({
      template,
      style: { position: 100 },
      words: WORDS,
      ranges: RANGES,
      output: PORTRAIT,
    })
    expect(bottom.pages[0]!.lines[0]!.baseline).toBeLessThan(1920 * 0.97)
  })

  it('moves the block sideways to the style position, inside the side margins', () => {
    const at = (template: string, positionX: number) =>
      layoutCaptions({
        template: getTemplate(template),
        style: { positionX },
        words: WORDS,
        ranges: RANGES,
        output: PORTRAIT,
      })
    // Centered by default: every line is centered on the frame.
    for (const page of at('karaoke', 50).pages) {
      expect(page.centerX).toBeCloseTo(540, 6)
      for (const line of page.lines) expect(line.left + line.width / 2).toBeCloseTo(540, 6)
    }
    // One word at a time: short pages move freely.
    const left = at('one-word', 30)
    const short = left.pages.find((p) => p.centerRange.minX <= 0.3 * 1080)!
    expect(short.centerX).toBeCloseTo(0.3 * 1080, 6)
    for (const line of short.lines) expect(line.left + line.width / 2).toBeCloseTo(324, 6)
    // Far left: clamped, so the ink starts at the margin, never off the frame.
    const style = getTemplate('karaoke').style
    const margin = (style.marginX + style.outlineWidth) * (1080 / 1080)
    for (const page of at('karaoke', 0).pages) {
      expect(page.centerX).toBeCloseTo(page.centerRange.minX, 6)
      expect(Math.min(...page.lines.map((l) => l.left))).toBeCloseTo(margin, 3)
      for (const line of page.lines) {
        expect(line.left + line.width / 2).toBeCloseTo(page.centerX, 6)
        // A word alone on its line can't grow past the margin.
        if (line.words.length === 1) {
          const w = line.words[0]!
          expect(w.x - (w.width * w.maxScale) / 2).toBeGreaterThanOrEqual(margin - 1e-6)
        }
      }
    }
  })

  it('reports each page box around its words, and the page at a time', () => {
    const layout = layoutCaptions({
      template: getTemplate('karaoke'),
      style: { positionX: 40, position: 30 },
      words: WORDS,
      ranges: RANGES,
      output: PORTRAIT,
    })
    for (const page of layout.pages) {
      const { left, top, width, height } = page.box
      expect(left + width / 2).toBeCloseTo(page.centerX, 6)
      expect(top + height / 2).toBeCloseTo(page.centerY, 6)
      for (const line of page.lines) {
        expect(line.left).toBeGreaterThanOrEqual(left)
        expect(line.left + line.width).toBeLessThanOrEqual(left + width + 1e-6)
        expect(line.baseline).toBeGreaterThan(top)
        expect(line.baseline).toBeLessThan(top + height)
      }
      expect(pageAt(layout, (page.start + page.end) / 2)).toBe(page)
    }
    expect(pageAt(layout, -1)).toBeNull()
  })

  it('applies style overrides and ignores invalid ones', () => {
    const layout = layoutCaptions({
      template: getTemplate('karaoke'),
      style: { wordsPerPage: 2, fontSize: 'huge', uppercase: false },
      words: WORDS,
      ranges: RANGES,
      output: PORTRAIT,
    })
    expect(layout.style.wordsPerPage).toBe(2)
    expect(layout.style.fontSize).toBe(getTemplate('karaoke').style.fontSize)
    expect(layout.pages[0]!.lines[0]!.words[0]!.text).toBe('Então,')
    expect(Math.max(...layout.pages.map((p) => p.lines.flatMap((l) => l.words).length))).toBe(2)
  })

  it('returns no pages when nothing survives', () => {
    const layout = layoutCaptions({
      template: getTemplate('karaoke'),
      words: WORDS,
      ranges: [[0, 50]],
      output: PORTRAIT,
    })
    expect(layout.pages).toEqual([])
  })
})
