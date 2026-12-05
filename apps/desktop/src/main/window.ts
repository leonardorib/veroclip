import path from 'node:path'
import { BrowserWindow, nativeTheme, shell } from 'electron'
import { APP_ORIGIN } from './protocols'

const RENDERER_DEV_URL = process.env.ELECTRON_RENDERER_URL

/** The built renderer folder (inside app.asar when packaged). */
export function rendererDir(): string {
  return path.join(__dirname, '../renderer')
}

/** Only our own renderer may call the bridge. */
export function isTrustedRendererUrl(url: string): boolean {
  if (RENDERER_DEV_URL && url.startsWith(RENDERER_DEV_URL)) return true
  return url === APP_ORIGIN || url.startsWith(`${APP_ORIGIN}/`)
}

export function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 360,
    minHeight: 560,
    show: false,
    title: 'VeroClip',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0d0d10' : '#fafafa',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  })
  win.once('ready-to-show', () => win.show())
  // No popups or navigation away from the app; external links open in the browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedRendererUrl(url)) event.preventDefault()
  })
  if (RENDERER_DEV_URL) void win.loadURL(RENDERER_DEV_URL)
  else void win.loadURL(`${APP_ORIGIN}/index.html`)
  return win
}
