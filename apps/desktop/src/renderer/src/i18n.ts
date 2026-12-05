import {
  DEFAULT_NAMESPACE,
  resources,
  type TranslationResource,
  type UiLanguage,
} from '@veroclip/i18n'
import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation'
    resources: { translation: TranslationResource }
  }
}

export async function initI18n(language: UiLanguage): Promise<typeof i18next> {
  await i18next.use(initReactI18next).init({
    resources,
    lng: language,
    fallbackLng: 'en',
    defaultNS: DEFAULT_NAMESPACE,
    interpolation: { escapeValue: false },
    returnNull: false,
  })
  document.documentElement.lang = language
  return i18next
}

export async function setLanguage(language: UiLanguage): Promise<void> {
  await i18next.changeLanguage(language)
  document.documentElement.lang = language
}
