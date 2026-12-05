/**
 * Transcript-based trimming (design.md "The Trim panel", D-023). Clicking a sentence
 * removes or restores it; removed stretches inside the clip become cuts; clicking a
 * sentence before or after the clip extends it. The clip stays a list of kept source
 * ranges.
 */
import type { Sentence } from './sentences'
import { addSpan, clipBounds, type Range, removeSpan } from './time'

export type SentenceState = 'kept' | 'removed' | 'outside'

function overlap(ranges: readonly Range[], start: number, end: number): number {
  let total = 0
  for (const [s, e] of ranges) total += Math.max(0, Math.min(e, end) - Math.max(s, start))
  return total
}

/**
 * The span a sentence owns: from its first word to the next sentence's first word, so
 * removing it also removes the pause after it. The last sentence ends at its last word.
 */
export function sentenceSpan(sentences: readonly Sentence[], i: number): Range {
  const s = sentences[i]!
  const next = sentences[i + 1]
  return [s.start, next ? Math.max(s.end, next.start) : s.end]
}

/** Kept if at least half of the sentence's spoken time is in the kept ranges. */
export function sentenceState(
  ranges: readonly Range[],
  s: Pick<Sentence, 'start' | 'end'>,
): SentenceState {
  const b = clipBounds(ranges)
  if (!b || s.end <= b[0] || s.start >= b[1]) return 'outside'
  const len = Math.max(1e-6, s.end - s.start)
  return overlap(ranges, s.start, s.end) / len >= 0.5 ? 'kept' : 'removed'
}

/**
 * Toggles sentence `i`: removes it when kept, restores it when removed, and extends the
 * clip to include it (and everything between) when it's outside. Never removes the last
 * kept sentence.
 */
export function toggleSentence(
  ranges: readonly Range[],
  sentences: readonly Sentence[],
  i: number,
): Range[] {
  const s = sentences[i]
  if (!s) return [...ranges]
  const state = sentenceState(ranges, s)
  const [a, b] = sentenceSpan(sentences, i)
  if (state === 'kept') {
    const next = removeSpan(ranges, a, b)
    return next.length ? next : [...ranges]
  }
  if (state === 'removed') return addSpan(ranges, a, b)
  const bounds = clipBounds(ranges)
  if (!bounds) return [[s.start, s.end]]
  // Outside: extend the clip so it reaches this sentence (before: from its start; after: to its end).
  return s.end <= bounds[0]
    ? addSpan(ranges, s.start, bounds[0])
    : addSpan(ranges, bounds[1], s.end)
}

/** Sentences shown in the Trim panel: the clip's own plus `context` on each side. */
export function trimWindow(
  ranges: readonly Range[],
  sentences: readonly Sentence[],
  context = 3,
): { from: number; to: number } {
  const b = clipBounds(ranges)
  if (!b || !sentences.length) return { from: 0, to: -1 }
  let first = sentences.findIndex((s) => s.end > b[0])
  if (first < 0) first = sentences.length - 1
  let last = first
  while (last + 1 < sentences.length && sentences[last + 1]!.start < b[1]) last++
  return { from: Math.max(0, first - context), to: Math.min(sentences.length - 1, last + context) }
}
