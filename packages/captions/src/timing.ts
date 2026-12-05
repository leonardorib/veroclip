/**
 * Transcript words → caption words on the OUTPUT timeline (D-023). Every mapping goes
 * through `mapSpanToOutput` from `@veroclip/core`, the one source → output function.
 */
import {
  mapSpanToOutput,
  normalizeRanges,
  type Range,
  sourceToOutput,
  type Word,
} from '@veroclip/core'

/** A word that survives in the clip, with times on the output timeline (seconds). */
export interface TimedWord {
  /** Index of the word in the transcript (the key for text edits). */
  index: number
  /** Display text after text edits and whitespace cleanup (not uppercased). */
  text: string
  start: number
  end: number
  /** Ends with sentence punctuation. */
  sentenceEnd: boolean
  /** Ends with a comma, semicolon, colon or dash: a good place for a page break. */
  softBreak: boolean
  /** Part of one of the clip's keywords. */
  keyword: boolean
}

const TERMINAL = /[.!?…。！？]["'”’»)]*$/
const SOFT = /[,;:–—]["'”’»)]*$/

/** A word is shown when at least this share of its duration is kept. */
const MIN_KEPT_SHARE = 0.5

/** Collapses whitespace and line breaks, drops control characters, normalizes to NFC. */
export function cleanText(text: string): string {
  return (
    text
      .normalize('NFC')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

/**
 * Maps the transcript onto the clip's output timeline.
 *
 * - Words entirely inside a cut (or outside the clip) are dropped; a word that a cut
 *   clips is kept when at least half of it survives.
 * - `textEdits` replaces a word's text by transcript index and keeps its timing. An empty
 *   edit hides the word.
 * - Times come back non-decreasing even when the transcript has small overlaps.
 */
export function timeWords(
  words: readonly Word[],
  ranges: readonly Range[],
  textEdits: Readonly<Record<string, string>> = {},
): TimedWord[] {
  const kept = normalizeRanges(ranges)
  const first = kept[0]
  const last = kept[kept.length - 1]
  if (!first || !last) return []
  const out: TimedWord[] = []
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!
    if (w.end < first[0] || w.start > last[1]) continue
    const edit = Object.hasOwn(textEdits, String(i)) ? textEdits[String(i)] : undefined
    const text = cleanText(edit ?? w.text)
    if (!text) continue

    let start: number
    let end: number
    if (w.end > w.start) {
      const pieces = mapSpanToOutput(kept, w.start, w.end)
      const keptDuration = pieces.reduce((sum, p) => sum + (p.outEnd - p.outStart), 0)
      if (pieces.length === 0 || keptDuration < (w.end - w.start) * MIN_KEPT_SHARE) continue
      start = pieces[0]!.outStart
      end = pieces[pieces.length - 1]!.outEnd
    } else {
      // A zero-length word: show it at its instant if that instant is kept.
      const t = sourceToOutput(kept, w.start)
      if (t === null) continue
      start = t
      end = t
    }
    const prev = out[out.length - 1]
    if (prev && start < prev.start) start = prev.start
    if (end < start) end = start
    out.push({
      index: i,
      text,
      start,
      end,
      sentenceEnd: TERMINAL.test(text),
      softBreak: SOFT.test(text),
      keyword: false,
    })
  }
  return out
}

/** Lowercase, NFC, without leading or trailing punctuation: how keywords are compared. */
export function keywordToken(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
}

/**
 * Marks the words that make up a keyword. Keywords may be phrases ("machine learning");
 * matching is case-insensitive and ignores surrounding punctuation.
 */
export function markKeywords(words: TimedWord[], keywords: readonly string[]): void {
  const phrases = keywords
    .map((k) => cleanText(k).split(' ').map(keywordToken).filter(Boolean))
    .filter((p) => p.length > 0)
  if (phrases.length === 0) return
  const tokens = words.map((w) => keywordToken(w.text))
  for (let i = 0; i < words.length; i++) {
    for (const phrase of phrases) {
      if (i + phrase.length > words.length) continue
      if (phrase.every((p, k) => tokens[i + k] === p)) {
        for (let k = 0; k < phrase.length; k++) words[i + k]!.keyword = true
      }
    }
  }
}
