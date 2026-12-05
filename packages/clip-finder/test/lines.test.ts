import { describe, expect, it } from 'vitest'
import {
  buildLines,
  estimateTokens,
  formatLine,
  formatLines,
  lineNumberWidth,
  linesText,
} from '../src/lines'
import { makeWords } from './helpers'

describe('buildLines', () => {
  const words = makeWords([
    { text: 'Olá pessoal, tudo bem?' },
    { text: 'Hoje vamos falar de dinheiro.', pause: 1.5 },
    { text: 'e isso muda tudo', pause: 0.2 },
  ])
  const lines = buildLines(words)

  it('makes one numbered line per sentence', () => {
    expect(lines.map((l) => l.index)).toEqual([0, 1, 2])
    expect(lines.map((l) => l.text)).toEqual([
      'Olá pessoal, tudo bem?',
      'Hoje vamos falar de dinheiro.',
      'e isso muda tudo',
    ])
  })

  it('records pauses on both sides and sentence ends', () => {
    expect(lines[0]!.pauseBefore).toBe(0)
    expect(lines[1]!.pauseBefore).toBeCloseTo(1.5)
    expect(lines[0]!.pauseAfter).toBeCloseTo(1.5)
    expect(lines[2]!.pauseAfter).toBe(0)
    expect(lines.map((l) => l.endsSentence)).toEqual([true, true, false])
  })

  it('has no speaker field without labels (D-014)', () => {
    expect(lines.every((l) => l.speaker === undefined)).toBe(true)
  })

  it('takes the majority speaker when words carry labels', () => {
    const labelled = buildLines(
      makeWords([
        { text: 'First speaker talks here.', speaker: 'S1' },
        { text: 'Second one answers.', speaker: 'S2' },
      ]),
    )
    expect(labelled.map((l) => l.speaker)).toEqual(['S1', 'S2'])
  })
})

describe('formatLine', () => {
  const line = {
    index: 42,
    start: 751.4,
    end: 755,
    text: 'sentence text',
    pauseBefore: 0.4,
    pauseAfter: 0.2,
    endsSentence: false,
  }

  it('uses the [0042 | 12:31.4] format', () => {
    expect(formatLine(line)).toBe('[0042 | 12:31.4] sentence text')
  })

  it('adds a speaker label when present', () => {
    expect(formatLine({ ...line, speaker: 'S2' })).toBe('[0042 | 12:31.4 | S2] sentence text')
  })

  it('shows hours for long videos and widens numbers past 9999 lines', () => {
    expect(formatLine({ ...line, index: 12345, start: 3725.25 }, lineNumberWidth(20000))).toBe(
      '[12345 | 1:02:05.3] sentence text',
    )
    expect(lineNumberWidth(10)).toBe(4)
    expect(lineNumberWidth(10001)).toBe(5)
  })

  it('formats a list with one line each', () => {
    const words = makeWords([{ text: 'One.' }, { text: 'Two.' }])
    expect(formatLines(buildLines(words))).toBe('[0000 | 0:00.0] One.\n[0001 | 0:00.4] Two.')
  })
})

describe('helpers', () => {
  it('joins line text for a range', () => {
    const lines = buildLines(makeWords([{ text: 'A b.' }, { text: 'C d.' }, { text: 'E f.' }]))
    expect(linesText(lines, 1, 2)).toBe('C d. E f.')
  })

  it('estimates tokens conservatively', () => {
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('a'.repeat(35))).toBe(10)
  })
})
