/**
 * Sentences from timed words. Clip finding numbers these lines (PLAN.md §4) and the
 * Trim panel shows them (design.md), so both use the same splitting.
 */
import type { Word } from './models'

export interface Sentence {
  index: number
  /** Index of the first and last word (inclusive) in the transcript. */
  firstWord: number
  lastWord: number
  start: number
  end: number
  text: string
  /** Silence before this sentence, in seconds (0 for the first). */
  pauseBefore: number
}

export interface SplitOptions {
  /** A silence at least this long ends a sentence even without punctuation. */
  pauseBreak?: number
  /** Sentences longer than this many words are split at the best break inside them. */
  maxWords?: number
}

const TERMINAL = /[.!?…。！？]["'”’»)]*$/
const SOFT = /[,;:–—]["'”’»)]*$/

function wordAt(words: readonly Word[], i: number): Word {
  return words[i]!
}

/** Joins words into display text. */
export function joinWords(words: readonly Word[]): string {
  return words
    .map((w) => w.text.trim())
    .filter(Boolean)
    .join(' ')
}

export function splitSentences(words: readonly Word[], options: SplitOptions = {}): Sentence[] {
  const pauseBreak = options.pauseBreak ?? 1.2
  const maxWords = options.maxWords ?? 40
  const groups: [number, number][] = []
  let start = 0
  for (let i = 0; i < words.length; i++) {
    const w = wordAt(words, i)
    const next = words[i + 1]
    const gap = next ? next.start - w.end : 0
    if (!next || TERMINAL.test(w.text.trim()) || gap >= pauseBreak) {
      groups.push([start, i])
      start = i + 1
    }
  }
  // Split overly long groups at the best soft break (comma or the longest pause).
  const final: [number, number][] = []
  const queue = [...groups]
  while (queue.length) {
    const [a, b] = queue.shift()!
    if (b - a + 1 <= maxWords) {
      final.push([a, b])
      continue
    }
    let best = -1
    let bestScore = -1
    const lo = a + Math.floor(maxWords / 4)
    const hi = b - Math.floor(maxWords / 4)
    for (let i = lo; i <= hi; i++) {
      const w = wordAt(words, i)
      const next = wordAt(words, i + 1)
      const gap = next.start - w.end
      const centrality = 1 - Math.abs((i - a) / (b - a) - 0.5)
      const score = gap + (SOFT.test(w.text.trim()) ? 0.5 : 0) + centrality * 0.05
      if (score > bestScore) {
        bestScore = score
        best = i
      }
    }
    if (best < a) best = a + maxWords - 1
    queue.unshift([best + 1, b])
    queue.unshift([a, best])
  }
  final.sort((x, y) => x[0] - y[0])
  return final.map(([a, b], index) => {
    const first = wordAt(words, a)
    const last = wordAt(words, b)
    const prev = a > 0 ? wordAt(words, a - 1) : null
    return {
      index,
      firstWord: a,
      lastWord: b,
      start: first.start,
      end: last.end,
      text: joinWords(words.slice(a, b + 1)),
      pauseBefore: prev ? Math.max(0, first.start - prev.end) : 0,
    }
  })
}
