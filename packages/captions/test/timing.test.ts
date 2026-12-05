import { describe, expect, it } from 'vitest'
import { cleanText, keywordToken, markKeywords, timeWords } from '../src/timing'
import { RANGES, WORDS, w } from './fixtures'

describe('timeWords', () => {
  it('maps source times onto the output timeline across a cut', () => {
    const out = timeWords(WORDS, RANGES)
    const byText = Object.fromEntries(out.map((x) => [x.text, x]))
    expect(byText['Então,']!.start).toBeCloseTo(0)
    // "ganha" starts the second kept range: 4.2 s of the first range precede it.
    expect(byText.ganha!.start).toBeCloseTo(4.2)
    expect(byText.ganha!.end).toBeCloseTo(4.5)
    expect(byText['nenhuma.']!.end).toBeCloseTo(4.2 + 3.8)
  })

  it('drops words inside a cut and keeps a word that is mostly kept', () => {
    const out = timeWords(WORDS, RANGES)
    const texts = out.map((x) => x.text)
    expect(texts).not.toContain('cortado')
    // "rápido" is 104.0–104.35; 0.2 s of 0.35 s survive (57 %).
    expect(texts).toContain('rápido')
    const rapido = out.find((x) => x.text === 'rápido')!
    expect(rapido.end).toBeCloseTo(4.2)
  })

  it('drops a word when less than half of it survives', () => {
    const out = timeWords([w('half', 10, 11)], [[10.6, 20]])
    expect(out).toEqual([])
    const kept = timeWords([w('most', 10, 11)], [[10.4, 20]])
    expect(kept).toHaveLength(1)
    expect(kept[0]!.start).toBeCloseTo(0)
    expect(kept[0]!.end).toBeCloseTo(0.6)
  })

  it('joins a word split by a short cut into one span', () => {
    const out = timeWords(
      [w('split', 10, 11)],
      [
        [9, 10.3],
        [10.5, 12],
      ],
    )
    expect(out).toHaveLength(1)
    expect(out[0]!.start).toBeCloseTo(1)
    expect(out[0]!.end).toBeCloseTo(1.8)
  })

  it('drops words outside the clip and handles unsorted ranges', () => {
    const out = timeWords(WORDS, [
      [105, 109],
      [100, 101],
    ])
    expect(out[0]!.text).toBe('Então,')
    expect(out.map((x) => x.text)).not.toContain('tudo.')
    expect(out.find((x) => x.text === 'ganha')!.start).toBeCloseTo(1)
  })

  it('keeps zero-length words at their instant', () => {
    const out = timeWords([w('blip', 10.5, 10.5)], [[10, 11]])
    expect(out).toHaveLength(1)
    expect(out[0]!.start).toBeCloseTo(0.5)
    expect(out[0]!.end).toBeCloseTo(0.5)
  })

  it('keeps times non-decreasing when the transcript overlaps', () => {
    const out = timeWords([w('a', 10, 10.6), w('b', 10.4, 10.8)], [[10, 11]])
    expect(out[1]!.start).toBeGreaterThanOrEqual(out[0]!.start)
  })

  it('applies text edits by transcript index and keeps the timings', () => {
    const out = timeWords(WORDS, RANGES, { '2': 'IA', '5': '', '13': 'line\nbreak' })
    const ia = out.find((x) => x.index === 2)!
    expect(ia.text).toBe('IA')
    expect(ia.start).toBeCloseTo(0.55)
    expect(ia.end).toBeCloseTo(1.2)
    // An empty edit hides the word.
    expect(out.find((x) => x.index === 5)).toBeUndefined()
    // Line breaks in an edit collapse into a space.
    expect(out.find((x) => x.index === 13)!.text).toBe('line break')
  })

  it('flags sentence ends and soft breaks', () => {
    const out = timeWords(WORDS, RANGES)
    expect(out.find((x) => x.text === 'tudo.')!.sentenceEnd).toBe(true)
    expect(out.find((x) => x.text === 'Então,')!.softBreak).toBe(true)
    expect(out.find((x) => x.text === 'vai')!.sentenceEnd).toBe(false)
  })
})

describe('cleanText', () => {
  it('normalizes to NFC and collapses whitespace', () => {
    expect(cleanText('  é  \t x\r\ny ')).toBe('é x y')
    expect(cleanText('a\u0007b')).toBe('ab')
  })
})

describe('keywords', () => {
  it('matches phrases case-insensitively, ignoring punctuation', () => {
    const out = timeWords(WORDS, RANGES)
    markKeywords(out, ['Inteligência Artificial', 'VANTAGEM!', 'mercado de trabalho'])
    const marked = out.filter((x) => x.keyword).map((x) => x.text)
    expect(marked).toEqual(['inteligência', 'artificial', 'vantagem', 'mercado', 'de', 'trabalho,'])
  })

  it('does not mark partial phrases', () => {
    const out = timeWords(WORDS, RANGES)
    markKeywords(out, ['inteligência humana'])
    expect(out.some((x) => x.keyword)).toBe(false)
  })

  it('normalizes tokens', () => {
    expect(keywordToken('“Trabalho,”')).toBe('trabalho')
    expect(keywordToken('IA.')).toBe('ia')
  })
})
