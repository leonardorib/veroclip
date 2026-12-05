import { describe, expect, it } from 'vitest'
import type { Word } from '../src/models'
import { splitSentences } from '../src/sentences'

function words(spec: string, startAt = 0, step = 0.3): Word[] {
  let t = startAt
  return spec
    .split(' ')
    .map((text) => {
      if (text === '|') {
        t += 2
        return null
      }
      const w = { text, start: t, end: t + step * 0.8 }
      t += step
      return w
    })
    .filter((w): w is Word => w !== null)
}

describe('splitSentences', () => {
  it('splits at terminal punctuation', () => {
    const s = splitSentences(words('Olá pessoal. Tudo bem? Vamos lá!'))
    expect(s.map((x) => x.text)).toEqual(['Olá pessoal.', 'Tudo bem?', 'Vamos lá!'])
    expect(s[1]!.firstWord).toBe(2)
    expect(s[1]!.lastWord).toBe(3)
  })
  it('splits at long pauses and records them', () => {
    const s = splitSentences(words('so we started | and then it grew'))
    expect(s.map((x) => x.text)).toEqual(['so we started', 'and then it grew'])
    expect(s[1]!.pauseBefore).toBeGreaterThan(1.5)
  })
  it('splits very long sentences near a comma', () => {
    const long = `${Array.from({ length: 30 }, (_, i) => `a${i}`).join(' ')}, ${Array.from({ length: 30 }, (_, i) => `b${i}`).join(' ')}.`
    const s = splitSentences(words(long), { maxWords: 40 })
    expect(s.length).toBe(2)
    expect(s[0]!.text.endsWith('a29,')).toBe(true)
    for (const x of s) expect(x.lastWord - x.firstWord + 1).toBeLessThanOrEqual(40)
  })
  it('handles empty input', () => {
    expect(splitSentences([])).toEqual([])
  })
})
