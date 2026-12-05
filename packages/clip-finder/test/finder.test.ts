import { describe, expect, it } from 'vitest'
import { estimateLinesTokens } from '../src/chunking'
import { ClipFinderError } from '../src/errors'
import {
  defaultMaxClips,
  type FindProgress,
  findLineClips,
  maxSkippedChunks,
  squeeze,
} from '../src/finder'
import { PROMPT_VERSION } from '../src/prompt'
import { callText, json, makeLines, outputName, scriptedModel } from './helpers'

const settings = (chunkTokens = 100_000) => ({
  chunkTokens,
  errorContext: { provider: 'openai' },
  retry: { sleep: async () => {} },
})

const goodClip = (startLine: number, endLine: number, score = 80) => ({
  startLine,
  endLine,
  score,
  title: `Clip ${startLine}`,
  hook: 'Hook',
  reason: 'Reason',
  keywords: ['end1'],
})

describe('findLineClips: one window', () => {
  const lines = makeLines(60)
  const request = { lines, language: 'pt' }

  it('makes one call and returns sanitized clips with usage', async () => {
    const model = scriptedModel(() =>
      json({ clips: [goodClip(3, 9, 70), goodClip(20, 14, 90), goodClip(200, 300)] }),
    )
    const result = await findLineClips(model, request, settings())
    expect(result.calls).toBe(1)
    expect(result.chunks).toBe(1)
    expect(result.ranked).toBe(false)
    expect(result.promptVersion).toBe(PROMPT_VERSION)
    expect(result.clips.map((c) => [c.startLine, c.endLine, c.score])).toEqual([
      [14, 20, 90],
      [3, 9, 70],
    ])
    expect(result.usage).toMatchObject({ inputTokens: 100, outputTokens: 20, totalTokens: 120 })
  })

  it('sends numbered lines, the language and the limits', async () => {
    const model = scriptedModel(() => json({ clips: [] }))
    await findLineClips(
      model,
      { ...request, minDuration: 20, maxDuration: 60, maxClips: 7 },
      settings(),
    )
    const call = model.doGenerateCalls[0]!
    const text = callText(call)
    expect(text).toContain('[0000 | 0:00.0] w0x0')
    expect(text).toContain('[0059 | ')
    expect(text).toContain('Brazilian Portuguese')
    expect(text).toContain('20 to 60 seconds')
    expect(text).toContain('up to 7 clips')
    expect(outputName(call)).toBe('clips')
    expect(call.responseFormat?.type).toBe('json')
  })

  it('salvages JSON wrapped in prose or code fences without another call', async () => {
    const model = scriptedModel(
      () =>
        `Here are the clips:\n\`\`\`json\n${json({ clips: [{ ...goodClip(3, 9), score: '77' }] })}\n\`\`\``,
    )
    const result = await findLineClips(model, request, settings())
    expect(result.calls).toBe(1)
    expect(result.clips[0]).toMatchObject({ startLine: 3, endLine: 9, score: 77 })
  })

  it('repairs an unusable reply once, showing the model what went wrong', async () => {
    const model = scriptedModel((call) =>
      call === 0
        ? 'I think the best moment is around minute 3.'
        : json({ clips: [goodClip(3, 9)] }),
    )
    const result = await findLineClips(model, request, settings())
    expect(result.calls).toBe(2)
    expect(result.clips).toHaveLength(1)
    const repair = model.doGenerateCalls[1]!
    expect(repair.prompt.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user'])
    expect(callText(repair)).toContain("couldn't be used")
  })

  it('fails with invalid-output after the repair retry also fails', async () => {
    const model = scriptedModel(() => 'nope')
    const error = await findLineClips(model, request, settings()).catch((e) => e)
    expect(error).toBeInstanceOf(ClipFinderError)
    expect(error.kind).toBe('invalid-output')
    expect(model.doGenerateCalls).toHaveLength(2)
  })

  it('accepts "no good clips"', async () => {
    const model = scriptedModel(() => json({ clips: [] }))
    expect((await findLineClips(model, request, settings())).clips).toEqual([])
  })

  it('returns nothing for an empty transcript without calling the model', async () => {
    const model = scriptedModel(() => json({ clips: [] }))
    const result = await findLineClips(model, { lines: [], language: 'en' }, settings())
    expect(result.clips).toEqual([])
    expect(model.doGenerateCalls).toHaveLength(0)
  })

  it('rejects malformed requests and unknown prompt versions', async () => {
    const model = scriptedModel(() => json({ clips: [] }))
    const shuffled = [lines[1]!, lines[0]!]
    await expect(
      findLineClips(model, { lines: shuffled, language: 'en' }, settings()),
    ).rejects.toMatchObject({
      kind: 'invalid-config',
    })
    await expect(
      findLineClips(model, request, { ...settings(), promptVersion: 'v999' }),
    ).rejects.toMatchObject({ kind: 'invalid-config' })
  })

  it('passes provider errors through as typed errors', async () => {
    const model = scriptedModel(() => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    })
    await expect(findLineClips(model, request, settings())).rejects.toMatchObject({
      kind: 'cancelled',
    })
  })
})

describe('findLineClips: long videos', () => {
  // 400 lines (about 27 minutes), split into about 4 windows.
  const lines = makeLines(400)
  const chunkTokens = Math.ceil(estimateLinesTokens(lines) / 3.5)

  function windowOf(text: string): [number, number] {
    const m = /lines (\d+) to (\d+)/.exec(text)
    return [Number(m![1]), Number(m![2])]
  }

  it('runs a candidate pass per window, then one ranking pass', async () => {
    const progress: FindProgress[] = []
    const model = scriptedModel((_, options) => {
      const text = callText(options)
      if (outputName(options) === 'ranking') {
        const ids = [...text.matchAll(/<candidate id="(\d+)"/g)].map((m) => Number(m[1]))
        // Reverse the per-window order to show the ranking decides.
        return json({ ranking: ids.map((id, i) => ({ id, score: 50 + i })) })
      }
      const [a] = windowOf(text)
      return json({ clips: [goodClip(a + 2, a + 8, 90), goodClip(a + 20, a + 26, 60)] })
    })
    const result = await findLineClips(model, { lines, language: 'en' }, settings(chunkTokens), {
      onProgress: (p) => progress.push(p),
    })
    expect(result.chunks).toBeGreaterThan(1)
    expect(result.ranked).toBe(true)
    expect(result.calls).toBe(result.chunks + 1)
    expect(outputName(model.doGenerateCalls.at(-1)!)).toBe('ranking')
    // Scores come from the ranking pass.
    const scores = result.clips.map((c) => c.score)
    expect(Math.max(...scores)).toBe(50 + result.clips.length - 1)
    expect(scores).toEqual([...scores].sort((a, b) => b - a))
    expect(progress.at(0)).toEqual({ stage: 'candidates', done: 0, total: result.chunks })
    expect(progress.at(-1)).toEqual({ stage: 'ranking', done: 1, total: 1 })
  })

  it('tells each window which part it is and keeps clips inside it', async () => {
    const model = scriptedModel((_, options) => {
      if (outputName(options) === 'ranking') return json({ ranking: [] })
      // A model that ignores the window and returns a clip far away.
      return json({ clips: [goodClip(395, 399)] })
    })
    const result = await findLineClips(model, { lines, language: 'en' }, settings(chunkTokens))
    const first = callText(model.doGenerateCalls[0]!)
    expect(first).toMatch(/This is part 1 of \d+/)
    // Only the last window actually contains lines 395–399.
    expect(result.clips).toHaveLength(1)
  })

  it('keeps per-window scores when the ranking reply is unusable', async () => {
    const model = scriptedModel((_, options) => {
      if (outputName(options) === 'ranking') return 'garbage'
      const [a] = windowOf(callText(options))
      return json({ clips: [goodClip(a + 2, a + 8, 70)] })
    })
    const result = await findLineClips(model, { lines, language: 'en' }, settings(chunkTokens))
    expect(result.ranked).toBe(false)
    expect(result.clips.every((c) => c.score === 70)).toBe(true)
  })

  it('merges duplicates from overlapping windows', async () => {
    const model = scriptedModel((_, options) => {
      if (outputName(options) === 'ranking') return json({ ranking: [{ id: 0, score: 88 }] })
      // Every window proposes the same moment when it can see it.
      const [a, b] = windowOf(callText(options))
      return json({ clips: a <= 100 && b >= 110 ? [goodClip(100, 110)] : [] })
    })
    const result = await findLineClips(model, { lines, language: 'en' }, settings(chunkTokens))
    expect(result.clips.filter((c) => c.startLine === 100)).toHaveLength(1)
  })

  it('keeps the ranking prompt within small (Ollama-sized) budgets', async () => {
    const model = scriptedModel((_, options) => {
      const text = callText(options)
      if (outputName(options) === 'ranking') {
        const ids = [...text.matchAll(/<candidate id="(\d+)"/g)].map((m) => Number(m[1]))
        expect(ids.length).toBeLessThanOrEqual(Math.floor((1800 * 3.5) / 400))
        return json({ ranking: ids.map((id) => ({ id, score: 60 })) })
      }
      const [a, b] = windowOf(text)
      const clips = []
      for (let s = a + 1; s + 6 <= b; s += 8) clips.push(goodClip(s, s + 6, 70))
      return json({ clips })
    })
    const result = await findLineClips(
      model,
      { lines, language: 'en', maxClips: 20 },
      settings(1800),
    )
    expect(result.ranked).toBe(true)
  })

  it('ranks as many candidates as the ranking budget allows, not the window budget', async () => {
    const ranked: number[] = []
    const model = scriptedModel((_, options) => {
      const text = callText(options)
      if (outputName(options) === 'ranking') {
        const ids = [...text.matchAll(/<candidate id="(\d+)"/g)].map((m) => Number(m[1]))
        ranked.push(ids.length)
        return json({ ranking: ids.map((id) => ({ id, score: 60 })) })
      }
      const [a, b] = windowOf(text)
      const clips = []
      for (let s = a + 1; s + 6 <= b; s += 8) clips.push(goodClip(s, s + 6, 70))
      return json({ clips })
    })
    const request = { lines, language: 'en', maxClips: 20 }
    const small = await findLineClips(model, request, settings(1200))
    const wide = await findLineClips(model, request, { ...settings(1200), rankingTokens: 2200 })
    expect(ranked).toEqual([Math.floor((1200 * 3.5) / 400), Math.floor((2200 * 3.5) / 400)])
    expect(small.clips).toHaveLength(10)
    expect(wide.clips).toHaveLength(19)
  })

  it('leaves out a window whose reply stays unusable, within maxSkippedChunks', async () => {
    const starts: number[] = []
    const model = (bad: number) =>
      scriptedModel((_, options) => {
        const text = callText(options)
        if (outputName(options) === 'ranking') {
          const ids = [...text.matchAll(/<candidate id="(\d+)"/g)].map((m) => Number(m[1]))
          return json({ ranking: ids.map((id) => ({ id, score: 60 })) })
        }
        const [a, b] = windowOf(text)
        if (!starts.includes(a)) starts.push(a)
        // The first `bad` windows answer with prose, on the first try and on the repair.
        if (starts.indexOf(a) < bad) return 'Here are some great moments from this part!'
        return json({ clips: [goodClip(a + 1, Math.min(b, a + 7), 70)] })
      })
    const once = await findLineClips(model(1), { lines, language: 'en' }, settings(chunkTokens))
    expect(once.chunks).toBeGreaterThanOrEqual(4)
    expect(maxSkippedChunks(once.chunks)).toBe(1)
    expect(once.skippedChunks).toBe(1)
    expect(once.clips.length).toBeGreaterThan(0)
    expect(once.clips.every((c) => c.startLine > starts[0]!)).toBe(true)

    starts.length = 0
    await expect(
      findLineClips(model(2), { lines, language: 'en' }, settings(chunkTokens)),
    ).rejects.toMatchObject({ kind: 'invalid-output' })
  })

  it('stops between windows when cancelled', async () => {
    const controller = new AbortController()
    const model = scriptedModel(() => {
      controller.abort()
      return json({ clips: [] })
    })
    await expect(
      findLineClips(model, { lines, language: 'en' }, settings(chunkTokens), {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ kind: 'cancelled' })
    expect(model.doGenerateCalls).toHaveLength(1)
  })
})

describe('helpers', () => {
  it('aims for about one clip per 3 minutes', () => {
    expect(defaultMaxClips(60)).toBe(3)
    expect(defaultMaxClips(30 * 60)).toBe(10)
    expect(defaultMaxClips(3 * 3600)).toBe(20)
  })

  it('squeezes text keeping the opening and the ending', () => {
    const s = squeeze(`START ${'x'.repeat(500)} END`, 100)
    expect(s.length).toBeLessThanOrEqual(101)
    expect(s.startsWith('START')).toBe(true)
    expect(s.endsWith('END')).toBe(true)
    expect(squeeze('short', 100)).toBe('short')
  })
})

describe('providers without structured output (Ollama 0.40: 501)', () => {
  it('falls back to plain-text JSON for the rest of the run', async () => {
    const { APICallError } = await import('ai')
    const lines = makeLines(60)
    const model = scriptedModel((_n, options) => {
      if (options.responseFormat?.type === 'json') {
        throw new APICallError({
          message: 'structured output is unavailable',
          url: 'http://localhost:11434/v1/chat/completions',
          requestBodyValues: {},
          statusCode: 501,
          responseBody: '{"error":{"message":"structured output is unavailable"}}',
          isRetryable: false,
        })
      }
      return `Here you go:\n${json({ clips: [goodClip(3, 9, 70)] })}`
    })
    const result = await findLineClips(model, { lines, language: 'en' }, settings())
    expect(result.clips.map((c) => [c.startLine, c.endLine])).toEqual([[3, 9]])
    const plain = model.doGenerateCalls.filter((c) => c.responseFormat?.type !== 'json')
    expect(plain.length).toBeGreaterThan(0)
    expect(callText(plain[0]!)).toContain('Reply with ONLY one JSON object')
  })
})
