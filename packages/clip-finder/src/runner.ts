/**
 * The clip-finder runner seam (v0.md §3): numbered transcript lines in, a validated clip
 * list (in line terms) out.
 *
 * `createDirectRunner` calls the provider directly with the user's key or Ollama. Another
 * runner (a different transport, a test double) only has to take the same `FindRequest`
 * and return the same `FindResult`.
 *
 * Post-processing (`postProcess`) always runs locally afterwards, whichever runner was
 * used.
 */
import type { LanguageModel } from 'ai'
import {
  type FindRequest,
  type FindResult,
  findLineClips,
  type ReasoningLevel,
  type RunOptions,
} from './finder'
import { PROMPT_VERSION } from './prompt'
import {
  createLanguageModel,
  type FetchFunction,
  type ModelConfig,
  normalizeConfig,
  type ProviderId,
} from './providers'
import { DEFAULT_TIMEOUT_MS, type RetryOptions } from './retry'

export interface RunnerInfo {
  provider: string
  model: string
  promptVersion: string
}

export interface ClipFinderRunner {
  /** Who runs the finder; recorded in the clips file (`finder`). */
  readonly info: RunnerInfo
  /** Throws `ClipFinderError` on failure. */
  find(request: FindRequest, options?: RunOptions): Promise<FindResult>
}

/**
 * Estimated transcript tokens per window, per provider. Cloud models take about an hour
 * of speech in one call; Ollama's default context on an 8 GB laptop is 4,096 tokens
 * (docs.ollama.com/context-length, checked 2026-11-08), and its OpenAI-compatible API
 * can't raise it per request, so its windows are small.
 *
 * Ollama's window has to fit with the reply, and the repair retry too (prompt, the bad
 * reply, the repair message, a new reply). Measured with qwen3.5:4b on a Portuguese
 * transcript (2026-12-05): the instructions take about 1,400 tokens in plain-JSON mode,
 * transcript lines cost about 1.43 times `estimateTokens`, and a reply about 450 tokens.
 * At 1,800 a window's prompt reached 3,993 tokens and its repair 4,412, over the context.
 * At 1,200: 1,400 + 1,720 + 450 + 50 + 450 ≈ 4,070.
 */
export const DEFAULT_CHUNK_TOKENS: Readonly<Record<ProviderId, number>> = {
  openai: 32_000,
  anthropic: 32_000,
  google: 32_000,
  openrouter: 32_000,
  ollama: 1_200,
  'openai-compatible': 6_000,
}

/**
 * Estimated tokens of candidate text in the ranking pass, where it differs from the
 * window budget. The ranking prompt is short (about 560 tokens of instructions) and its
 * reply tiny (about 13 tokens per candidate), so Ollama's ranking can take more than a
 * window: 2,200 ranks up to 19 candidates in about 3,400 tokens, 3,950 with a repair
 * (measured 2026-12-05 with qwen3.5:4b). At the window budget (1,200) only 10 fit, which
 * capped a long video at 10 clips.
 */
export const DEFAULT_RANKING_TOKENS: Readonly<Partial<Record<ProviderId, number>>> = {
  ollama: 2_200,
}

/** Local models are slow on modest hardware; give each call more time. */
export const DEFAULT_CALL_TIMEOUT_MS: Readonly<Record<ProviderId, number>> = {
  openai: DEFAULT_TIMEOUT_MS,
  anthropic: DEFAULT_TIMEOUT_MS,
  google: DEFAULT_TIMEOUT_MS,
  openrouter: DEFAULT_TIMEOUT_MS,
  ollama: 600_000,
  'openai-compatible': 600_000,
}

/**
 * Providers whose calls may run for minutes: local models, and other OpenAI-compatible
 * servers, often local too. A timed-out call isn't retried (it ran 10 minutes and won't be
 * faster the next time), and the app gives them a fetch without Node's 5-minute limit on
 * waiting for an answer.
 */
export function hasLongCalls(provider: ProviderId): boolean {
  return DEFAULT_CALL_TIMEOUT_MS[provider] > DEFAULT_TIMEOUT_MS
}

/**
 * Reasoning effort when the caller doesn't set one. Local thinking models (Qwen 3.5 on
 * Ollama) otherwise think for minutes per call: `qwen3.5:4b` on an M5 ran past 5 minutes
 * on one transcript window. Ollama's OpenAI-compatible API turns thinking off with
 * `reasoning_effort: "none"` and ignores a top-level `think: false` (checked with Ollama
 * 0.40.15, 2026-12-05).
 */
export const DEFAULT_REASONING: Readonly<Partial<Record<ProviderId, ReasoningLevel>>> = {
  ollama: 'none',
}

export interface DirectRunnerSettings {
  /** Estimated transcript tokens per window (default per provider). */
  chunkTokens?: number
  /** Estimated candidate tokens in the ranking pass (default per provider, else `chunkTokens`). */
  rankingTokens?: number
  /** Prompt version (default `PROMPT_VERSION`). */
  promptVersion?: string
  retry?: RetryOptions
  /** Reasoning effort, for models that think (default: `DEFAULT_REASONING`, else the provider's). */
  reasoning?: ReasoningLevel
  maxOutputTokens?: number
  /** Use this AI SDK model instead of building one from the config (tests, dry runs). */
  languageModel?: LanguageModel
  /** The fetch the provider uses (default: the global one). */
  fetch?: FetchFunction
}

/**
 * The v0 runner: calls the provider directly. Validates the config up front and throws
 * `ClipFinderError` (`missing-key`, `invalid-config`) right away.
 */
export function createDirectRunner(
  config: ModelConfig,
  settings: DirectRunnerSettings = {},
): ClipFinderRunner {
  const normalized = normalizeConfig(config, { requireKey: !settings.languageModel })
  const model =
    settings.languageModel ??
    createLanguageModel(config, settings.fetch ? { fetch: settings.fetch } : {})
  const promptVersion = settings.promptVersion ?? PROMPT_VERSION
  const chunkTokens = settings.chunkTokens ?? DEFAULT_CHUNK_TOKENS[normalized.provider]
  const retry: RetryOptions = {
    timeoutMs: DEFAULT_CALL_TIMEOUT_MS[normalized.provider],
    retryTimeouts: !hasLongCalls(normalized.provider),
    ...settings.retry,
  }
  const reasoning = settings.reasoning ?? DEFAULT_REASONING[normalized.provider]
  const rankingTokens =
    settings.rankingTokens ??
    (settings.chunkTokens === undefined ? DEFAULT_RANKING_TOKENS[normalized.provider] : undefined)
  return {
    info: { provider: normalized.provider, model: normalized.model, promptVersion },
    find: (request, options) =>
      findLineClips(
        model,
        request,
        {
          chunkTokens,
          ...(rankingTokens ? { rankingTokens } : {}),
          promptVersion,
          retry,
          ...(reasoning ? { reasoning } : {}),
          ...(settings.maxOutputTokens ? { maxOutputTokens: settings.maxOutputTokens } : {}),
          errorContext: {
            provider: normalized.provider,
            baseUrl: normalized.baseUrl,
            secrets: [normalized.apiKey],
          },
        },
        options,
      ),
  }
}
