/**
 * The LLM part of clip finding (PLAN.md §4 steps 2 and 4): numbered lines in, validated
 * line clips out. Runners wrap this; post-processing runs afterwards, in the app.
 *
 * Short transcripts take one call. Long ones are cut into overlapping windows (one
 * candidate call each), and the finalists get one ranking call so their scores share a
 * scale.
 */
import {
  APICallError,
  generateText,
  type LanguageModel,
  type ModelMessage,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
} from 'ai'
import { z } from 'zod'
import { type Chunk, chunkLines } from './chunking'
import { ClipFinderError, type ErrorContext } from './errors'
import { lineNumberWidth, linesText, type TranscriptLine, TranscriptLineSchema } from './lines'
import { DEFAULT_MAX_DURATION, DEFAULT_MIN_DURATION } from './postprocess'
import { getPromptSet, PROMPT_VERSION, type PromptMessages, type RankingCandidate } from './prompt'
import { type RetryOptions, withRetries } from './retry'
import { coerceCandidates, coerceRanking, extractJson, sanitizeClips } from './sanitize'
import {
  CandidatesResponseSchema,
  type LineClip,
  type ModelClip,
  type RankingItem,
  RankingResponseSchema,
} from './schema'
import { addUsage, emptyUsage, fromSdkUsage, type TokenUsage } from './usage'

// ─── Request and result (the runner seam's data) ───────────────────────────────

export const FindRequestSchema = z
  .object({
    /** The whole transcript as numbered lines; `lines[i].index === i`. */
    lines: z.array(TranscriptLineSchema),
    /** The video's spoken language (ISO 639-1 such as `pt` or `en`, or a BCP 47 tag). */
    language: z.string().min(1),
    minDuration: z.number().positive().optional(),
    maxDuration: z.number().positive().optional(),
    /** How many clips to aim for; defaults to about one per 3 minutes (3–20). */
    maxClips: z.number().int().positive().max(100).optional(),
  })
  .refine((r) => r.lines.every((l, i) => l.index === i), {
    message: 'lines must be numbered 0..n-1 in order',
  })
export type FindRequest = z.infer<typeof FindRequestSchema>

export interface FindProgress {
  stage: 'candidates' | 'ranking'
  /** Calls finished in this stage, and the stage's total. */
  done: number
  total: number
}

export interface RunOptions {
  signal?: AbortSignal
  onProgress?: (progress: FindProgress) => void
}

export interface FindResult {
  /** Validated line clips, best first. Post-processing turns them into core clips. */
  clips: LineClip[]
  usage: TokenUsage
  /** Model calls made, including repair retries (not counting transport retries). */
  calls: number
  /** Transcript windows (1 = no chunking). */
  chunks: number
  /**
   * Windows left out because the model's reply stayed unusable after the repair retry
   * (only in runs with several windows; see `maxSkippedChunks`).
   */
  skippedChunks?: number
  /** Whether a ranking pass re-scored the finalists. */
  ranked: boolean
  promptVersion: string
}

/**
 * How many windows a run may leave out before it fails. A small local model sometimes
 * botches a window's JSON twice in a row (seen with qwen3.5:4b, 2026-12-05); a long video
 * has dozens of windows, and losing all of them for one is worse than missing one stretch
 * (windows overlap by a clip's length, so only its middle is lost). Short runs (under 4
 * windows) still fail at once: they're quick to retry.
 */
export function maxSkippedChunks(chunks: number): number {
  return Math.floor(chunks / 4)
}

export type ReasoningLevel = 'provider-default' | 'none' | 'minimal' | 'low' | 'medium' | 'high'

export interface ModelFinderSettings {
  /** Estimated transcript tokens per window. */
  chunkTokens: number
  /**
   * Estimated tokens of candidate text in the ranking pass (default: `chunkTokens`). It
   * also caps how many candidates are ranked, so how many clips a long video gets.
   */
  rankingTokens?: number
  promptVersion?: string
  retry?: RetryOptions
  reasoning?: ReasoningLevel
  maxOutputTokens?: number
  /** Provider and secrets, for error classification and redaction. */
  errorContext: ErrorContext
}

/** Default clip target: about one per 3 minutes of transcript, between 3 and 20. */
export function defaultMaxClips(durationSeconds: number): number {
  return Math.min(20, Math.max(3, Math.round(durationSeconds / 180)))
}

// ─── Structured calls with salvage and one repair retry ────────────────────────

type Attempt<T> = { ok: true; value: T } | { ok: false; text: string; issue: string }

/** Running totals of a run's model calls (shared across calls). */
export interface CallState {
  usage: TokenUsage
  calls: number
  /**
   * Set once a provider refuses structured output (e.g. Ollama 0.40 answers 501
   * "structured output is unavailable" for some models). Later calls in the run then ask
   * for JSON in plain text and validate it the same way.
   */
  plainJson?: boolean
}

export function newCallState(): CallState {
  return { usage: emptyUsage(), calls: 0 }
}

/** Whether an error means "this endpoint/model can't do structured output". */
export function isStructuredOutputUnsupported(e: unknown): boolean {
  if (!APICallError.isInstance(e)) return false
  const text = `${e.message} ${e.responseBody ?? ''}`
  if (e.statusCode === 501) return true
  return (
    (e.statusCode === 400 || e.statusCode === 422) &&
    /structured output|response_format|json_schema|json mode/i.test(text)
  )
}

/** Instructions for plain-text JSON when structured output isn't available. */
export function plainJsonInstructions(base: string, schema: z.ZodType): string {
  let shape = ''
  try {
    shape = JSON.stringify(z.toJSONSchema(schema))
  } catch {
    shape = ''
  }
  return `${base}\n\nReply with ONLY one JSON object, no prose and no code fences${shape ? `, matching this JSON Schema: ${shape}` : ''}.`
}

/** What a structured call needs besides the prompt. */
export type StructuredCallSettings = Pick<
  ModelFinderSettings,
  'retry' | 'reasoning' | 'maxOutputTokens' | 'errorContext'
>

function describeIssue(error: NoObjectGeneratedError): string {
  if (error.finishReason === 'length') {
    return 'it was cut off before the JSON ended. Return fewer clips, with shorter texts.'
  }
  const cause = error.cause as { name?: string; cause?: unknown } | undefined
  const zodIssues = (
    cause?.cause as { issues?: { path: PropertyKey[]; message: string }[] } | undefined
  )?.issues
  if (zodIssues?.length) {
    const list = zodIssues
      .slice(0, 5)
      .map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`)
      .join('; ')
    return `it didn't match the required fields (${list}).`
  }
  if (cause?.name === 'AI_JSONParseError') return "it wasn't valid JSON."
  return "it wasn't the JSON object that was asked for."
}

/**
 * One structured-output call with transport retries, salvage of near-miss replies, and
 * one repair retry before failing with `invalid-output`. Shared with the eval's judge.
 */
export async function generateStructured<S extends z.ZodType, T>(args: {
  model: LanguageModel
  messages: PromptMessages
  schema: S
  /** Output name (some providers use it as the tool or schema name). */
  name: string
  /** Reads the validated output, or salvages a raw reply; `null` = unusable. */
  read: (value: unknown) => T | null
  /** The follow-up message for the repair retry. */
  repair: (issue: string) => string
  settings: StructuredCallSettings
  state: CallState
  signal?: AbortSignal | undefined
}): Promise<T> {
  const { model, messages, schema, settings, state } = args
  const plainAttempt = async (
    signal: AbortSignal,
    history?: ModelMessage[],
  ): Promise<Attempt<T>> => {
    const result = await generateText({
      model,
      instructions: plainJsonInstructions(messages.instructions, schema),
      ...(history ? { messages: history } : { prompt: messages.prompt }),
      maxRetries: 0,
      abortSignal: signal,
      ...(settings.reasoning ? { reasoning: settings.reasoning } : {}),
      ...(settings.maxOutputTokens ? { maxOutputTokens: settings.maxOutputTokens } : {}),
    })
    state.calls++
    state.usage = addUsage(state.usage, fromSdkUsage(result.usage))
    const value = args.read(extractJson(result.text))
    return value === null
      ? { ok: false, text: result.text, issue: "it wasn't the JSON object that was asked for." }
      : { ok: true, value }
  }
  const attempt = (history?: ModelMessage[]): Promise<Attempt<T>> =>
    withRetries(
      async (signal) => {
        if (state.plainJson) return plainAttempt(signal, history)
        try {
          const result = await generateText({
            model,
            instructions: messages.instructions,
            ...(history ? { messages: history } : { prompt: messages.prompt }),
            output: Output.object({ schema, name: args.name }),
            maxRetries: 0,
            abortSignal: signal,
            ...(settings.reasoning ? { reasoning: settings.reasoning } : {}),
            ...(settings.maxOutputTokens ? { maxOutputTokens: settings.maxOutputTokens } : {}),
          })
          state.calls++
          state.usage = addUsage(state.usage, fromSdkUsage(result.usage))
          let output: unknown
          try {
            output = result.output
          } catch (e) {
            if (NoOutputGeneratedError.isInstance(e)) {
              return { ok: false, text: result.text, issue: "it didn't contain the JSON object." }
            }
            throw e
          }
          const value = args.read(output)
          return value === null
            ? { ok: false, text: result.text, issue: "it didn't contain the expected list." }
            : { ok: true, value }
        } catch (e) {
          if (NoObjectGeneratedError.isInstance(e)) {
            state.calls++
            state.usage = addUsage(state.usage, fromSdkUsage(e.usage))
            return { ok: false, text: e.text ?? '', issue: describeIssue(e) }
          }
          if (isStructuredOutputUnsupported(e)) {
            state.plainJson = true
            return plainAttempt(signal, history)
          }
          throw e
        }
      },
      { ...settings.errorContext, signal: args.signal },
      settings.retry,
    )

  const first = await attempt()
  if (first.ok) return first.value
  const salvaged = args.read(extractJson(first.text))
  if (salvaged !== null) return salvaged

  // One repair retry: show the model its reply and what was wrong with it.
  const second = await attempt([
    { role: 'user', content: messages.prompt },
    { role: 'assistant', content: first.text.trim() || '(empty reply)' },
    { role: 'user', content: args.repair(first.issue) },
  ])
  if (second.ok) return second.value
  const salvaged2 = args.read(extractJson(second.text))
  if (salvaged2 !== null) return salvaged2
  throw new ClipFinderError(
    'invalid-output',
    `The model's reply couldn't be used, even after a retry: ${second.issue}`,
    { provider: settings.errorContext.provider },
  )
}

// ─── Candidate and ranking passes ───────────────────────────────────────────────

function readCandidates(value: unknown): ModelClip[] | null {
  return coerceCandidates(value)
}

function readRanking(value: unknown): RankingItem[] | null {
  return coerceRanking(value)
}

function clipSpan(lines: readonly TranscriptLine[], c: LineClip): [number, number] {
  return [lines[c.startLine]!.start, lines[c.endLine]!.end]
}

/** Merges candidates from overlapping windows: drops any that overlap a better one by > half. */
export function mergeCandidates(
  lines: readonly TranscriptLine[],
  candidates: readonly LineClip[],
): LineClip[] {
  const sorted = [...candidates].sort((a, b) => b.score - a.score || a.startLine - b.startLine)
  const kept: LineClip[] = []
  for (const c of sorted) {
    const [s, e] = clipSpan(lines, c)
    const clash = kept.some((k) => {
      const [ks, ke] = clipSpan(lines, k)
      const inter = Math.min(e, ke) - Math.max(s, ks)
      return inter > 0 && inter > 0.5 * Math.min(e - s, ke - ks)
    })
    if (!clash) kept.push(c)
  }
  return kept
}

/** Shortens text to `maxChars`, keeping the opening (hook) and the ending (payoff). */
export function squeeze(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const head = Math.floor(maxChars * 0.65)
  const tail = Math.max(0, maxChars - head - 3)
  return `${text.slice(0, head).trimEnd()} … ${text.slice(text.length - tail).trimStart()}`
}

/** Chars per estimated token, matching `estimateTokens`. */
const CHARS_PER_TOKEN = 3.5

export async function findLineClips(
  model: LanguageModel,
  request: FindRequest,
  settings: ModelFinderSettings,
  options: RunOptions = {},
): Promise<FindResult> {
  const prompts = getPromptSet(settings.promptVersion ?? PROMPT_VERSION)
  if (!prompts) {
    throw new ClipFinderError(
      'invalid-config',
      `Unknown prompt version "${settings.promptVersion}".`,
    )
  }
  const parsed = FindRequestSchema.safeParse(request)
  if (!parsed.success) {
    throw new ClipFinderError('invalid-config', 'The clip-finding request is malformed.')
  }
  const { lines, language } = parsed.data
  const state = newCallState()
  let skippedChunks = 0
  const result = (clips: LineClip[], chunks: number, ranked: boolean): FindResult => ({
    clips,
    usage: state.usage,
    calls: state.calls,
    chunks,
    ...(skippedChunks ? { skippedChunks } : {}),
    ranked,
    promptVersion: prompts.version,
  })
  if (lines.length === 0) return result([], 0, false)

  const minDuration = parsed.data.minDuration ?? DEFAULT_MIN_DURATION
  const maxDuration = Math.max(minDuration, parsed.data.maxDuration ?? DEFAULT_MAX_DURATION)
  const totalSeconds = Math.max(1, lines[lines.length - 1]!.end - lines[0]!.start)
  const maxClips = parsed.data.maxClips ?? defaultMaxClips(totalSeconds)
  const width = lineNumberWidth(lines.length)
  const chunks: Chunk[] = chunkLines(lines, {
    maxTokens: settings.chunkTokens,
    overlapSeconds: maxDuration + 10,
    width,
  })

  // Candidate pass, one call per window.
  const candidates: LineClip[] = []
  for (const [i, chunk] of chunks.entries()) {
    if (options.signal?.aborted)
      throw new ClipFinderError('cancelled', 'Clip finding was cancelled.')
    options.onProgress?.({ stage: 'candidates', done: i, total: chunks.length })
    const chunkLinesList = lines.slice(chunk.first, chunk.last + 1)
    const chunkSeconds = chunkLinesList[chunkLinesList.length - 1]!.end - chunkLinesList[0]!.start
    const chunkClips =
      chunks.length === 1
        ? maxClips
        : Math.min(15, Math.max(3, Math.ceil(((maxClips * chunkSeconds) / totalSeconds) * 1.5)))
    const messages = prompts.candidates({
      lines: chunkLinesList,
      width,
      language,
      minDuration,
      maxDuration,
      maxClips: chunkClips,
      ...(chunks.length > 1 ? { part: { index: i + 1, total: chunks.length } } : {}),
    })
    let raw: ModelClip[]
    try {
      raw = await generateStructured({
        model,
        messages,
        schema: CandidatesResponseSchema,
        name: 'clips',
        read: readCandidates,
        repair: prompts.repair,
        settings,
        state,
        signal: options.signal,
      })
    } catch (e) {
      const unusable = e instanceof ClipFinderError && e.kind === 'invalid-output'
      if (!unusable || skippedChunks >= maxSkippedChunks(chunks.length)) throw e
      skippedChunks++
      continue
    }
    candidates.push(...sanitizeClips(raw, { first: chunk.first, last: chunk.last }))
  }
  options.onProgress?.({ stage: 'candidates', done: chunks.length, total: chunks.length })

  const merged = mergeCandidates(lines, candidates)
  if (chunks.length === 1 || merged.length < 2) return result(merged, chunks.length, false)

  // Ranking pass over the finalists, so scores from different windows share one scale.
  // As many finalists as fit the ranking budget at about 400 characters each (small
  // local contexts), up to twice the target and never more than 40.
  const budgetChars = (settings.rankingTokens ?? settings.chunkTokens) * CHARS_PER_TOKEN
  const fitting = Math.max(5, Math.floor(budgetChars / 400))
  const finalists = merged.slice(0, Math.min(40, fitting, Math.max(10, maxClips * 2)))
  const perCandidate = Math.max(240, Math.floor(budgetChars / finalists.length) - 160)
  const rankingCandidates: RankingCandidate[] = finalists.map((c, id) => {
    const [start, end] = clipSpan(lines, c)
    return {
      id,
      start,
      duration: end - start,
      title: c.title,
      hook: c.hook,
      text: squeeze(linesText(lines, c.startLine, c.endLine), perCandidate),
    }
  })
  options.onProgress?.({ stage: 'ranking', done: 0, total: 1 })
  let ranking: RankingItem[]
  try {
    ranking = await generateStructured({
      model,
      messages: prompts.ranking({ candidates: rankingCandidates, language }),
      schema: RankingResponseSchema,
      name: 'ranking',
      read: readRanking,
      repair: prompts.repair,
      settings,
      state,
      signal: options.signal,
    })
  } catch (e) {
    // An unusable ranking isn't worth failing the run: keep the per-window scores.
    if (e instanceof ClipFinderError && e.kind === 'invalid-output') {
      return result(finalists, chunks.length, false)
    }
    throw e
  }
  options.onProgress?.({ stage: 'ranking', done: 1, total: 1 })

  const fractional = ranking.every((r) => r.score >= 0 && r.score <= 1)
  const scores = new Map<number, number>()
  for (const r of ranking) {
    if (r.id >= 0 && r.id < finalists.length && !scores.has(r.id)) {
      const s = fractional ? r.score * 100 : r.score
      scores.set(r.id, Math.round(Math.min(100, Math.max(0, s))))
    }
  }
  if (scores.size === 0) return result(finalists, chunks.length, false)
  const floor = Math.min(...scores.values())
  const rescored = finalists
    .map((c, id) => ({ ...c, score: scores.get(id) ?? Math.min(c.score, floor) }))
    .sort((a, b) => b.score - a.score || a.startLine - b.startLine)
  return result(rescored, chunks.length, true)
}
