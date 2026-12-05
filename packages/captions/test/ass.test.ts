import { describe, expect, it } from 'vitest'
import {
  assColorTags,
  assStyleColor,
  assTime,
  escapeAssText,
  generateAss,
  num,
  roundedRectPath,
  toCs,
} from '../src/ass'
import { layoutCaptions } from '../src/layout'
import { getTemplate, TEMPLATES } from '../src/templates'
import { PORTRAIT, RANGES, WORDS, w } from './fixtures'

function dialogues(ass: string): string[] {
  return ass.split('\n').filter((l) => l.startsWith('Dialogue:'))
}

/** [layer, startCs, endCs, style, text] of each Dialogue line. */
function parse(line: string): [number, number, number, string, string] {
  const body = line.slice('Dialogue: '.length)
  const parts = body.split(',')
  const cs = (t: string) => {
    const [h, m, s] = t.split(':')
    return Math.round((Number(h) * 3600 + Number(m) * 60 + Number(s)) * 100)
  }
  return [Number(parts[0]), cs(parts[1]!), cs(parts[2]!), parts[3]!, parts.slice(9).join(',')]
}

describe('formatting', () => {
  it('formats times as H:MM:SS.cc', () => {
    expect(assTime(0)).toBe('0:00:00.00')
    expect(assTime(toCs(61.234))).toBe('0:01:01.23')
    expect(assTime(toCs(3725.5))).toBe('1:02:05.50')
  })

  it('converts colors to ASS byte order with inverted alpha', () => {
    expect(assStyleColor('#FFE14D')).toBe('&H004DE1FF')
    expect(assStyleColor('#00000080')).toBe('&H7F000000')
    expect(assColorTags(1, '#11223344')).toBe('\\1c&H332211&\\1a&HBB&')
  })

  it('prints numbers compactly and deterministically', () => {
    expect(num(540)).toBe('540')
    expect(num(1307.7777)).toBe('1307.78')
    expect(num(-0.001)).toBe('0')
  })

  it('draws a rounded rectangle starting at 0,0', () => {
    const path = roundedRectPath(100, 40, 10)
    expect(path.startsWith('m 10 0 l 90 0 b')).toBe(true)
    const nums = path.match(/-?\d+(\.\d+)?/g)!.map(Number)
    expect(Math.min(...nums)).toBe(0)
    expect(Math.max(...nums)).toBe(100)
    // The radius is capped at half the height.
    expect(roundedRectPath(100, 10, 50).startsWith('m 5 0')).toBe(true)
  })
})

describe('escapeAssText', () => {
  it('escapes override braces', () => {
    expect(escapeAssText('{bold}')).toBe('\\{bold\\}')
  })

  it('stops a backslash from becoming a line break or hard space', () => {
    expect(escapeAssText('a\\nb')).toBe('a\\\u2060nb')
    expect(escapeAssText('a\\Nb')).toBe('a\\\u2060Nb')
    expect(escapeAssText('a\\hb')).toBe('a\\\u2060hb')
    expect(escapeAssText('C:\\x')).toBe('C:\\x')
  })

  it('turns raw line breaks and tabs into spaces', () => {
    expect(escapeAssText('a\nb\tc')).toBe('a b c')
  })
})

describe('generateAss', () => {
  const input = {
    template: getTemplate('karaoke'),
    words: WORDS,
    ranges: RANGES,
    output: PORTRAIT,
    keywords: ['vantagem'],
  }

  it('writes a libass header sized to the output', () => {
    const ass = generateAss(input)
    expect(ass).toContain('PlayResX: 1080\nPlayResY: 1920\n')
    expect(ass).toContain('LayoutResX: 1080\nLayoutResY: 1920\n')
    expect(ass).toContain('ScaledBorderAndShadow: yes')
    expect(ass).toContain('WrapStyle: 2')
    expect(ass).toMatch(/^Style: Text,Poppins ExtraBold,/m)
    const small = generateAss({ ...input, output: { width: 720, height: 1280 } })
    expect(small).toContain('PlayResX: 720\nPlayResY: 1280\n')
  })

  it('is deterministic', () => {
    expect(generateAss(input)).toBe(generateAss(input))
  })

  it('uses explicit word states, not karaoke tags', () => {
    const ass = generateAss(input)
    expect(ass).not.toMatch(/\\k/)
    for (const line of dialogues(ass)) expect(line).toMatch(/\\an5\\pos\(/)
  })

  it('drops words inside cuts and times the rest on the output timeline', () => {
    const lines = dialogues(generateAss(input)).map(parse)
    expect(lines.some(([, , , , t]) => t.includes('CORTADO'))).toBe(false)
    // "ganha" (source 105.0–105.3) is active from output 4.20 s.
    const ganha = lines.filter(([, , , , t]) => t.endsWith('}GANHA'))
    const active = ganha.find(([, , , , t]) => t.includes('\\1c&H4DE1FF&'))!
    expect(active[1]).toBe(420)
    // Every event ends by the end of the clip (4.2 s + 4 s).
    expect(Math.max(...lines.map(([, , end]) => end))).toBeLessThanOrEqual(820)
  })

  it('highlights exactly one word at a time', () => {
    const lines = dialogues(generateAss(input)).map(parse)
    const active = lines.filter(([, , , , t]) => t.includes('\\1c&H4DE1FF&'))
    active.sort((a, b) => a[1] - b[1])
    for (let i = 1; i < active.length; i++) {
      expect(active[i]![1]).toBeGreaterThanOrEqual(active[i - 1]![2])
    }
    // A word's states tile its page: no gap and no double drawing.
    const ganha = lines.filter(([, , , , t]) => t.endsWith('}GANHA')).sort((a, b) => a[1] - b[1])
    for (let i = 1; i < ganha.length; i++) expect(ganha[i]![1]).toBe(ganha[i - 1]![2])
  })

  it('colors keywords only when the style has a keyword color', () => {
    const keywordFills = (ass: string) =>
      dialogues(ass)
        .map(parse)
        .filter(([, , , , t]) => t.endsWith('}VANTAGEM'))
        .filter(([, , , , t]) => t.includes('\\1c&H8AF05C&'))
    // No built-in template marks keywords (owner, 2026-11-09).
    for (const template of TEMPLATES) expect(template.style.keywordColor).toBeNull()
    expect(keywordFills(generateAss(input))).toHaveLength(0)
    const marked = generateAss({ ...input, style: { keywordColor: '#5CF08A' } })
    expect(keywordFills(marked).length).toBeGreaterThan(0)
  })

  it('keeps the line background on its line when the captions move sideways', () => {
    const style = { positionX: 20, backgroundColor: '#000000B3' }
    const lines = dialogues(generateAss({ ...input, template: getTemplate('clean'), style }))
      .map(parse)
      .filter(([, , , style]) => style === 'Background')
    expect(lines.length).toBeGreaterThan(0)
    const layout = layoutCaptions({ ...input, template: getTemplate('clean'), style })
    const centers = layout.pages.flatMap((p) => p.lines.map((l) => l.left + l.width / 2))
    for (const [, , , , text] of lines) {
      const x = Number(/\\pos\(([\d.]+),/.exec(text)![1])
      expect(centers.some((c) => Math.abs(c - x) < 0.01)).toBe(true)
      expect(x).toBeLessThan(540)
    }
  })

  it('applies text edits and escapes user text', () => {
    const ass = generateAss({ ...input, textEdits: { '2': '{IA}', '3': 'a\\nb' } })
    expect(ass).toContain('}\\{IA\\}')
    expect(ass).toContain('}A\\\u2060NB')
    expect(ass).not.toContain('INTELIGÊNCIA')
  })

  it('draws a box behind the active word for the boxed template', () => {
    const lines = dialogues(generateAss({ ...input, template: getTemplate('boxed') })).map(parse)
    const boxes = lines.filter(([layer]) => layer === 1)
    const texts = lines.filter(([layer]) => layer === 2)
    expect(boxes.length).toBeGreaterThan(0)
    for (const [, start, end, style, text] of boxes) {
      expect(style).toBe('Box')
      expect(text).toMatch(/\\p1\}m /)
      const x = text.match(/\\pos\(([\d.]+),/)![1]
      // The box shares its x with a word drawn over it during the same time.
      const over = texts.find(
        ([, s, e, , t]) => s <= start && e >= end && t.includes(`\\pos(${x},`),
      )
      expect(over).toBeDefined()
    }
  })

  it('adds a pop animation for the pop template', () => {
    const ass = generateAss({ ...input, template: getTemplate('pop') })
    expect(ass).toContain('\\t(0,80,\\fscx118\\fscy118)\\t(80,220,\\fscx108\\fscy108)')
  })

  it('pops long words less so they never touch their neighbours', () => {
    const words = [w('a', 0, 0.2), w('inteligência', 0.3, 1.2)]
    const ass = generateAss({ ...input, template: getTemplate('pop'), words, ranges: [[0, 2]] })
    const long = dialogues(ass).find((l) => l.includes('INTELIGÊNCIA') && l.includes('\\t('))!
    const peak = Number(long.match(/\\fscx([\d.]+)/)![1])
    expect(peak).toBeGreaterThan(100)
    expect(peak).toBeLessThan(118)
    const short = dialogues(ass).find((l) => l.endsWith('}A') && l.includes('\\t('))!
    expect(short).toContain('\\fscx118')
  })

  it('draws line backgrounds for the clean template and merges unchanged states', () => {
    const lines = dialogues(generateAss({ ...input, template: getTemplate('clean') })).map(parse)
    expect(lines.filter(([layer]) => layer === 0).length).toBeGreaterThan(0)
    // No highlight: one event per word per page.
    const texts = lines.filter(([layer]) => layer === 2)
    expect(texts).toHaveLength(19)
  })

  it('writes nothing but the header when no word survives', () => {
    const ass = generateAss({ ...input, ranges: [[0, 10]] })
    expect(dialogues(ass)).toEqual([])
  })

  for (const template of TEMPLATES) {
    it(`matches the snapshot for "${template.id}"`, async () => {
      const ass = generateAss({
        template,
        words: [
          w('Hello', 10, 10.4),
          w('{world},', 10.45, 10.9),
          w('this', 11.0, 11.2),
          w('is', 11.25, 11.4),
          w('cut', 11.5, 11.9),
          w('VeroClip.', 12.0, 12.6),
        ],
        ranges: [
          [10, 11.45],
          [11.95, 13],
        ],
        output: PORTRAIT,
        keywords: ['VeroClip'],
      })
      await expect(ass).toMatchFileSnapshot(`./__snapshots__/${template.id}.ass`)
    })
  }
})
