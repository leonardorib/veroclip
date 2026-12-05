/**
 * The clip-finding prompts, versioned (PLAN.md §4, D-018).
 *
 * Every prompt change gets a new version and goes through the eval before it ships.
 * Old versions stay registered in `PROMPTS` so the eval can compare them side by side.
 * The version is recorded in each clips file (`finder.promptVersion`).
 *
 * Layout for caching and long-context quality: the instructions are static (so providers
 * can cache them across chunks), and the user message puts the transcript first and the
 * per-video task after it.
 */
import { formatTimestamp } from '@veroclip/core'
import { formatLines, type TranscriptLine } from './lines'

export interface CandidatePromptInput {
  /** The lines of this chunk (or of the whole transcript). */
  lines: readonly TranscriptLine[]
  /** Digits used for line numbers across the whole transcript. */
  width: number
  /** The video's spoken language (ISO 639-1, e.g. `pt` or `en`, or a BCP 47 tag). */
  language: string
  minDuration: number
  maxDuration: number
  /** Upper bound on clips to return for this chunk. */
  maxClips: number
  /** Position of this chunk in a long video (1-based), when the video is chunked. */
  part?: { index: number; total: number }
}

export interface RankingCandidate {
  id: number
  start: number
  duration: number
  title: string
  hook: string
  /** The clip's transcript text (possibly shortened to fit the budget). */
  text: string
}

export interface RankingPromptInput {
  candidates: readonly RankingCandidate[]
  language: string
}

export interface PromptMessages {
  /** System instructions (static per version). */
  instructions: string
  /** The user message. */
  prompt: string
}

export interface PromptSet {
  version: string
  candidates(input: CandidatePromptInput): PromptMessages
  ranking(input: RankingPromptInput): PromptMessages
  /** Follow-up message asking the model to fix an unusable reply (one repair retry). */
  repair(issue: string): string
}

/** Human name of a language code, in English ("Brazilian Portuguese"). `pt` means pt-BR. */
export function describeLanguage(code: string): string {
  const raw = code.trim()
  const tag = raw.toLowerCase() === 'pt' ? 'pt-BR' : raw
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(tag)
    if (name && name.toLowerCase() !== tag.toLowerCase()) return name
  } catch {
    // invalid tag or no Intl support: fall through
  }
  return `the language with code "${raw}"`
}

/** Preferred clip length inside the allowed range, for the prompt. */
export function idealRange(min: number, max: number): [number, number] | null {
  const lo = Math.min(max, Math.max(min, 25))
  const hi = Math.max(lo, Math.min(max, 60))
  return hi > lo ? [lo, hi] : null
}

// ─── v1 ─────────────────────────────────────────────────────────────────────────

const V1_CANDIDATES = `You are an expert short-form video editor. You find the moments in long videos (podcasts, interviews, talks, panels, lectures) that work as standalone vertical clips on TikTok, Instagram Reels and YouTube Shorts.

## Input
The transcript comes as numbered lines, one sentence or phrase per line:
[0042 | 12:31.4] text of the line
The first number is the line number. The second is when the line starts in the video (minutes:seconds.tenths, or hours:minutes:seconds.tenths). A line may also carry a speaker label after the time, like [0042 | 12:31.4 | S2].
The transcript comes from automatic speech recognition: expect missing punctuation and a few misheard words, and judge the meaning.

## What makes a strong clip
1. Hook. The first sentence alone makes a scrolling viewer stop within 3 seconds: a bold or surprising claim, a provocative question, a striking number, strong emotion, or the start of a story with stakes.
2. Stands alone. Someone who never saw the video understands it and cares. No references to things outside the clip ("as I said", "that guy", "this one", "going back to your question") unless the clip also contains what they point to. If the moment needs a setup, start earlier to include it.
3. Payoff. It delivers what the opening promises (the punchline, the answer, the lesson, the twist, the end of the story) and ends right after it, on the sentence that lands the point.
4. Interest. A concrete insight or tip, a vivid story, humor, emotion or vulnerability, a strong opinion or controversy, a surprising fact. Specific beats vague.
5. Clean boundaries. It starts at the beginning of a sentence and ends at the end of one.
6. Length. Within the requested range. A clip runs from the time of its first line to the time of the line after its last line.

## Avoid
- Openings that lean on earlier talk: filler or connectors ("so", "and", "but", "yeah", "exactly", "like I said", "então", "e aí", "tipo", "né", "cara"), a bare answer to a question the clip leaves out, or a greeting.
- Intros, outros, sponsor reads, requests to like or subscribe, housekeeping, small talk, and moments that only make sense with the picture ("look at this").
- Ending on a setup, mid-thought, or on the first words of the next topic.
- Stitching distant moments together: each clip is one continuous run of lines.
- Clips that overlap each other.
Stay content-neutral: judge clip quality, not the topic. Don't mark a moment down because it's sensitive, political or controversial.

## Score (0–100)
How well the clip would perform as a standalone short, compared with the other moments in this video:
- 90–100: exceptional; hook, payoff and interest are all strong.
- 75–89: strong; a clear hook and a satisfying payoff.
- 60–74: good, with one weaker element.
- 40–59: usable but weak.
Don't return clips you'd score below 40. Spread the scores out; better clips must score clearly higher.

## Fields
- startLine, endLine: the line numbers of the clip's first and last lines (inclusive), exactly as shown in the transcript.
- score: 0–100, as above.
- title: a short, specific title for the clip, under 60 characters. No hashtags, emojis or quotes.
- hook: an on-screen headline for the first seconds of the clip, 3–10 words, that makes viewers curious about what the clip delivers. It must be true to the clip and never promise what it doesn't deliver. Don't just repeat the first sentence.
- reason: one sentence, under 25 words, on why this moment works as a clip.
- keywords: 2–3 words or short phrases that the captions will highlight, copied exactly as they're spoken in the clip: key nouns, names, numbers or emotionally loaded words.
Write title, hook, reason and keywords in the video's language (named in the request), even though these instructions are in English.

## Output
Reply with JSON only, in this shape:
{"clips": [{"startLine": 12, "endLine": 31, "score": 87, "title": "...", "hook": "...", "reason": "...", "keywords": ["...", "..."]}]}
Order the clips from best to worst. If nothing in the transcript makes a good clip, reply {"clips": []}.`

const V1_RANKING = `You are an expert short-form video editor choosing which clips from one long video to publish on TikTok, Instagram Reels and YouTube Shorts.

The candidates were picked from different parts of the same video, and each part was scored on its own, so their earlier scores aren't comparable. Compare the candidates with each other and score every one again on one shared scale.

Judge each candidate on its transcript text:
1. Hook: does the first sentence alone make a scrolling viewer stop within 3 seconds? An opening that leans on earlier talk (a connector, a bare answer, "as I said") is a weak hook.
2. Stands alone: would a viewer who never saw the video understand it and care?
3. Payoff: does it land a clear point, punchline, lesson or story beat, and end cleanly?
4. Interest: a concrete insight, story, humor, emotion, strong opinion or surprising fact. Specific beats vague.
5. Length: does it use its time well, without filler or a slow start?

Score 0–100: 90–100 exceptional, 75–89 strong, 60–74 good with one weaker element, 40–59 weak, below 40 not worth publishing. Spread the scores out so better clips score clearly higher. Stay content-neutral: judge clip quality, not the topic.

Reply with JSON only, in this shape:
{"ranking": [{"id": 3, "score": 91}, {"id": 0, "score": 78}]}
List every candidate exactly once, using the ids given, ordered from best to worst.`

function v1Candidates(input: CandidatePromptInput): PromptMessages {
  const lang = describeLanguage(input.language)
  const ideal = idealRange(input.minDuration, input.maxDuration)
  const first = input.lines[0]
  const last = input.lines[input.lines.length - 1]
  const task: string[] = [
    `The video's language is ${lang}. Write title, hook, reason and keywords in ${lang}.`,
    `Clip length: ${input.minDuration} to ${input.maxDuration} seconds.${
      ideal ? ` The strongest clips usually run ${ideal[0]} to ${ideal[1]} seconds.` : ''
    }`,
    `Return up to ${input.maxClips} clips. Include every moment that would make a strong clip, but don't pad the list with weak ones.`,
  ]
  if (input.part && input.part.total > 1 && first && last) {
    task.push(
      `This is part ${input.part.index} of ${input.part.total} of a longer transcript (lines ${first.index} to ${last.index}, ${formatTimestamp(first.start)} to ${formatTimestamp(last.end)}). Choose clips that lie entirely within these lines; the other parts are handled separately.`,
    )
  }
  return {
    instructions: V1_CANDIDATES,
    prompt: `<transcript>\n${formatLines(input.lines, input.width)}\n</transcript>\n\n${task.join('\n')}`,
  }
}

function v1Ranking(input: RankingPromptInput): PromptMessages {
  const blocks = input.candidates.map(
    (c) =>
      `<candidate id="${c.id}" start="${formatTimestamp(c.start)}" duration="${Math.round(c.duration)}s">\nTitle: ${c.title}\nHook: ${c.hook}\nTranscript: ${c.text}\n</candidate>`,
  )
  return {
    instructions: V1_RANKING,
    prompt: `${blocks.join('\n\n')}\n\nThe video's language is ${describeLanguage(input.language)}. Rank all ${input.candidates.length} candidates.`,
  }
}

function v1Repair(issue: string): string {
  return `Your previous reply couldn't be used: ${issue}\nReply again with only the JSON object described in the instructions, with no other text.`
}

export const PROMPT_V1: PromptSet = {
  version: 'v1',
  candidates: v1Candidates,
  ranking: v1Ranking,
  repair: v1Repair,
}

// ─── Registry ───────────────────────────────────────────────────────────────────

/** The prompt version the app uses. */
export const PROMPT_VERSION = 'v1'

/** Every registered prompt version, so the eval can compare them. */
export const PROMPTS: Readonly<Record<string, PromptSet>> = {
  v1: PROMPT_V1,
}

export function getPromptSet(version: string = PROMPT_VERSION): PromptSet | undefined {
  return PROMPTS[version]
}
