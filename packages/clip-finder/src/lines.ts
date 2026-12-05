/**
 * Numbered transcript lines: the clip finder's input (PLAN.md §4 step 1).
 *
 * Each line is one sentence from core's `splitSentences`, shown to the model as
 * `[0042 | 12:31.4] sentence text`. Line numbers are the sentence indexes (0-based) and
 * are global to the transcript, so chunks of a long video keep the same numbers.
 */
import { formatTimestamp, type SplitOptions, splitSentences, type Word } from '@veroclip/core'
import { z } from 'zod'

export const TranscriptLineSchema = z.object({
  /** Line number shown to the model (the sentence index, 0-based). */
  index: z.number().int().nonnegative(),
  /** Source seconds of the first word's start and the last word's end. */
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  text: z.string(),
  /** Silence before this line, in seconds (0 for the first line). */
  pauseBefore: z.number().nonnegative(),
  /** Silence after this line, in seconds (0 for the last line). */
  pauseAfter: z.number().nonnegative(),
  /** The line ends with terminal punctuation (., !, ?, …). */
  endsSentence: z.boolean(),
  /** Majority speaker of the line's words, when the transcript has labels (D-014: empty in v1). */
  speaker: z.string().optional(),
})
export type TranscriptLine = z.infer<typeof TranscriptLineSchema>

// Same terminal punctuation as core's sentence splitter.
const TERMINAL = /[.!?…。！？]["'”’»)]*$/

/** Turns timed words into numbered lines (one per sentence). */
export function buildLines(words: readonly Word[], options: SplitOptions = {}): TranscriptLine[] {
  const sentences = splitSentences(words, options)
  return sentences.map((s, i) => {
    const next = sentences[i + 1]
    const line: TranscriptLine = {
      index: s.index,
      start: s.start,
      end: s.end,
      text: s.text,
      pauseBefore: s.pauseBefore,
      pauseAfter: next ? Math.max(0, next.start - s.end) : 0,
      endsSentence: TERMINAL.test(s.text.trim()),
    }
    const speaker = majoritySpeaker(words, s.firstWord, s.lastWord)
    if (speaker !== undefined) line.speaker = speaker
    return line
  })
}

function majoritySpeaker(words: readonly Word[], first: number, last: number): string | undefined {
  const counts = new Map<string, number>()
  for (let i = first; i <= last; i++) {
    const sp = words[i]?.speaker
    if (sp) counts.set(sp, (counts.get(sp) ?? 0) + 1)
  }
  let best: string | undefined
  let bestCount = 0
  for (const [sp, n] of counts) {
    if (n > bestCount) {
      best = sp
      bestCount = n
    }
  }
  return best
}

/** Digits used for line numbers: at least 4, more for very long transcripts. */
export function lineNumberWidth(lineCount: number): number {
  return Math.max(4, String(Math.max(0, lineCount - 1)).length)
}

/**
 * `[0042 | 12:31.4] text`, or `[0042 | 12:31.4 | S2] text` once transcripts carry
 * speaker labels (D-014).
 */
export function formatLine(line: TranscriptLine, width = 4): string {
  const num = String(line.index).padStart(width, '0')
  const speaker = line.speaker ? ` | ${line.speaker}` : ''
  return `[${num} | ${formatTimestamp(line.start)}${speaker}] ${line.text}`
}

export function formatLines(lines: readonly TranscriptLine[], width?: number): string {
  const w = width ?? lineNumberWidth((lines[lines.length - 1]?.index ?? 0) + 1)
  return lines.map((l) => formatLine(l, w)).join('\n')
}

/**
 * A rough, provider-neutral token estimate (about 3.5 characters per token, which errs
 * on the high side for English and Portuguese). Used only for chunk budgets.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5)
}

/** Plain text of lines `first..last` (inclusive), joined with spaces. */
export function linesText(lines: readonly TranscriptLine[], first: number, last: number): string {
  const out: string[] = []
  for (let i = first; i <= last; i++) {
    const l = lines[i]
    if (l?.text) out.push(l.text)
  }
  return out.join(' ')
}
