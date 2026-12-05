import { ClipsFileSchema, type Transcript } from '@veroclip/core'
import { describe, expect, it } from 'vitest'
import { createDirectRunner } from '../src/runner'
import { json, makeSentences, makeWords, scriptedModel } from './helpers'

const transcript: Transcript = {
  version: 1,
  language: 'pt',
  engine: { name: 'test', model: 'none' },
  sourceHash: 'abc123',
  duration: 260,
  speech: [],
  words: makeWords(makeSentences(60)),
}

describe('findClips', () => {
  it('produces a valid clips file from a transcript', async () => {
    const { findClips } = await import('../src/pipeline')
    const model = scriptedModel(() =>
      json({
        clips: [
          {
            startLine: 2,
            endLine: 8,
            score: 85,
            title: 'Um',
            hook: 'H',
            reason: 'R',
            keywords: ['end3'],
          },
          {
            startLine: 3,
            endLine: 9,
            score: 60,
            title: 'Dois',
            hook: 'H',
            reason: 'R',
            keywords: [],
          },
          {
            startLine: 30,
            endLine: 36,
            score: 75,
            title: 'Três',
            hook: 'H',
            reason: 'R',
            keywords: [],
          },
        ],
      }),
    )
    const runner = createDirectRunner(
      { provider: 'google', model: 'gemini-x' },
      { languageModel: model },
    )
    const result = await findClips(transcript, runner)
    expect(ClipsFileSchema.safeParse(result.file).success).toBe(true)
    expect(result.file.sourceHash).toBe('abc123')
    expect(result.file.finder).toEqual({
      provider: 'google',
      model: 'gemini-x',
      promptVersion: 'v1',
    })
    // The overlapping weaker clip is dropped; the rest are sorted by score.
    expect(result.file.clips.map((c) => c.title)).toEqual(['Um', 'Três'])
    expect(result.file.clips[0]!.keywords).toEqual(['end3'])
    // The runner already merged the overlapping pair.
    expect(result.candidates).toHaveLength(2)
    expect(result.lines).toHaveLength(60)
  })
})
