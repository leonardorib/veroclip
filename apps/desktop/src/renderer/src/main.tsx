import '@fontsource-variable/inter'
import './styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { initI18n } from './i18n'
import { logToMain } from './lib/api'
import { useApp } from './lib/stores'

window.addEventListener('error', (e) => logToMain('error', `renderer error: ${e.message}`))
window.addEventListener('unhandledrejection', (e) =>
  logToMain('error', `renderer rejection: ${String(e.reason)}`),
)

async function boot(): Promise<void> {
  await useApp.getState().load()
  const info = useApp.getState().info!
  await initI18n(info.uiLanguage)
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

void boot()
