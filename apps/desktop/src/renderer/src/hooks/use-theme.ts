import { useSyncExternalStore } from 'react'
import { create } from 'zustand'

/**
 * A screen that ignores the OS theme (the editor is always dark). Set while it's mounted,
 * so menus, dialogs and toasts it opens (portalled to <body>) are dark too.
 */
export const useForcedTheme = create<{ forced: 'light' | 'dark' | null }>(() => ({ forced: null }))

/**
 * The library, clips and settings screens follow the OS theme (design.md). The main
 * process sets `nativeTheme.themeSource` from the user's setting, so the media query
 * already reflects a forced light or dark choice.
 */
const query = () => window.matchMedia('(prefers-color-scheme: dark)')

function subscribe(cb: () => void): () => void {
  const mq = query()
  mq.addEventListener('change', cb)
  return () => mq.removeEventListener('change', cb)
}

export function useResolvedTheme(): 'light' | 'dark' {
  return useSyncExternalStore(subscribe, () => (query().matches ? 'dark' : 'light'))
}

export function applyThemeClass(theme: 'light' | 'dark'): void {
  document.documentElement.classList.toggle('dark', theme === 'dark')
  document.documentElement.style.colorScheme = theme
}
