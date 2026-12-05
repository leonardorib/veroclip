/**
 * Model configuration → an AI SDK language model, for the direct runner.
 *
 * Keys and base URLs are always passed in by the caller (the app reads keys from its
 * key store; the eval from `.env.local`). This module never reads environment variables:
 * it always hands the providers an explicit key and base URL, because the official
 * providers would otherwise fall back to `OPENAI_API_KEY`, `OPENAI_BASE_URL` and so on.
 */
import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogle } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { LanguageModel } from 'ai'
import { z } from 'zod'
import { ClipFinderError } from './errors'

export const PROVIDER_IDS = [
  'openai',
  'anthropic',
  'google',
  'openrouter',
  'ollama',
  'openai-compatible',
] as const
export type ProviderId = (typeof PROVIDER_IDS)[number]

export const ModelConfigSchema = z.object({
  provider: z.enum(PROVIDER_IDS),
  /** Free-form model ID; presets are suggestions only (PLAN.md §4). */
  model: z.string(),
  apiKey: z.string().optional(),
  /** Overrides the provider's API base URL (required for `openai-compatible`). */
  baseUrl: z.string().optional(),
})
export type ModelConfig = z.infer<typeof ModelConfigSchema>

export const DEFAULT_BASE_URLS: Readonly<Record<ProviderId, string | undefined>> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  openrouter: 'https://openrouter.ai/api/v1',
  ollama: 'http://localhost:11434/v1',
  'openai-compatible': undefined,
}

/** Providers that can't work without an API key. */
export function providerNeedsKey(provider: ProviderId): boolean {
  return provider !== 'ollama' && provider !== 'openai-compatible'
}

/** The base URL a config will use (its own, or the provider's default). */
export function resolveBaseUrl(
  config: Pick<ModelConfig, 'provider' | 'baseUrl'>,
): string | undefined {
  const own = config.baseUrl?.trim()
  return own ? own.replace(/\/+$/, '') : DEFAULT_BASE_URLS[config.provider]
}

function validUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Validates a config and normalizes it (trimmed model and key, resolved base URL).
 * Throws `ClipFinderError` (`invalid-config` or `missing-key`).
 */
export function normalizeConfig(
  input: ModelConfig,
  options: { requireKey?: boolean } = {},
): Required<Pick<ModelConfig, 'provider' | 'model'>> & {
  apiKey: string | undefined
  baseUrl: string
} {
  const parsed = ModelConfigSchema.safeParse(input)
  if (!parsed.success) {
    throw new ClipFinderError('invalid-config', 'The AI model settings are incomplete.')
  }
  const { provider } = parsed.data
  const model = parsed.data.model.trim()
  const apiKey = parsed.data.apiKey?.trim() || undefined
  if (!model) {
    throw new ClipFinderError('invalid-config', 'No model was chosen.', { provider })
  }
  const baseUrl = resolveBaseUrl(parsed.data)
  if (!baseUrl) {
    throw new ClipFinderError('invalid-config', 'A custom endpoint needs a base URL.', { provider })
  }
  if (!validUrl(baseUrl)) {
    throw new ClipFinderError('invalid-config', 'The base URL is not a valid http(s) URL.', {
      provider,
    })
  }
  if ((options.requireKey ?? true) && providerNeedsKey(provider) && !apiKey) {
    throw new ClipFinderError('missing-key', `No API key for ${provider}.`, { provider })
  }
  return { provider, model, apiKey, baseUrl }
}

/** A `fetch` the AI SDK providers accept (the app passes one for slow local servers). */
export type FetchFunction = NonNullable<Parameters<typeof createOpenAICompatible>[0]['fetch']>

/** Creates the AI SDK model for a config. Throws `ClipFinderError` on a bad config. */
export function createLanguageModel(
  config: ModelConfig,
  options: { fetch?: FetchFunction } = {},
): LanguageModel {
  const { provider, model, apiKey, baseUrl } = normalizeConfig(config)
  const transport = options.fetch ? { fetch: options.fetch } : {}
  switch (provider) {
    case 'openai':
      return createOpenAI({ apiKey: apiKey!, baseURL: baseUrl, ...transport })(model)
    case 'anthropic':
      return createAnthropic({ apiKey: apiKey!, baseURL: baseUrl, ...transport })(model)
    case 'google':
      return createGoogle({ apiKey: apiKey!, baseURL: baseUrl, ...transport })(model)
    case 'openrouter':
      return createOpenAICompatible({
        name: 'openrouter',
        baseURL: baseUrl,
        apiKey: apiKey!,
        supportsStructuredOutputs: true,
        headers: { 'X-Title': 'VeroClip' },
        ...transport,
      })(model)
    case 'ollama':
      return createOpenAICompatible({
        name: 'ollama',
        baseURL: baseUrl,
        // Ollama ignores the key, but some proxies in front of it check one.
        ...(apiKey ? { apiKey } : {}),
        supportsStructuredOutputs: true,
        ...transport,
      })(model)
    case 'openai-compatible':
      // Unknown servers: ask for JSON mode only; the prompt describes the shape.
      return createOpenAICompatible({
        name: 'openai-compatible',
        baseURL: baseUrl,
        ...(apiKey ? { apiKey } : {}),
        supportsStructuredOutputs: false,
        ...transport,
      })(model)
  }
}
