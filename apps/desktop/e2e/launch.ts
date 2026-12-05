import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from '@playwright/test'
import { type ElectronApplication, _electron as electron, type Page } from 'playwright'

export const APP_DIR = path.resolve(import.meta.dirname, '..')
export const REPO_ROOT = path.resolve(APP_DIR, '../..')

export interface Launched {
  app: ElectronApplication
  page: Page
  dataDir: string
  close(): Promise<void>
}

/** Starts the built app (out/) with an isolated data folder. */
export async function launchApp(
  options: {
    osLocale?: string
    seed?: (dataDir: string) => void
    env?: Record<string, string>
  } = {},
): Promise<Launched> {
  // A path with an accent and a space, like `C:\Users\João\Área de Trabalho` (CLAUDE.md).
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-é2e '))
  options.seed?.(dataDir)
  const app = await electron.launch({
    args: [APP_DIR],
    env: {
      ...process.env,
      VEROCLIP_TEST: '1',
      VEROCLIP_DATA_DIR: dataDir,
      VEROCLIP_OS_LOCALE: options.osLocale ?? 'en-US',
      VEROCLIP_DIAGNOSTICS_DIR: dataDir,
      ...options.env,
    },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  // Playwright emulates a light color scheme by default; let the app's real theme
  // (nativeTheme, driven by settings) show through.
  await page.emulateMedia({ colorScheme: null })
  return {
    app,
    page,
    dataDir,
    async close() {
      await app.close()
      keepAppLog(dataDir)
      fs.rmSync(dataDir, { recursive: true, force: true })
    },
  }
}

/**
 * Copies the app's log into the test's output folder before the data folder goes.
 * Playwright keeps that folder only when the test fails (preserveOutput), and CI uploads
 * it, so a failure there shows which stage stopped and why.
 */
function keepAppLog(dataDir: string): void {
  const log = path.join(dataDir, 'Logs', 'main.log')
  if (!fs.existsSync(log)) return
  try {
    const info = test.info()
    let out = info.outputPath('app-main.log')
    for (let n = 2; fs.existsSync(out); n++) out = info.outputPath(`app-main-${n}.log`)
    fs.copyFileSync(log, out)
  } catch {
    // Not inside a test, or the copy failed: the log only helps debugging.
  }
}

export async function invoke(page: Page, channel: string, input?: unknown): Promise<unknown> {
  return page.evaluate(([c, i]) => window.veroclip.invoke(c as string, i), [
    channel,
    input,
  ] as const)
}

/** Calls a bridge channel and returns its value (throws on an error envelope). */
export async function bridge<T>(page: Page, channel: string, input?: unknown): Promise<T> {
  const envelope = (await invoke(page, channel, input)) as
    | { ok: true; value: T }
    | { ok: false; error: { code: string; detail?: string } }
  if (!envelope.ok)
    throw new Error(`${channel}: ${envelope.error.code} ${envelope.error.detail ?? ''}`)
  return envelope.value
}

export async function navigate(page: Page, to: string): Promise<void> {
  await page.waitForFunction(() => !!window.__veroclipTest)
  await page.evaluate((p) => window.__veroclipTest!.navigate(p), to)
}
