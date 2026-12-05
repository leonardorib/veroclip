import { ClipSchema } from '@veroclip/core'
import { describe, expect, it } from 'vitest'
import { buildLines, type TranscriptLine } from '../src/lines'
import {
  clipId,
  endQuality,
  fitLength,
  normalizeForMatch,
  postProcess,
  snapEnd,
  snapStart,
  startQuality,
} from '../src/postprocess'
import type { LineClip } from '../src/schema'
import { makeLines, makeWords } from './helpers'

const lineClip = (startLine: number, endLine: number, over: Partial<LineClip> = {}): LineClip => ({
  startLine,
  endLine,
  score: 80,
  title: 'A title',
  hook: 'A hook',
  reason: 'A reason',
  keywords: [],
  ...over,
})

/**
 * Lines where a sentence is split mid-flow: line 1 continues line 0 (no period, tiny
 * pause), line 3 continues line 2.
 */
function midFlowLines(): TranscriptLine[] {
  return buildLines(
    makeWords([
      { text: 'Quando eu comecei a empresa eu não tinha dinheiro nenhum,', pause: 0.8 },
      { text: 'mas tinha uma ideia muito boa.', pause: 1.3 },
      { text: 'E aí a gente foi crescendo devagar', pause: 0.8 },
      { text: 'até virar o que é hoje.', pause: 1.3 },
      { text: 'Essa é a história toda.', pause: 0.9 },
    ]),
  ).map((l, i) => {
    // The splitter breaks lines 0/1 and 2/3 at long pauses; make them read mid-flow.
    if (i === 1 || i === 3) return { ...l, pauseBefore: 0.05 }
    if (i === 0 || i === 2) return { ...l, pauseAfter: 0.05 }
    return l
  })
}

describe('boundary quality', () => {
  it('rates sentence starts after pauses above mid-flow starts', () => {
    const lines = midFlowLines()
    expect(startQuality(lines, 0)).toBeGreaterThan(2)
    expect(startQuality(lines, 2)).toBeGreaterThan(startQuality(lines, 1))
    expect(endQuality(lines, 1)).toBeGreaterThan(endQuality(lines, 0))
  })
})

describe('snapping', () => {
  const lines = midFlowLines()

  it('moves a mid-sentence start back to the sentence beginning', () => {
    expect(snapStart(lines, 1, 4)).toBe(0)
    expect(snapStart(lines, 3, 4)).toBe(2)
  })

  it('keeps a start that is already clean', () => {
    expect(snapStart(lines, 2, 4)).toBe(2)
  })

  it('moves a mid-thought end forward to the sentence end', () => {
    expect(snapEnd(lines, 0, 0)).toBe(1)
    expect(snapEnd(lines, 0, 2)).toBe(3)
    expect(snapEnd(lines, 0, 1)).toBe(1)
  })
})

describe('fitLength', () => {
  // 40 sentences of 10 words, about 3.55 s each plus 0.5 s pauses (about 4 s per line).
  const lines = makeLines(40)

  it('keeps ranges already inside the limits', () => {
    expect(fitLength(lines, 0, 5, 15, 90)).toEqual([0, 5])
  })

  it('trims the end of a clip that is too long', () => {
    const [s, e] = fitLength(lines, 0, 39, 15, 30)!
    expect(s).toBe(0)
    const d = lines[e]!.end - lines[s]!.start
    expect(d).toBeLessThanOrEqual(30)
    expect(d).toBeGreaterThanOrEqual(15)
  })

  it('extends a clip that is too short, forward first', () => {
    const [s, e] = fitLength(lines, 10, 10, 15, 90)!
    expect(s).toBe(10)
    expect(lines[e]!.end - lines[s]!.start).toBeGreaterThanOrEqual(15)
  })

  it('extends backward at the end of the transcript', () => {
    const [s, e] = fitLength(lines, 39, 39, 15, 90)!
    expect(e).toBe(39)
    expect(s).toBeLessThan(39)
  })

  it('gives up when nothing fits', () => {
    const short = makeLines(2)
    expect(fitLength(short, 0, 1, 15, 90)).toBeNull()
    const oneLong = buildLines(makeWords([{ text: Array(40).fill('word').join(' ') }]))
    expect(fitLength(oneLong, 0, 0, 1, 5)).toBeNull()
  })
})

describe('postProcess', () => {
  const lines = makeLines(60)

  it('turns line clips into valid core clips with times from the lines', () => {
    const clips = postProcess([lineClip(2, 8)], lines)
    expect(clips).toHaveLength(1)
    const c = clips[0]!
    expect(ClipSchema.safeParse(c).success).toBe(true)
    const [start, end] = c.ranges[0]!
    // Padded a little into the surrounding silences, never into the neighbours.
    expect(start).toBeLessThan(lines[2]!.start)
    expect(start).toBeGreaterThan(lines[1]!.end)
    expect(end).toBeGreaterThan(lines[8]!.end)
    expect(end).toBeLessThan(lines[9]!.start)
    expect(c.origin).toBe('ai')
    expect(c.id).toBe(clipId(start, end))
  })

  it('gives stable ids for the same input', () => {
    const a = postProcess([lineClip(2, 8)], lines)
    const b = postProcess([lineClip(2, 8)], lines)
    expect(a[0]!.id).toBe(b[0]!.id)
  })

  it('drops clips that overlap a better one by more than half, and sorts by score', () => {
    const clips = postProcess(
      [
        lineClip(10, 20, { score: 70 }),
        lineClip(11, 21, { score: 90 }),
        lineClip(30, 36, { score: 80 }),
      ],
      lines,
    )
    expect(clips.map((c) => c.score)).toEqual([90, 80])
  })

  it('keeps clips that overlap by less than half', () => {
    const clips = postProcess(
      [lineClip(10, 20, { score: 90 }), lineClip(19, 29, { score: 80 })],
      lines,
    )
    expect(clips).toHaveLength(2)
  })

  it('caps the count', () => {
    const many = Array.from({ length: 10 }, (_, i) => lineClip(i * 6, i * 6 + 4, { score: 50 + i }))
    const clips = postProcess(many, lines, { maxClips: 3 })
    expect(clips.map((c) => c.score)).toEqual([59, 58, 57])
  })

  it('survives garbage from the model', () => {
    const garbage: LineClip[] = [
      lineClip(500, 900),
      lineClip(Number.NaN, 4),
      lineClip(30, 22, { title: '' }),
      lineClip(-10, 3, { title: '', hook: '' }),
      lineClip(40, 40, { score: 1000 }),
      lineClip(40, 40, { score: 1000 }),
    ]
    const clips = postProcess(garbage, lines)
    for (const c of clips) {
      expect(ClipSchema.safeParse(c).success).toBe(true)
      const [s, e] = c.ranges[0]!
      expect(e - s).toBeGreaterThanOrEqual(15)
      expect(e - s).toBeLessThanOrEqual(91)
      expect(c.title.length).toBeGreaterThan(0)
      expect(c.score).toBeLessThanOrEqual(100)
    }
    // The reversed clip got the hook as its title; the untitled one got its first words.
    expect(clips.some((c) => c.title === 'A hook')).toBe(true)
    expect(clips.some((c) => c.title.startsWith('w0x0'))).toBe(true)
  })

  it('returns nothing for an empty transcript', () => {
    expect(postProcess([lineClip(0, 3)], [])).toEqual([])
  })

  it('keeps only keywords that are spoken in the clip (accents and case ignored)', () => {
    const pt = buildLines(
      makeWords(
        Array.from({ length: 8 }, (_, i) => ({
          text: `Na sessão ${i} falamos de Educação Financeira e de ações da bolsa hoje.`,
          pause: 0.5,
        })),
      ),
    )
    const [c] = postProcess(
      [lineClip(0, 5, { keywords: ['educacao financeira', 'AÇÕES', 'bitcoin'] })],
      pt,
    )
    expect(c!.keywords).toEqual(['educacao financeira', 'AÇÕES'])
  })

  it('respects custom length limits and the media duration', () => {
    const clips = postProcess([lineClip(0, 59)], lines, {
      minDuration: 20,
      maxDuration: 40,
      mediaDuration: lines[59]!.end,
    })
    const [s, e] = clips[0]!.ranges[0]!
    expect(e - s).toBeLessThanOrEqual(40.5)
    expect(e - s).toBeGreaterThanOrEqual(20)
  })

  it('never pads past the end of the media', () => {
    const last = lines.length - 1
    const clips = postProcess([lineClip(last - 6, last)], lines, {
      mediaDuration: lines[last]!.end,
    })
    expect(clips[0]!.ranges[0]![1]).toBe(Math.round(lines[last]!.end * 1000) / 1000)
  })
})

describe('normalizeForMatch', () => {
  it('drops accents, case and punctuation', () => {
    expect(normalizeForMatch('Ações, É ÓTIMO!')).toBe('acoes e otimo')
  })
})
