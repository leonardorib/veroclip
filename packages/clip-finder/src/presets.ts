/**
 * Suggested models (D-018). Suggestions only: model settings stay free-form, and the app
 * must keep working when a provider retires a model (PLAN.md §4).
 *
 * Status: every preset is PENDING THE EVAL. These are candidates picked from each
 * provider's lineup on 2026-11-08; the eval (`pnpm eval`) chooses the final ones, with
 * scores and cost per video. Prices are US dollars per million tokens, standard tier.
 *
 * Sources (checked 2026-11-08):
 * - OpenAI: developers.openai.com/api/docs/models/gpt-6.1-sol, …/gpt-6-luna, …/pricing,
 *   …/deprecations
 * - Anthropic: platform.claude.com/docs/en/about-claude/models/overview, …/pricing,
 *   …/model-deprecations
 * - Google: aistudio.google.com/docs/models/gemini-3.8-flash, …/gemini-3.5-flash-lite,
 *   …/pricing
 * - OpenRouter IDs: openrouter.ai/<vendor>/<model>
 * - Ollama: ollama.com/library/qwen3.5, docs.ollama.com/context-length
 */
import type { ProviderId } from './providers'
import type { TokenPricing } from './usage'

export type PresetTier = 'recommended' | 'budget' | 'local'

export interface ModelPreset {
  provider: ProviderId
  tier: PresetTier
  /** Model ID as passed to the provider's API. */
  model: string
  /** The same model through OpenRouter, when available. */
  openRouterModel?: string
  pricing?: TokenPricing
  contextTokens?: number
  /** `pending-eval` until the eval has scored it (D-018). */
  status: 'pending-eval' | 'chosen-by-eval'
  /** When the facts here were last checked. */
  checked: string
  notes?: string
}

export const MODEL_PRESETS: readonly ModelPreset[] = [
  {
    provider: 'openai',
    tier: 'recommended',
    model: 'gpt-6.1-sol',
    openRouterModel: 'openai/gpt-6.1-sol',
    pricing: { inputPerMTok: 2, outputPerMTok: 10, cachedInputPerMTok: 0.1 },
    contextTokens: 1_050_000,
    status: 'pending-eval',
    checked: '2026-11-08',
    notes: 'gpt-6.1-terra ($1 / $5) is a cheaper alternative worth running through the eval.',
  },
  {
    provider: 'openai',
    tier: 'budget',
    model: 'gpt-6-luna',
    openRouterModel: 'openai/gpt-6-luna',
    pricing: { inputPerMTok: 0.1, outputPerMTok: 0.5, cachedInputPerMTok: 0.01 },
    contextTokens: 1_050_000,
    status: 'pending-eval',
    checked: '2026-11-08',
    notes: 'Default reasoning effort is medium; evaluate with reasoning "low" to cut cost.',
  },
  {
    provider: 'anthropic',
    tier: 'recommended',
    model: 'claude-sonnet-5-5',
    openRouterModel: 'anthropic/claude-sonnet-5.5',
    pricing: { inputPerMTok: 2, outputPerMTok: 10, cachedInputPerMTok: 0.1 },
    contextTokens: 1_000_000,
    status: 'pending-eval',
    checked: '2026-11-08',
  },
  {
    provider: 'anthropic',
    tier: 'budget',
    model: 'claude-haiku-5-5',
    openRouterModel: 'anthropic/claude-haiku-5.5',
    pricing: { inputPerMTok: 0.1, outputPerMTok: 0.5, cachedInputPerMTok: 0.01 },
    contextTokens: 1_000_000,
    status: 'pending-eval',
    checked: '2026-11-08',
    notes:
      'Price shown is for prompts up to 100K tokens ($0.50 / $2.50 above); chunks stay far below.',
  },
  {
    provider: 'google',
    tier: 'recommended',
    model: 'gemini-3.8-flash',
    openRouterModel: 'google/gemini-3.8-flash',
    pricing: { inputPerMTok: 0.75, outputPerMTok: 3.75, cachedInputPerMTok: 0.075 },
    contextTokens: 1_048_576,
    status: 'pending-eval',
    checked: '2026-11-08',
    notes: 'Price rises to $1.50 / $7.50 on 2027-01-01.',
  },
  {
    provider: 'google',
    tier: 'budget',
    model: 'gemini-3.5-flash-lite',
    openRouterModel: 'google/gemini-3.5-flash-lite',
    pricing: { inputPerMTok: 0.3, outputPerMTok: 2.5, cachedInputPerMTok: 0.03 },
    contextTokens: 1_048_576,
    status: 'pending-eval',
    checked: '2026-11-08',
  },
  {
    // D-034: the suggestion runs on the 8 GB target laptop.
    provider: 'ollama',
    tier: 'local',
    model: 'qwen3.5:4b',
    status: 'pending-eval',
    checked: '2026-12-05',
    notes:
      'Runs on the 8 GB target laptop (a 4 GB download). Its clips are weaker than the cloud ' +
      "presets' (3-video eval, research/local-clip-finding.md). Bigger models, such as " +
      'qwen3.5:27b (about 17 GB), do better on machines with the memory for them: type their ID.',
  },
]

export function presetsFor(provider: ProviderId): ModelPreset[] {
  return MODEL_PRESETS.filter((p) => p.provider === provider)
}

export function findPreset(provider: ProviderId, tier: PresetTier): ModelPreset | undefined {
  return MODEL_PRESETS.find((p) => p.provider === provider && p.tier === tier)
}

/**
 * The model the app uses when the user leaves the model empty: the provider's recommended
 * preset, or Ollama's local one. Undefined when there's none (OpenRouter, custom
 * endpoints): then the user has to type one.
 */
export function defaultModelFor(provider: ProviderId): string | undefined {
  return findPreset(provider, provider === 'ollama' ? 'local' : 'recommended')?.model
}

/** The provider a suggested model ID belongs to (its preset, or OpenRouter's ID for it). */
export function providerOfPresetModel(model: string): ProviderId | undefined {
  const id = model.trim()
  const own = MODEL_PRESETS.find((p) => p.model === id)
  if (own) return own.provider
  return MODEL_PRESETS.some((p) => p.openRouterModel === id) ? 'openrouter' : undefined
}

/** Pricing for a model ID (any provider; OpenRouter IDs included), when it's a preset. */
export function pricingFor(provider: ProviderId, model: string): TokenPricing | undefined {
  const id = model.trim()
  return MODEL_PRESETS.find(
    (p) =>
      (p.provider === provider && p.model === id) ||
      (provider === 'openrouter' && p.openRouterModel === id),
  )?.pricing
}
