/**
 * SentencePiece tokens with timestamps → words (PLAN.md §4).
 *
 * sherpa-onnx returns, for each decoded segment, the tokens (with the SentencePiece
 * word marker `▁` already turned into a leading space), each token's start time and,
 * for TDT models such as Parakeet, its duration. All in seconds from the start of
 * the decoded audio.
 *
 * Rules:
 * - A token starting with a space (or `▁`) starts a new word.
 * - Closing punctuation (`.`, `,`, `?`, `»`…) joins the previous word even when it
 *   comes with a leading space; its own timing never stretches the word.
 * - Opening punctuation (`¿`, `«`, `(`…) on its own is held and prefixed to the next word.
 * - A word ends at its last non-punctuation token's start + duration. Without a usable
 *   duration, it ends at the next token's start (capped), or the segment end.
 * - Words never overlap: an end is clamped to the next word's start.
 */
import type { Word } from '@veroclip/core'

export interface TokenSequence {
  tokens: string[]
  timestamps: number[]
  /** May be empty (non-TDT models) or shorter than `tokens`. */
  durations?: number[]
  /** Natural-log probability per token, when the decoder reports it. */
  logProbs?: number[]
}

export interface GroupOptions {
  /** Added to every time: where the decoded audio starts in the source, in seconds. */
  offset?: number
  /** End of the decoded audio, relative to its start. Words never end after it. */
  segmentEnd?: number
  /** The longest a word's last token may last when no duration is known. */
  maxTokenSeconds?: number
  /** The shortest a word may be, so captions can always show it. */
  minWordSeconds?: number
}

const WORD_MARK = /^[\s▁]+/
const CLOSING = /^[.,!?;:…%)\]}»"'”’。、]+$/u
const OPENING = /^[¿¡([{«"'“‘]+$/u

function round(t: number): number {
  return Math.round(t * 1000) / 1000
}

interface Building {
  text: string
  start: number
  /** Last non-punctuation token index, for timing. */
  lastTimed: number
  firstToken: number
  logProbs: number[]
}

export function groupTokensIntoWords(seq: TokenSequence, options: GroupOptions = {}): Word[] {
  const offset = options.offset ?? 0
  const maxToken = options.maxTokenSeconds ?? 0.6
  const minWord = options.minWordSeconds ?? 0.04
  const { tokens, timestamps } = seq
  const durations = seq.durations ?? []
  const n = Math.min(tokens.length, timestamps.length)
  const lastTime = n > 0 ? (timestamps[n - 1] ?? 0) : 0
  const segmentEnd = options.segmentEnd ?? lastTime + maxToken

  const built: Building[] = []
  let pendingPrefix = ''
  let current: Building | null = null

  for (let i = 0; i < n; i++) {
    const raw = tokens[i] ?? ''
    const startsWord = WORD_MARK.test(raw)
    const piece = raw.replace(WORD_MARK, '').replace(/▁/g, ' ')
    const t = timestamps[i] ?? 0
    const lp = seq.logProbs?.[i]

    if (piece === '') {
      // A bare word marker: the next piece starts a new word.
      if (current) built.push(current)
      current = null
      continue
    }
    const closing = CLOSING.test(piece) && !(startsWord && OPENING.test(piece))
    if (closing) {
      const target = current ?? built[built.length - 1]
      if (target) {
        target.text += piece
        if (lp !== undefined) target.logProbs.push(lp)
      }
      // Punctuation with no word before it in the segment carries nothing: drop it.
      continue
    }
    if (OPENING.test(piece) && startsWord) {
      if (current) built.push(current)
      current = null
      pendingPrefix += piece
      continue
    }
    if (startsWord || !current) {
      if (current) built.push(current)
      current = {
        text: pendingPrefix + piece,
        start: t,
        lastTimed: i,
        firstToken: i,
        logProbs: lp !== undefined ? [lp] : [],
      }
      pendingPrefix = ''
    } else {
      current.text += piece
      current.lastTimed = i
      if (lp !== undefined) current.logProbs.push(lp)
    }
  }
  if (current) built.push(current)
  if (pendingPrefix && built.length) {
    const last = built[built.length - 1]!
    last.text += pendingPrefix
  }

  const words: Word[] = []
  for (let w = 0; w < built.length; w++) {
    const b = built[w]!
    const nextStart = built[w + 1]?.start
    const d = durations[b.lastTimed]
    const lastStart = timestamps[b.lastTimed] ?? b.start
    let end: number
    if (d !== undefined && d > 0) {
      end = lastStart + d
    } else {
      const nextTokenStart = timestamps[b.lastTimed + 1]
      end =
        nextTokenStart !== undefined && nextTokenStart > lastStart
          ? Math.min(nextTokenStart, lastStart + maxToken)
          : Math.min(segmentEnd, lastStart + maxToken)
    }
    if (nextStart !== undefined && end > nextStart) end = nextStart
    if (end > segmentEnd) end = segmentEnd
    if (end - b.start < minWord) {
      end = b.start + minWord
      if (nextStart !== undefined && end > nextStart) end = Math.max(nextStart, b.start)
    }
    const word: Word = {
      text: b.text,
      start: round(offset + b.start),
      end: round(offset + Math.max(end, b.start)),
    }
    if (b.logProbs.length) {
      const mean = b.logProbs.reduce((a, x) => a + x, 0) / b.logProbs.length
      word.confidence = round(Math.min(1, Math.max(0, Math.exp(mean))))
    }
    words.push(word)
  }
  return words
}
