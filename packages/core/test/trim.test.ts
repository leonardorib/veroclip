import { describe, expect, it } from 'vitest'
import type { Sentence } from '../src/sentences'
import { sentenceSpan, sentenceState, toggleSentence, trimWindow } from '../src/trim'

// Sentences at 0–4, 5–9, 10–14, 15–19, 20–24 (1 s pause after each).
const S: Sentence[] = Array.from({ length: 5 }, (_, i) => ({
  index: i,
  firstWord: i * 3,
  lastWord: i * 3 + 2,
  start: i * 5,
  end: i * 5 + 4,
  text: `s${i}`,
  pauseBefore: i ? 1 : 0,
}))

describe('trim', () => {
  const clip = [[5, 19]] as [number, number][]

  it('reports kept, removed and outside sentences', () => {
    expect(S.map((s) => sentenceState(clip, s))).toEqual([
      'outside',
      'kept',
      'kept',
      'kept',
      'outside',
    ])
    expect(sentenceSpan(S, 1)).toEqual([5, 10])
    expect(sentenceSpan(S, 4)).toEqual([20, 24])
  })

  it('removes a middle sentence with its pause, creating a cut, and restores it', () => {
    const cut = toggleSentence(clip, S, 2)
    expect(cut).toEqual([
      [5, 10],
      [15, 19],
    ])
    expect(sentenceState(cut, S[2]!)).toBe('removed')
    expect(toggleSentence(cut, S, 2)).toEqual([[5, 19]])
  })

  it('extends the clip to a sentence before or after it', () => {
    expect(toggleSentence(clip, S, 0)).toEqual([[0, 19]])
    expect(toggleSentence(clip, S, 4)).toEqual([[5, 24]])
  })

  it('never removes the last kept sentence', () => {
    expect(toggleSentence([[5, 9]], S, 1)).toEqual([[5, 9]])
  })

  it('shows the clip with context around it', () => {
    expect(trimWindow(clip, S, 1)).toEqual({ from: 0, to: 4 })
    expect(trimWindow([[10, 14]], S, 0)).toEqual({ from: 2, to: 2 })
  })
})
