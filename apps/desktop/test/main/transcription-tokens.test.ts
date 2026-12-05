import { describe, expect, it } from 'vitest'
import { groupTokensIntoWords } from '../../src/main/transcription/tokens'
import fixture from '../fixtures/transcription/parakeet-tokens.json' with { type: 'json' }

const seg = (name: string) => {
  const s = fixture.segments.find((x) => x.name === name)
  if (!s) throw new Error(name)
  return s
}

describe('groupTokensIntoWords on recorded Parakeet output', () => {
  for (const s of fixture.segments) {
    it(`rebuilds the recognizer's text (${s.name})`, () => {
      const words = groupTokensIntoWords(s, { offset: s.offset, segmentEnd: s.segmentEnd })
      expect(words.map((w) => w.text).join(' ')).toBe(s.text.trim())
    })

    it(`keeps times ordered, non-overlapping and inside the segment (${s.name})`, () => {
      const words = groupTokensIntoWords(s, { offset: s.offset, segmentEnd: s.segmentEnd })
      let prevEnd = s.offset
      for (const w of words) {
        expect(w.start).toBeGreaterThanOrEqual(prevEnd - 1e-9)
        expect(w.end).toBeGreaterThan(w.start)
        expect(w.end).toBeLessThanOrEqual(s.offset + s.segmentEnd + 1e-9)
        prevEnd = w.end
      }
    })
  }

  it('attaches punctuation to the previous word without stretching its end', () => {
    const s = seg('pt-synthetic-1')
    const words = groupTokensIntoWords(s)
    // " esc" (3.44 + 0.16) "ol" (3.60 + 0.24) "has" (3.84 + 0.32) "." (4.16 + 0.16)
    const w = words.find((x) => x.text === 'escolhas.')!
    expect(w.start).toBeCloseTo(3.44, 3)
    expect(w.end).toBeCloseTo(4.16, 3)
  })

  it('joins the pieces of a split word, hyphen included (" B" "em" "-" "v" "ind" "os")', () => {
    const words = groupTokensIntoWords(seg('pt-synthetic-1'))
    // " B" (0.00 + 0.08) … "os" (0.56 + 0.16), then " ao" starts a new word
    expect(words[0]).toMatchObject({ text: 'Bem-vindos', start: 0, end: 0.72 })
    expect(words[1]!.text).toBe('ao')
  })

  it('adds the segment offset (source seconds, D-023)', () => {
    const s = seg('en-synthetic')
    const local = groupTokensIntoWords(s)
    const shifted = groupTokensIntoWords(s, { offset: 100 })
    expect(shifted[0]!.start).toBeCloseTo(local[0]!.start + 100, 6)
    expect(shifted.at(-1)!.end).toBeCloseTo(local.at(-1)!.end + 100, 6)
    expect(local.map((w) => w.text).slice(0, 4)).toEqual(['Welcome', 'to', 'the', 'show.'])
  })

  it('reports a confidence from the token log-probabilities', () => {
    const words = groupTokensIntoWords(seg('en-synthetic'))
    for (const w of words) {
      expect(w.confidence).toBeGreaterThan(0)
      expect(w.confidence).toBeLessThanOrEqual(1)
    }
  })
})

describe('groupTokensIntoWords edge cases', () => {
  it('handles the raw ▁ marker as well as a leading space', () => {
    const words = groupTokensIntoWords({
      tokens: ['▁Ol', 'á', ',', '▁mundo', '.'],
      timestamps: [0, 0.1, 0.2, 0.3, 0.6],
      durations: [0.1, 0.1, 0.08, 0.24, 0.08],
    })
    expect(words.map((w) => w.text)).toEqual(['Olá,', 'mundo.'])
  })

  it('joins a bare word marker with the following pieces (" " "ób" "v" "io")', () => {
    // Parakeet sometimes emits the marker alone before an accented piece.
    const words = groupTokensIntoWords({
      tokens: [' é', ' ', 'ób', 'v', 'io', '.'],
      timestamps: [0, 0.24, 0.24, 0.32, 0.4, 0.56],
      durations: [0.16, 0, 0.08, 0.08, 0.16, 0.08],
    })
    expect(words.map((w) => w.text)).toEqual(['é', 'óbvio.'])
    expect(words[1]).toMatchObject({ start: 0.24, end: 0.56 })
  })

  it('falls back to the next token start when durations are missing', () => {
    const words = groupTokensIntoWords(
      { tokens: [' a', ' casa', '.'], timestamps: [1, 1.2, 1.5] },
      { segmentEnd: 2 },
    )
    expect(words[0]).toMatchObject({ text: 'a', start: 1, end: 1.2 })
    // "casa" ends at "."'s start
    expect(words[1]).toMatchObject({ text: 'casa.', start: 1.2, end: 1.5 })
  })

  it('caps the last word at the segment end when nothing follows', () => {
    const words = groupTokensIntoWords(
      { tokens: [' fim'], timestamps: [0.9], durations: [0] },
      { segmentEnd: 1.0 },
    )
    expect(words[0]).toMatchObject({ start: 0.9, end: 1 })
  })

  it('prefixes opening punctuation to the next word', () => {
    const words = groupTokensIntoWords({
      tokens: [' ¿', 'Qué', ' tal', '?'],
      timestamps: [0, 0.08, 0.3, 0.5],
      durations: [0.08, 0.16, 0.16, 0.08],
    })
    expect(words.map((w) => w.text)).toEqual(['¿Qué', 'tal?'])
    expect(words[0]!.start).toBeCloseTo(0.08, 6)
  })

  it('never returns overlapping words even with long durations', () => {
    const words = groupTokensIntoWords({
      tokens: [' um', ' dois'],
      timestamps: [0, 0.1],
      durations: [0.5, 0.2],
    })
    expect(words[0]!.end).toBeLessThanOrEqual(words[1]!.start)
  })

  it('gives zero-length words a minimum duration', () => {
    const words = groupTokensIntoWords(
      { tokens: [' é', ' isso'], timestamps: [1, 1.5], durations: [0, 0.2] },
      { segmentEnd: 2 },
    )
    expect(words[0]!.end).toBeGreaterThan(words[0]!.start)
  })

  it('drops punctuation that starts a segment with no word before it', () => {
    const words = groupTokensIntoWords({
      tokens: ['.', ' Sim'],
      timestamps: [0, 0.2],
      durations: [0.08, 0.16],
    })
    expect(words.map((w) => w.text)).toEqual(['Sim'])
  })

  it('returns nothing for an empty result', () => {
    expect(groupTokensIntoWords({ tokens: [], timestamps: [], durations: [] })).toEqual([])
  })
})
