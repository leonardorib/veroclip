/** Minimal translation lookup for the few strings the main process shows (native dialogs). */
import { resources, type UiLanguage } from '@veroclip/i18n'

export function translate(lang: UiLanguage, key: string): string {
  const lookup = (tree: unknown): string | undefined => {
    let node: unknown = tree
    for (const part of key.split('.')) {
      if (node && typeof node === 'object' && part in node)
        node = (node as Record<string, unknown>)[part]
      else return undefined
    }
    return typeof node === 'string' ? node : undefined
  }
  return lookup(resources[lang].translation) ?? lookup(resources.en.translation) ?? key
}
