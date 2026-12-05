/**
 * Post-processing (PLAN.md §4 step 3). Always runs locally, in the app, whatever runner
 * produced the line clips.
 *
 * Line clips → core `Clip`s:
 * 1. sanitize (lines in range, not reversed, exact duplicates merged);
 * 2. snap the start to a sentence beginning after a pause, and the end to a sentence end;
 * 3. enforce the length range (trim the end, or extend, preferring clean boundaries);
 * 4. turn lines into source time, with a little padding into the surrounding silence;
 * 5. drop clips that overlap a better one by more than half;
 * 6. sort by score and cap the count.
 */
import { type Clip, ClipSchema } from '@veroclip/core'
import { linesText, type TranscriptLine } from './lines'
import { cleanText, sanitizeClips } from './sanitize'
import type { LineClip } from './schema'

export const DEFAULT_MIN_DURATION = 15
export const DEFAULT_MAX_DURATION = 90

export interface PostProcessOptions {
  /** Shortest clip, in seconds (default 15). */
  minDuration?: number
  /** Longest clip, in seconds (default 90). */
  maxDuration?: number
  /** Largest allowed overlap, as a fraction of the shorter clip (default 0.5). */
  maxOverlap?: number
  /** Keep at most this many clips (the best ones). */
  maxClips?: number
  /** Source duration, so end padding never runs past the video. */
  mediaDuration?: number
  /** Padding into the silence before the first word (default 0.15 s, at most half the pause). */
  padStart?: number
  /** Padding into the silence after the last word (default 0.3 s, at most half the pause). */
  padEnd?: number
}

/** A boundary at least this good reads as natural (a sentence end, or a 0.6 s pause). */
const GOOD_BOUNDARY = 0.6

/** How natural it is to start a clip at line `i`. */
export function startQuality(lines: readonly TranscriptLine[], i: number): number {
  if (i <= 0) return 2.1
  const prev = lines[i - 1]!
  return Math.min(lines[i]!.pauseBefore, 1.5) + (prev.endsSentence ? 0.6 : 0)
}

/** How natural it is to end a clip at line `i` (the video's end counts as a long pause). */
export function endQuality(lines: readonly TranscriptLine[], i: number): number {
  const line = lines[i]!
  const pause = i >= lines.length - 1 ? 1.5 : Math.min(line.pauseAfter, 1.5)
  return pause + (line.endsSentence ? 0.6 : 0)
}

/**
 * The first of `order` (line positions, nearest first) with a good boundary; failing
 * that, the one with the best quality, if it beats the original.
 */
function nearestGood(
  original: number,
  order: readonly number[],
  quality: (i: number) => number,
): number {
  for (const i of order) if (quality(i) >= GOOD_BOUNDARY) return i
  let best = original
  for (const i of order) if (quality(i) > quality(best)) best = i
  return best
}

/**
 * Moves the start to a sentence beginning right after a pause when the chosen line
 * starts mid-flow: up to two lines back (to include the start of the sentence), else one
 * forward.
 */
export function snapStart(lines: readonly TranscriptLine[], s: number, e: number): number {
  const q = (i: number) => startQuality(lines, i)
  if (q(s) >= GOOD_BOUNDARY) return s
  const order = [s - 1, s - 2, s + 1].filter((i) => i >= 0 && i <= e)
  return nearestGood(s, order, q)
}

/**
 * Moves the end to a sentence end when the chosen line stops mid-thought: up to two
 * lines forward (to finish the thought), else one back.
 */
export function snapEnd(lines: readonly TranscriptLine[], s: number, e: number): number {
  const q = (i: number) => endQuality(lines, i)
  if (q(e) >= GOOD_BOUNDARY) return e
  const order = [e + 1, e + 2, e - 1].filter((i) => i >= s && i < lines.length)
  return nearestGood(e, order, q)
}

function span(lines: readonly TranscriptLine[], s: number, e: number): number {
  return lines[e]!.end - lines[s]!.start
}

/**
 * Brings a line range into `[min, max]` seconds. Too long: trims the end (the opening is
 * the hook), preferring a clean end. Too short: extends forward to a clean end, else
 * backward to a clean start. Returns `null` when no range fits.
 */
export function fitLength(
  lines: readonly TranscriptLine[],
  s: number,
  e: number,
  min: number,
  max: number,
): [number, number] | null {
  const d = span(lines, s, e)
  if (d >= min && d <= max) return [s, e]
  if (d > max) {
    let best: { index: number; score: number } | null = null
    for (let i = e - 1; i >= s; i--) {
      const di = span(lines, s, i)
      if (di > max) continue
      if (di < min) break
      // Prefer clean ends, then keeping more of what the model chose.
      const score = endQuality(lines, i) - 0.02 * (e - i)
      if (!best || score > best.score) best = { index: i, score }
    }
    return best ? [s, best.index] : null
  }
  // Too short: extend forward first, keeping the hook.
  let firstFit = -1
  let bestEnd: { index: number; score: number } | null = null
  for (let i = e + 1; i < lines.length; i++) {
    const di = span(lines, s, i)
    if (di > max) break
    if (di < min) continue
    if (firstFit < 0) firstFit = i
    const score = endQuality(lines, i) - 0.15 * (i - firstFit)
    if (!bestEnd || score > bestEnd.score) bestEnd = { index: i, score }
  }
  if (bestEnd) return [s, bestEnd.index]
  // At the end of the transcript: extend backward instead.
  firstFit = -1
  let bestStart: { index: number; score: number } | null = null
  for (let i = s - 1; i >= 0; i--) {
    const di = span(lines, i, e)
    if (di > max) break
    if (di < min) continue
    if (firstFit < 0) firstFit = i
    const score = startQuality(lines, i) - 0.15 * (firstFit - i)
    if (!bestStart || score > bestStart.score) bestStart = { index: i, score }
  }
  return bestStart ? [bestStart.index, e] : null
}

/** Lowercase, no accents, words separated by single spaces (for keyword matching). */
export function normalizeForMatch(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function keywordsInText(keywords: readonly string[], text: string): string[] {
  const hay = ` ${normalizeForMatch(text)} `
  return keywords.filter((k) => {
    const needle = normalizeForMatch(k)
    return needle.length > 0 && hay.includes(` ${needle} `)
  })
}

function shorten(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const cut = text.slice(0, maxChars - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > maxChars / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.–—-]+$/, '')}…`
}

function firstWords(text: string, count: number): string {
  const words = text.split(/\s+/).filter(Boolean)
  const head = words
    .slice(0, count)
    .join(' ')
    .replace(/[\s,;:.–—-]+$/, '')
  return words.length > count ? `${head}…` : head
}

const round3 = (x: number) => Math.round(x * 1000) / 1000

/** Stable clip id derived from its source range (milliseconds). */
export function clipId(start: number, end: number): string {
  return `clip-${Math.round(start * 1000)}-${Math.round(end * 1000)}`
}

interface Placed {
  clip: LineClip
  start: number
  end: number
}

function overlapFraction(a: Placed, b: Placed): number {
  const inter = Math.min(a.end, b.end) - Math.max(a.start, b.start)
  if (inter <= 0) return 0
  return inter / Math.min(a.end - a.start, b.end - b.start)
}

/** Turns line clips (from any runner) into validated core clips. */
export function postProcess(
  clips: readonly LineClip[],
  lines: readonly TranscriptLine[],
  options: PostProcessOptions = {},
): Clip[] {
  if (lines.length === 0) return []
  const min = options.minDuration ?? DEFAULT_MIN_DURATION
  const max = Math.max(min, options.maxDuration ?? DEFAULT_MAX_DURATION)
  const maxOverlap = options.maxOverlap ?? 0.5
  const padStart = options.padStart ?? 0.15
  const padEnd = options.padEnd ?? 0.3
  const mediaEnd = options.mediaDuration

  const clean = sanitizeClips(
    clips,
    { first: 0, last: lines.length - 1 },
    { scaleFractions: false },
  )
  const placed: Placed[] = []
  for (const c of clean) {
    const s0 = snapStart(lines, c.startLine, c.endLine)
    const e0 = snapEnd(lines, s0, Math.max(s0, c.endLine))
    const fit = fitLength(lines, s0, e0, min, max)
    if (!fit) continue
    const [s, e] = fit
    const first = lines[s]!
    const last = lines[e]!
    const before = s === 0 ? first.start : first.pauseBefore / 2
    let after = e === lines.length - 1 ? 0 : last.pauseAfter / 2
    if (e === lines.length - 1 && mediaEnd !== undefined) after = Math.max(0, mediaEnd - last.end)
    let start = Math.max(0, first.start - Math.min(padStart, before))
    let end = last.end + Math.min(padEnd, after)
    if (mediaEnd !== undefined) end = Math.min(end, mediaEnd)
    start = round3(start)
    end = round3(end)
    if (!(end > start)) continue

    const text = linesText(lines, s, e)
    const hook = c.hook
    let title = c.title || hook || firstWords(text, 8)
    title = shorten(cleanText(title), 80)
    placed.push({
      clip: { ...c, startLine: s, endLine: e, title, keywords: keywordsInText(c.keywords, text) },
      start,
      end,
    })
  }

  placed.sort((a, b) => b.clip.score - a.clip.score || a.start - b.start)
  const kept: Placed[] = []
  for (const p of placed) {
    if (kept.some((k) => overlapFraction(k, p) > maxOverlap)) continue
    kept.push(p)
    if (options.maxClips !== undefined && kept.length >= options.maxClips) break
  }

  return kept.map((p) =>
    ClipSchema.parse({
      id: clipId(p.start, p.end),
      ranges: [[p.start, p.end]],
      title: p.clip.title,
      score: p.clip.score,
      hook: p.clip.hook,
      reason: p.clip.reason,
      keywords: p.clip.keywords,
      favorite: false,
      origin: 'ai',
    }),
  )
}
