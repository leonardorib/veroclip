import type { Word } from '@veroclip/core'
import { MockLanguageModelV4 } from 'ai/test'
import { buildLines, type TranscriptLine } from '../src/lines'

export interface SentenceSpec {
  text: string
  /** Silence before this sentence, in seconds (default 0.1). */
  pause?: number
  speaker?: string
}

/** Timed words from sentences: each word lasts 0.3 s with 0.05 s between words. */
export function makeWords(sentences: readonly SentenceSpec[], startAt = 0): Word[] {
  const words: Word[] = []
  let t = startAt
  for (const [i, s] of sentences.entries()) {
    if (i > 0) t += s.pause ?? 0.1
    const parts = s.text.split(/\s+/).filter(Boolean)
    for (const [j, text] of parts.entries()) {
      if (j > 0) t += 0.05
      const w: Word = { text, start: t, end: t + 0.3 }
      if (s.speaker) w.speaker = s.speaker
      words.push(w)
      t += 0.3
    }
  }
  return words
}

/** `n` sentences of `wordsEach` words (about 0.35 s per word), each ending with a period. */
export function makeSentences(n: number, wordsEach = 10, pause = 0.5): SentenceSpec[] {
  return Array.from({ length: n }, (_, i) => ({
    text: `${Array.from({ length: wordsEach - 1 }, (_, j) => `w${i}x${j}`).join(' ')} end${i}.`,
    pause,
  }))
}

export function makeLines(n: number, wordsEach = 10, pause = 0.5): TranscriptLine[] {
  return buildLines(makeWords(makeSentences(n, wordsEach, pause)))
}

const USAGE = {
  inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
}

export function textResult(text: string) {
  return {
    content: [{ type: 'text' as const, text }],
    finishReason: { unified: 'stop' as const, raw: undefined },
    usage: USAGE,
    warnings: [],
  }
}

type CallOptions = Parameters<MockLanguageModelV4['doGenerate']>[0]

/** Concatenated text of every message in a call (system + user + assistant). */
export function callText(options: CallOptions): string {
  return options.prompt
    .map((m) =>
      typeof m.content === 'string'
        ? m.content
        : m.content.map((p) => ('text' in p && typeof p.text === 'string' ? p.text : '')).join(''),
    )
    .join('\n')
}

/** The structured-output name requested in a call (`clips`, `ranking`, …). */
export function outputName(options: CallOptions): string | undefined {
  return options.responseFormat?.type === 'json' ? options.responseFormat.name : undefined
}

/**
 * A mock model whose replies come from `reply(callIndex, options)`. Return a string for
 * a text reply, or throw to simulate a provider error.
 */
export function scriptedModel(reply: (call: number, options: CallOptions) => string) {
  let call = 0
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => textResult(reply(call++, options)),
  })
  return model
}

export function json(value: unknown): string {
  return JSON.stringify(value)
}
