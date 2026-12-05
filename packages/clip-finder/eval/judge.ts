/**
 * The AI judge (D-018, PLAN.md §4 "Measuring clip quality").
 *
 * - The rubric and the judge models are pinned and versioned: changing either means a new
 *   `JUDGE_VERSION` and re-scoring the baseline.
 * - The judge is a strong model from a different provider than the finder under test.
 * - Three jobs: score each clip 1–5 on the rubric (from its text plus a little context
 *   before it), compare two clip lists side by side, and list the moments it would clip
 *   (the frozen coverage list).
 */
import { formatTimestamp } from '@veroclip/core'
import type { LanguageModel } from 'ai'
import { z } from 'zod'
import {
  type CallState,
  formatLines,
  generateStructured,
  type ProviderId,
  type StructuredCallSettings,
  type TranscriptLine,
} from '../src/index'
import { CRITERIA, type JudgeScores, type ModelSpec } from './types'

export const JUDGE_VERSION = 'judge-v1'

/**
 * Pinned judges, in order of preference. The first whose provider differs from the
 * finder's (and whose key is available) is used.
 */
export const PINNED_JUDGES: readonly ModelSpec[] = [
  { provider: 'anthropic', model: 'claude-sonnet-5-5' },
  { provider: 'openai', model: 'gpt-6.1-sol' },
]

/** The model vendor behind a finder config (OpenRouter IDs look like `vendor/model`). */
export function finderVendor(provider: ProviderId, model: string): string {
  return provider === 'openrouter' ? (model.split('/')[0] ?? '') : provider
}

export function pickJudge(
  finder: { provider: ProviderId; model: string },
  hasKey: (provider: ProviderId) => boolean,
): ModelSpec | undefined {
  const vendor = finderVendor(finder.provider, finder.model)
  return PINNED_JUDGES.find((j) => j.provider !== vendor && hasKey(j.provider))
}

function repair(issue: string): string {
  return `Your previous reply couldn't be used: ${issue}\nReply again with only the JSON object described in the instructions, with no other text.`
}

// ─── Clip scores ────────────────────────────────────────────────────────────────

const SCORE_INSTRUCTIONS = `You are a strict, experienced short-form video editor reviewing clips cut from a long video for TikTok, Instagram Reels and YouTube Shorts. You only see transcripts: judge the words, not the picture.

For each clip you get a little context (what was said just before the clip, which viewers will NOT see), the clip's transcript, and its length.

Score each criterion from 1 (poor) to 5 (excellent):
- hook: do the first 3 seconds (about the first sentence) grab attention on their own?
- standalone: does it make sense without the rest of the video? Mark down dangling references ("as I said", "that guy") and openings that answer a question the viewer never heard. Use the context only to see what the clip depends on.
- payoff: does it deliver a point, punchline, lesson or story beat, and end cleanly after it?
- interest: is it genuinely interesting (an insight, story, emotion, humor, controversy or surprising fact)?
- boundaries: does it start at the start of a thought and end at the end of one, without cut-off words or the first words of the next topic?
- length: is the length right for the content (no slow start, no filler, not cut short)? The allowed range is 15 to 90 seconds.
- overall: would you publish it as it is? 1 never, 2 unlikely, 3 maybe, 4 yes, 5 definitely.

Judge each clip on its own; don't grade on a curve, and keep 5 for clips that are truly excellent. Stay content-neutral: judge clip quality, not the topic. The transcript may be in any language; write notes in English.

Reply with JSON only, in this shape:
{"scores": [{"id": 0, "hook": 4, "standalone": 3, "payoff": 4, "interest": 5, "boundaries": 4, "length": 4, "overall": 4, "note": "One short sentence."}]}
Score every clip exactly once, using the ids given.`

const ScoreItemSchema = z.object({
  id: z.number().int(),
  hook: z.number(),
  standalone: z.number(),
  payoff: z.number(),
  interest: z.number(),
  boundaries: z.number(),
  length: z.number(),
  overall: z.number(),
  note: z.string(),
})
const ScoresResponseSchema = z.object({ scores: z.array(ScoreItemSchema) })

export interface ClipForJudge {
  id: number
  start: number
  end: number
  /** What was said just before the clip. */
  context: string
  text: string
}

const clamp15 = (x: unknown) => {
  const n = typeof x === 'number' ? x : Number(x)
  return Number.isFinite(n) ? Math.min(5, Math.max(1, n)) : null
}

function readScores(value: unknown, ids: ReadonlySet<number>): Map<number, JudgeScores> | null {
  const list = Array.isArray(value)
    ? value
    : value && typeof value === 'object'
      ? (value as { scores?: unknown }).scores
      : null
  if (!Array.isArray(list)) return null
  const out = new Map<number, JudgeScores>()
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const id = Number(r.id)
    if (!ids.has(id) || out.has(id)) continue
    const overall = clamp15(r.overall)
    if (overall === null) continue
    const scores: Partial<JudgeScores> = { overall, note: typeof r.note === 'string' ? r.note : '' }
    for (const c of CRITERIA) scores[c] = clamp15(r[c]) ?? overall
    out.set(id, scores as JudgeScores)
  }
  return out.size > 0 || list.length === 0 ? out : null
}

export function scorePrompt(clips: readonly ClipForJudge[]): {
  instructions: string
  prompt: string
} {
  const blocks = clips.map(
    (c) =>
      `<clip id="${c.id}" start="${formatTimestamp(c.start)}" length="${Math.round(c.end - c.start)}s">\n<context_before>${c.context}</context_before>\n<transcript>${c.text}</transcript>\n</clip>`,
  )
  return {
    instructions: SCORE_INSTRUCTIONS,
    prompt: `${blocks.join('\n\n')}\n\nScore all ${clips.length} clips.`,
  }
}

export async function judgeClips(args: {
  model: LanguageModel
  clips: readonly ClipForJudge[]
  settings: StructuredCallSettings
  state: CallState
  signal?: AbortSignal
}): Promise<Map<number, JudgeScores>> {
  if (args.clips.length === 0) return new Map()
  const ids = new Set(args.clips.map((c) => c.id))
  return generateStructured({
    model: args.model,
    messages: scorePrompt(args.clips),
    schema: ScoresResponseSchema,
    name: 'judge_scores',
    read: (v) => readScores(v, ids),
    repair,
    settings: args.settings,
    state: args.state,
    signal: args.signal,
  })
}

// ─── Side by side ───────────────────────────────────────────────────────────────

const COMPARE_INSTRUCTIONS = `You compare two lists of short clips cut from the same long video by two versions of an automatic clip finder, for TikTok, Instagram Reels and YouTube Shorts. You only see transcripts.

Decide which list a creator would rather get. In order of importance:
1. The quality of the best clips: strong hook, makes sense alone, clear payoff, genuinely interesting.
2. How many clips are worth publishing.
3. How much weak or broken material there is (cut-off thoughts, filler, missing context).
4. Variety: different moments, not near-duplicates.
Ignore the order of the lists and which one comes first. Answer "tie" only when they're truly equivalent.

Reply with JSON only: {"winner": "A", "reason": "One or two sentences."} where winner is "A", "B" or "tie".`

const CompareResponseSchema = z.object({
  winner: z.enum(['A', 'B', 'tie']),
  reason: z.string(),
})

export interface ListClip {
  start: number
  end: number
  title: string
  text: string
}

function listBlock(name: string, clips: readonly ListClip[]): string {
  const items = clips.map(
    (c, i) =>
      `[#${i + 1} | ${formatTimestamp(c.start, 0)} | ${Math.round(c.end - c.start)}s] ${c.title}\n${c.text}`,
  )
  return `<list name="${name}">\n${items.join('\n\n') || '(no clips)'}\n</list>`
}

function readWinner(value: unknown): 'A' | 'B' | 'tie' | null {
  const w = value && typeof value === 'object' ? (value as { winner?: unknown }).winner : undefined
  if (typeof w !== 'string') return null
  const t = w.trim().toLowerCase()
  return t === 'a' ? 'A' : t === 'b' ? 'B' : t === 'tie' ? 'tie' : null
}

/**
 * Judges two lists twice, in both orders, to cancel position bias. Disagreement between
 * the two orders counts as a tie.
 */
export async function compareLists(args: {
  model: LanguageModel
  first: readonly ListClip[]
  second: readonly ListClip[]
  settings: StructuredCallSettings
  state: CallState
  signal?: AbortSignal
}): Promise<'first' | 'second' | 'tie'> {
  const ask = (a: readonly ListClip[], b: readonly ListClip[]) =>
    generateStructured({
      model: args.model,
      messages: {
        instructions: COMPARE_INSTRUCTIONS,
        prompt: `${listBlock('A', a)}\n\n${listBlock('B', b)}\n\nWhich list is better?`,
      },
      schema: CompareResponseSchema,
      name: 'comparison',
      read: readWinner,
      repair,
      settings: args.settings,
      state: args.state,
      signal: args.signal,
    })
  const forward = await ask(args.first, args.second)
  const backward = await ask(args.second, args.first)
  const vote1 = forward === 'A' ? 'first' : forward === 'B' ? 'second' : 'tie'
  const vote2 = backward === 'A' ? 'second' : backward === 'B' ? 'first' : 'tie'
  return vote1 === vote2 ? vote1 : 'tie'
}

// ─── Coverage ───────────────────────────────────────────────────────────────────

const COVERAGE_INSTRUCTIONS = `You are an expert short-form video editor. You read the full transcript of a long video and list the moments you would cut as standalone short clips (15 to 90 seconds) for TikTok, Instagram Reels and YouTube Shorts: a strong hook, makes sense alone, a clear payoff, genuinely interesting.

The transcript comes as numbered lines: [0042 | 12:31.4] text (line number, then start time).

List every moment that would make a good clip, best first: usually one every 3 to 6 minutes of video, fewer if the material is weak. Moments must not overlap. Stay content-neutral.

Reply with JSON only: {"moments": [{"startLine": 12, "endLine": 31, "description": "One short sentence in English."}]}`

const CoverageResponseSchema = z.object({
  moments: z.array(
    z.object({ startLine: z.number().int(), endLine: z.number().int(), description: z.string() }),
  ),
})

export interface CoverageMoment {
  start: number
  end: number
  description: string
}

function readMoments(value: unknown, lines: readonly TranscriptLine[]): CoverageMoment[] | null {
  const list =
    value && typeof value === 'object' ? (value as { moments?: unknown }).moments : undefined
  if (!Array.isArray(list)) return null
  const out: CoverageMoment[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    let a = Math.round(Number(r.startLine))
    let b = Math.round(Number(r.endLine))
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue
    if (a > b) [a, b] = [b, a]
    a = Math.max(0, a)
    b = Math.min(lines.length - 1, b)
    if (a > b) continue
    out.push({
      start: lines[a]!.start,
      end: lines[b]!.end,
      description: typeof r.description === 'string' ? r.description : '',
    })
  }
  return out
}

export async function listMoments(args: {
  model: LanguageModel
  lines: readonly TranscriptLine[]
  settings: StructuredCallSettings
  state: CallState
  signal?: AbortSignal
}): Promise<CoverageMoment[]> {
  return generateStructured({
    model: args.model,
    messages: {
      instructions: COVERAGE_INSTRUCTIONS,
      prompt: `<transcript>\n${formatLines(args.lines)}\n</transcript>\n\nList the moments you would clip.`,
    },
    schema: CoverageResponseSchema,
    name: 'coverage',
    read: (v) => readMoments(v, args.lines),
    repair,
    settings: args.settings,
    state: args.state,
    signal: args.signal,
  })
}
