/**
 * EN and PT-BR strings (D-006). English is the source language; every key must exist
 * in both files (a test enforces it). Shared by the app now, and by the website and
 * emails in v1.
 */
import en from './locales/en.json'
import ptBR from './locales/pt-BR.json'

export const UI_LANGUAGES = ['en', 'pt-BR'] as const
export type UiLanguage = (typeof UI_LANGUAGES)[number]

export const DEFAULT_NAMESPACE = 'translation'

export const resources = {
  en: { translation: en },
  'pt-BR': { translation: ptBR },
} as const

export type TranslationResource = typeof en

/**
 * Picks the UI language from an OS locale (D-006): Portuguese → PT-BR, anything else
 * → English. Accepts BCP 47 tags such as `pt-BR`, `pt_PT` or `en-US`.
 */
export function pickUiLanguage(locale: string | null | undefined): UiLanguage {
  if (!locale) return 'en'
  const tag = locale.toLowerCase().replace('_', '-')
  return tag === 'pt' || tag.startsWith('pt-') ? 'pt-BR' : 'en'
}

export function isUiLanguage(value: unknown): value is UiLanguage {
  return typeof value === 'string' && (UI_LANGUAGES as readonly string[]).includes(value)
}

/**
 * Languages a video can be in. `local` means Parakeet v3 transcribes it on this
 * computer (D-021); the rest would need a cloud speech-to-text key, which v0 doesn't
 * have, so they're listed but disabled.
 */
export const VIDEO_LANGUAGES = [
  { code: 'en', local: true },
  { code: 'pt', local: true },
  { code: 'es', local: true },
  { code: 'fr', local: true },
  { code: 'de', local: true },
  { code: 'it', local: true },
] as const
export type VideoLanguage = (typeof VIDEO_LANGUAGES)[number]['code']
