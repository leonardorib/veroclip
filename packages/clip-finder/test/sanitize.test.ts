import { describe, expect, it } from 'vitest'
import {
  cleanKeywords,
  coerceCandidates,
  coerceRanking,
  extractJson,
  sanitizeClips,
  withoutLeadingZeros,
} from '../src/sanitize'
import type { ModelClip } from '../src/schema'

const clip = (over: Partial<ModelClip> = {}): ModelClip => ({
  startLine: 1,
  endLine: 5,
  score: 80,
  title: 'Title',
  hook: 'Hook',
  reason: 'Reason',
  keywords: ['a'],
  ...over,
})

describe('extractJson', () => {
  it('reads plain, fenced and prose-wrapped JSON', () => {
    expect(extractJson('{"clips":[]}')).toEqual({ clips: [] })
    expect(extractJson('Here you go:\n```json\n{"clips":[1]}\n```\nEnjoy')).toEqual({ clips: [1] })
    expect(extractJson('Sure! {"clips": [2]} hope it helps')).toEqual({ clips: [2] })
    expect(extractJson('[{"id":1}]')).toEqual([{ id: 1 }])
  })

  it('returns undefined for garbage', () => {
    expect(extractJson('no json here')).toBeUndefined()
    expect(extractJson('{broken')).toBeUndefined()
    expect(extractJson(undefined)).toBeUndefined()
  })

  it('reads zero-padded line numbers copied from the transcript (qwen3.5:4b does this)', () => {
    const reply =
      '```json\n{\n  "clips": [\n    {\n      "startLine": 0024,\n      "endLine": 0030,\n      "score": 85,\n      "title": "Episódio 0128: \\"007\\" e 0,5"\n    }\n  ]\n}\n```'
    expect(extractJson(reply)).toEqual({
      clips: [{ startLine: 24, endLine: 30, score: 85, title: 'Episódio 0128: "007" e 0,5' }],
    })
  })
})

describe('withoutLeadingZeros', () => {
  it('fixes numbers outside strings and leaves valid numbers and strings alone', () => {
    expect(withoutLeadingZeros('[0024, -007, 00.5, 0, 0.25, 100, 1.05, 1e05]')).toBe(
      '[24, -7, 0.5, 0, 0.25, 100, 1.05, 1e05]',
    )
    expect(withoutLeadingZeros('{"a": "0024 \\" 007", "b": 007}')).toBe(
      '{"a": "0024 \\" 007", "b": 7}',
    )
  })
})

describe('coerceCandidates', () => {
  it('accepts snake_case keys, string numbers and bare arrays', () => {
    const got = coerceCandidates([
      { start_line: '3', end_line: 9, score: '75', title: 'T', keywords: 'um, dois' },
    ])
    expect(got).toEqual([
      {
        startLine: 3,
        endLine: 9,
        score: 75,
        title: 'T',
        hook: '',
        reason: '',
        keywords: ['um', ' dois'],
      },
    ])
  })

  it('treats an empty list as a valid answer and junk as unusable', () => {
    expect(coerceCandidates({ clips: [] })).toEqual([])
    expect(coerceCandidates({ clips: [{ foo: 1 }] })).toBeNull()
    expect(coerceCandidates('nope')).toBeNull()
    expect(coerceCandidates({ other: [] })).toBeNull()
  })

  it('reads rankings leniently', () => {
    expect(
      coerceRanking({
        ranking: [
          { id: '2', score: 90 },
          { candidate_id: 0, score: 70 },
        ],
      }),
    ).toEqual([
      { id: 2, score: 90 },
      { id: 0, score: 70 },
    ])
    expect(coerceRanking({ ranking: [{ x: 1 }] })).toBeNull()
  })
})

describe('sanitizeClips', () => {
  const window = { first: 0, last: 99 }

  it('swaps reversed ranges and clamps partial ones to the window', () => {
    const got = sanitizeClips(
      [clip({ startLine: 20, endLine: 10 }), clip({ startLine: 90, endLine: 120 })],
      window,
    )
    expect(got.map((c) => [c.startLine, c.endLine])).toEqual([
      [10, 20],
      [90, 99],
    ])
  })

  it('drops clips outside the window and non-finite lines', () => {
    const got = sanitizeClips(
      [
        clip({ startLine: 150, endLine: 160 }),
        clip({ startLine: Number.NaN }),
        clip({ startLine: -5, endLine: -1 }),
      ],
      window,
    )
    expect(got).toEqual([])
  })

  it('keeps the best of exact duplicates and sorts by score', () => {
    const got = sanitizeClips(
      [clip({ score: 60 }), clip({ score: 90 }), clip({ startLine: 30, endLine: 40, score: 70 })],
      window,
    )
    expect(got.map((c) => c.score)).toEqual([90, 70])
  })

  it('clamps scores, defaults missing ones and scales fractions', () => {
    expect(sanitizeClips([clip({ score: 250 })], window)[0]!.score).toBe(100)
    expect(sanitizeClips([clip({ score: -3 })], window)[0]!.score).toBe(0)
    expect(sanitizeClips([clip({ score: Number.NaN })], window)[0]!.score).toBe(50)
    const fractions = sanitizeClips(
      [clip({ score: 0.9 }), clip({ startLine: 30, endLine: 40, score: 0.4 })],
      window,
    )
    expect(fractions.map((c) => c.score)).toEqual([90, 40])
    const kept = sanitizeClips([clip({ score: 1 })], window, { scaleFractions: false })
    expect(kept[0]!.score).toBe(1)
  })

  it('cleans text fields', () => {
    const [c] = sanitizeClips(
      [
        clip({
          title: '  "A   title"  ',
          hook: '“Hook”',
          keywords: ['#Dinheiro', 'dinheiro', ' ', 'x', 'y', 'z'],
        }),
      ],
      window,
    )
    expect(c!.title).toBe('A title')
    expect(c!.hook).toBe('Hook')
    expect(c!.keywords).toEqual(['Dinheiro', 'x', 'y'])
  })

  it('caps keywords at three', () => {
    expect(cleanKeywords(['a', 'b', 'c', 'd'])).toEqual(['a', 'b', 'c'])
  })
})
