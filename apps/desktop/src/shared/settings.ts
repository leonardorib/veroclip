import { z } from 'zod'

export const AI_PROVIDERS = [
  'openai',
  'anthropic',
  'google',
  'openrouter',
  'ollama',
  'openai-compatible',
] as const

/** Where transcription runs (D-025): this computer, or Groq with the user's key. */
export const TRANSCRIPTION_ENGINES = ['local', 'groq'] as const
export type TranscriptionEngineId = (typeof TRANSCRIPTION_ENGINES)[number]

export const SettingsSchema = z.object({
  uiLanguage: z.enum(['system', 'en', 'pt-BR']).default('system'),
  theme: z.enum(['system', 'light', 'dark']).default('system'),
  /** The last video language used at import (D-021). Null until the first import. */
  defaultVideoLanguage: z.string().nullable().default(null),
  ai: z
    .object({
      provider: z.enum(AI_PROVIDERS).default('openai'),
      /**
       * Model ID per provider, free-form (PLAN.md §4); presets are only suggestions. Kept
       * per provider so switching back restores it. Missing or empty: the provider's
       * default (`defaultModelFor`).
       */
      models: z.partialRecord(z.enum(AI_PROVIDERS), z.string()).default({}),
      /**
       * Custom API base URL per provider (Ollama has `ollamaAddress`). Per provider so a key
       * never goes to a URL that was typed for another provider.
       */
      baseUrls: z.partialRecord(z.enum(AI_PROVIDERS), z.string()).default({}),
      ollamaAddress: z.string().default('http://localhost:11434'),
    })
    .prefault({}),
  /** Cloud transcription (D-025). The Groq key itself lives in the key store (secrets.ts). */
  transcription: z
    .object({
      engine: z.enum(TRANSCRIPTION_ENGINES).default('local'),
      /** Groq's allowance as last seen in its headers (research/cloud-transcription.md). */
      groqQuota: z
        .object({
          limitAudioSec: z.number().nonnegative(),
          remainingAudioSec: z.number().nonnegative(),
          at: z.number().nonnegative(),
        })
        .nullable()
        .default(null),
      /** Groq's hourly limit is at or under the free plan's (null until seen). */
      groqFreePlan: z.boolean().nullable().default(null),
      /** Seconds of local work per second of audio on this machine (null until measured). */
      localRtf: z.number().positive().nullable().default(null),
      /** Audio seconds Groq billed this month (counted by the app; an estimate). */
      groqUsage: z
        .object({ month: z.string(), seconds: z.number().nonnegative() })
        .nullable()
        .default(null),
    })
    .prefault({}),
  exportFolder: z.string().nullable().default(null),
  exportQuality: z.enum(['high', 'standard']).default('high'),
  firstRunDone: z.boolean().default(false),
  /** The user confirmed once that they have the rights to videos they import from links (D-015). */
  linkRightsConfirmed: z.boolean().default(false),
  /** Random ID for diagnostics exports (D-017); not tied to the user or the machine. */
  installId: z.string().default(''),
})
export type Settings = z.infer<typeof SettingsSchema>

/**
 * A partial update. Nested `ai` fields may be updated one at a time. From the renderer,
 * only the transcription engine can change; the rest of `transcription` is the app's own
 * record (main: settings-store `recordTranscription`).
 *
 * No defaults here: zod applies a field's default even inside `.partial()`, so a patch
 * like `{ theme: 'dark' }` used to come out with every other field reset to its default
 * (export folder cleared, first run undone…). Each field is optional and default-free.
 */
const S = SettingsSchema.shape
const AI = S.ai.unwrap().shape
export const SettingsPatchSchema = z.object({
  uiLanguage: S.uiLanguage.unwrap().optional(),
  theme: S.theme.unwrap().optional(),
  defaultVideoLanguage: S.defaultVideoLanguage.unwrap().optional(),
  exportFolder: S.exportFolder.unwrap().optional(),
  exportQuality: S.exportQuality.unwrap().optional(),
  firstRunDone: S.firstRunDone.unwrap().optional(),
  linkRightsConfirmed: S.linkRightsConfirmed.unwrap().optional(),
  ai: z
    .object({
      provider: AI.provider.unwrap().optional(),
      /** Merged into the stored map: `{ models: { ollama: 'x' } }` leaves the others alone. */
      models: AI.models.unwrap().optional(),
      baseUrls: AI.baseUrls.unwrap().optional(),
      ollamaAddress: AI.ollamaAddress.unwrap().optional(),
    })
    .optional(),
  transcription: z.object({ engine: z.enum(TRANSCRIPTION_ENGINES).optional() }).optional(),
})
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>

/** The model typed for a provider (default: the selected one); '' means its default model. */
export function modelOf(ai: Settings['ai'], provider = ai.provider): string {
  return ai.models[provider] ?? ''
}

/** The custom base URL typed for a provider (default: the selected one); never for Ollama. */
export function baseUrlOf(ai: Settings['ai'], provider = ai.provider): string {
  return provider === 'ollama' ? '' : (ai.baseUrls[provider] ?? '')
}
