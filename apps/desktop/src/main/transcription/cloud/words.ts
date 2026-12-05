/**
 * Cleaning up Whisper's word timings (D-025, research/cloud-transcription.md).
 *
 * Whisper stretches words over the pauses next to them (48 words over 1 s in 5 minutes,
 * against Parakeet's 14). Each word is clamped to the speech region it overlaps most,
 * using our own voice detection. Windows that come back as a repetition loop, or with far
 * too few words for the speech in them, are flagged so the scheduler can redo them.
 */
import type { Word } from '@veroclip/core'
import type { CloudWord } from './client'

export type Region = [number, number]

const round3 = (t: number) => Math.round(t * 1000) / 1000

/**
 * Window-relative words → source seconds, empty ones dropped, in the provider's order.
 * Whisper's start times are out of order for 2–3% of words ("pra[187.24] gente[187.46]
 * olhar[187.30]"); sorting by time would scramble the text, so a start that runs early
 * is moved up to the previous word's start instead.
 */
export function toSourceWords(words: readonly CloudWord[], offsetSec: number): Word[] {
  const out: Word[] = []
  for (const w of words) {
    const text = w.text.trim()
    if (!text) continue
    const prev = out.at(-1)
    const start = round3(Math.max(0, w.start + offsetSec, prev?.start ?? 0))
    const end = round3(Math.max(start, w.end + offsetSec))
    out.push({ text, start, end })
  }
  return out
}

/** Merges regions separated by less than `maxGap` seconds (input sorted by start). */
export function mergeRegions(regions: readonly Region[], maxGap: number): Region[] {
  const out: Region[] = []
  for (const [s, e] of regions) {
    const last = out.at(-1)
    if (last && s - last[1] < maxGap) last[1] = Math.max(last[1], e)
    else out.push([s, e])
  }
  return out
}

/**
 * Clamps each word to the speech region it overlaps most (padded by `pad`). Words that
 * overlap no region are kept as they are: the detector may have missed quiet speech.
 * `regions` must be sorted and non-overlapping.
 */
export function clampWordsToSpeech(
  words: readonly Word[],
  regions: readonly Region[],
  pad = 0.08,
): Word[] {
  if (!regions.length) return words.map((w) => ({ ...w }))
  let j = 0
  const clamped = words.map((w) => {
    // Regions are sorted; move the cursor to the first one that could overlap.
    while (j > 0 && regions[j]![0] > w.start) j--
    while (j < regions.length && regions[j]![1] + pad < w.start) j++
    let best: Region | null = null
    let bestOverlap = 0
    for (let k = j; k < regions.length && regions[k]![0] - pad <= w.end; k++) {
      const [a, b] = regions[k]!
      const overlap = Math.min(w.end, b + pad) - Math.max(w.start, a - pad)
      if (overlap > bestOverlap) {
        bestOverlap = overlap
        best = regions[k]!
      }
    }
    if (!best) return { ...w }
    const start = round3(Math.max(w.start, best[0] - pad))
    const end = round3(Math.min(w.end, best[1] + pad))
    return end - start >= 0.02 ? { ...w, start, end } : { ...w }
  })
  // Clamping can move a start past the next word's: keep starts in order.
  for (let i = 1; i < clamped.length; i++) {
    const prev = clamped[i - 1]!
    const w = clamped[i]!
    if (w.start < prev.start)
      clamped[i] = { ...w, start: prev.start, end: Math.max(w.end, prev.start) }
  }
  return clamped
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '')

/**
 * A run of the same 1–5 word phrase repeated many times in a row ("E aí E aí E aí…"):
 * Whisper's typical failure on noise or music, which can last to the end of a request.
 */
export function hasRepetitionLoop(words: readonly Word[], minRepeats = 6, minWords = 10): boolean {
  const t = words.map((w) => norm(w.text)).filter(Boolean)
  for (let n = 1; n <= 5; n++) {
    for (let i = 0; i + 2 * n <= t.length; i++) {
      let repeats = 1
      let j = i + n
      while (j + n <= t.length) {
        let same = true
        for (let k = 0; k < n; k++) {
          if (t[i + k] !== t[j + k]) {
            same = false
            break
          }
        }
        if (!same) break
        repeats++
        j += n
      }
      if (repeats >= minRepeats && repeats * n >= minWords) return true
      if (repeats > 1) i = j - n
    }
  }
  return false
}

/**
 * Far too few words for the speech the detector heard (normal speech is 2–3 words per
 * second): a broken decode, like ffmpeg's built-in Opus encoder gave (28 words in 5 min).
 */
export function tooFewWords(wordCount: number, speechSec: number): boolean {
  return speechSec > 30 && wordCount / speechSec < 0.5
}

/** Total length of `regions` inside `[from, to]`. */
export function speechSecondsIn(regions: readonly Region[], from: number, to: number): number {
  let n = 0
  for (const [a, b] of regions) {
    const s = Math.max(a, from)
    const e = Math.min(b, to)
    if (e > s) n += e - s
  }
  return n
}
