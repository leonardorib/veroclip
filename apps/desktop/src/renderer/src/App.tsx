import { RouterProvider } from '@tanstack/react-router'
import { pickUiLanguage } from '@veroclip/i18n'
import { useEffect, useState } from 'react'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { applyThemeClass, useForcedTheme, useResolvedTheme } from '@/hooks/use-theme'
import { setLanguage } from './i18n'
import { useApp } from './lib/stores'
import { createAppRouter } from './router'

declare global {
  interface Window {
    /** Test-only hooks (VEROCLIP_TEST=1): used by Playwright to reach every screen. */
    __veroclipTest?: { navigate(path: string): Promise<void> }
  }
}

export function App() {
  const settings = useApp((s) => s.settings)
  const info = useApp((s) => s.info)
  const osTheme = useResolvedTheme()
  const forced = useForcedTheme((s) => s.forced)
  const theme = forced ?? osTheme
  // Created once: the first screen depends on the settings at startup only.
  const [router] = useState(() => createAppRouter(settings?.firstRunDone ? '/' : '/welcome'))

  useEffect(() => applyThemeClass(theme), [theme])

  const uiSetting = settings?.uiLanguage
  const osLocale = info?.osLocale
  useEffect(() => {
    if (!uiSetting || osLocale === undefined) return
    void setLanguage(uiSetting === 'system' ? pickUiLanguage(osLocale) : uiSetting)
  }, [uiSetting, osLocale])

  useEffect(() => {
    if (!info?.isTest) return
    window.__veroclipTest = {
      navigate: async (path: string) => {
        await router.navigate({ to: path as '/' })
      },
    }
  }, [info?.isTest, router])

  return (
    <TooltipProvider>
      <RouterProvider router={router} />
      <Toaster position="bottom-center" />
    </TooltipProvider>
  )
}
