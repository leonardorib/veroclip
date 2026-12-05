/**
 * `pnpm screenshots` (v0.md M0, D-024): every screen at 360, 768 and 1280 px, light and
 * dark, EN and PT-BR, saved to .artifacts/screenshots/ (git-ignored). This is how agents
 * look at the UI.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import {
  FIRST_CLIP_ID,
  LINK_FAILED_PROJECT_ID,
  PROCESSING_PROJECT_ID,
  READY_PROJECT_ID,
  seedProjects,
  VIDEO_PROJECT_ID,
} from './fixtures'
import { bridge, invoke, launchApp, navigate, REPO_ROOT } from './launch'
import { removeFakeAddon, writeFakeAddon } from './link-tools-server'

const OUT = path.join(REPO_ROOT, '.artifacts', 'screenshots')
const WIDTHS = [360, 768, 1280]
const HEIGHT = 860
const LANGUAGES = ['en', 'pt-BR'] as const
const THEMES = ['light', 'dark'] as const

const EDITOR_PATH = `/projects/${VIDEO_PROJECT_ID}/clips/${FIRST_CLIP_ID}`
/** Opens an editor tool, and a tab of its panel by position (tab names are translated). */
const tool = (id: string, tab?: number) => async (page: Page) => {
  await page.getByTestId(`tool-${id}`).click()
  if (tab !== undefined) await page.getByRole('tab').nth(tab).click()
}

/** Sends a main-process event to the window, as the app does when something changes. */
async function sendEvent(app: ElectronApplication, event: string, payload: unknown) {
  await app.evaluate(
    ({ BrowserWindow }, e) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send(`veroclip:event:${e.event}`, e.payload)
    },
    { event, payload },
  )
}

/**
 * `settle`: extra time for screens that load video (previews draw after the first frame
 * decodes). `before`: sets up files before navigating (gets the tools folder). `prepare`:
 * clicks to make after navigating (the editor's tools and tabs).
 */
const SCREENS: {
  name: string
  path: string
  seeded: boolean
  settle?: number
  before?: (toolsDir: string) => void
  prepare?: (page: Page, app: ElectronApplication) => Promise<void>
}[] = [
  { name: 'first-run', path: '/welcome', seeded: false },
  { name: 'library-empty', path: '/', seeded: false },
  // D-028: a pasted link when the link-import add-on isn't installed yet.
  {
    name: 'library-link-addon',
    path: '/',
    seeded: false,
    before: removeFakeAddon,
    prepare: async (page) => {
      await page.getByTestId('import-input').fill('https://example.com/watch?v=abc')
      await page.getByTestId('find-clips').click()
      const addon = page.getByTestId('link-tools-dialog')
      await page.getByTestId('rights-dialog').or(addon).waitFor()
      if (await page.getByTestId('rights-dialog').isVisible())
        await page.getByTestId('rights-confirm').click()
      await addon.waitFor()
    },
  },
  { name: 'library', path: '/', seeded: true },
  // D-025: the estimate under the import bar, then "only part of the video".
  {
    name: 'library-import',
    path: '/',
    seeded: true,
    settle: 300,
    prepare: async (page) => {
      await page.getByTestId('choose-file').click()
      await page.getByTestId('import-estimate').waitFor()
    },
  },
  {
    name: 'library-import-part',
    path: '/',
    seeded: true,
    settle: 300,
    prepare: async (page) => {
      await page.getByTestId('choose-file').click()
      await page.getByTestId('part-of-video').click()
    },
  },
  { name: 'processing', path: `/projects/${PROCESSING_PROJECT_ID}`, seeded: true },
  // D-025: Groq waiting on the free plan while this computer does part of the video.
  {
    name: 'processing-groq',
    path: `/projects/${PROCESSING_PROJECT_ID}`,
    seeded: true,
    prepare: async (_page, app) => {
      await sendEvent(app, 'jobs:progress', {
        projectId: PROCESSING_PROJECT_ID,
        stage: 'transcribe',
        progress: 0.46,
        etaSec: 1100,
        detail: {
          cloudSec: 3600,
          localSec: 1200,
          totalSec: 9450,
          notice: {
            kind: 'waiting',
            seconds: 600,
            at: Date.now(),
            limitAudioSec: 7200,
            freePlan: true,
          },
        },
      })
    },
  },
  // D-028: a link import a site change broke, with "Update yt-dlp and try again".
  {
    name: 'processing-link-outdated',
    path: `/projects/${LINK_FAILED_PROJECT_ID}`,
    seeded: true,
    before: writeFakeAddon,
    prepare: async (page) => {
      await page.getByTestId('link-update-retry').waitFor()
    },
  },
  { name: 'clips', path: `/projects/${READY_PROJECT_ID}`, seeded: true },
  { name: 'clips-video', path: `/projects/${VIDEO_PROJECT_ID}`, seeded: true, settle: 900 },
  { name: 'editor', path: EDITOR_PATH, seeded: true, settle: 900, prepare: tool('reframe') },
  { name: 'editor-trim', path: EDITOR_PATH, seeded: true, settle: 300, prepare: tool('trim') },
  {
    name: 'editor-captions',
    path: EDITOR_PATH,
    seeded: true,
    settle: 300,
    prepare: tool('captions', 1),
  },
  {
    name: 'editor-captions-text',
    path: EDITOR_PATH,
    seeded: true,
    settle: 300,
    prepare: tool('captions', 0),
  },
  {
    name: 'editor-captions-style',
    path: EDITOR_PATH,
    seeded: true,
    settle: 300,
    prepare: tool('captions', 2),
  },
  // The link-import add-on isn't installed here (D-028).
  {
    name: 'settings',
    path: '/settings',
    seeded: true,
    before: removeFakeAddon,
    prepare: async (page) => {
      await invoke(page, 'settings:update', { transcription: { engine: 'local' } })
    },
  },
  {
    name: 'settings-groq',
    path: '/settings',
    seeded: true,
    prepare: async (page) => {
      await invoke(page, 'settings:update', { transcription: { engine: 'groq' } })
    },
  },
  {
    name: 'settings-licenses',
    path: '/settings',
    seeded: true,
    prepare: async (page) => {
      await page.getByTestId('open-licenses').click()
      await page.getByTestId('open-notices').waitFor()
    },
  },
  // D-028: the add-on installed (a fake copy on disk; the card hears of it as after a download).
  {
    name: 'settings-link-installed',
    path: '/settings',
    seeded: true,
    before: writeFakeAddon,
    prepare: async (page, app) => {
      await invoke(page, 'settings:update', { transcription: { engine: 'local' } })
      await sendEvent(app, 'linkTools:changed', await bridge(page, 'linkTools:status'))
      await page.getByTestId('link-tools-installed').waitFor()
    },
  },
]

test.setTimeout(600_000)

for (const seeded of [false, true]) {
  test(`screenshots (${seeded ? 'with projects' : 'empty'})`, async () => {
    // Its own link-import add-on folder, so screens can show it installed or not (D-028).
    const toolsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-tools é '))
    const app = await launchApp({
      seed: seeded ? seedProjects : undefined,
      // "Choose a file" returns this fixture (the import-plan screens).
      env: {
        VEROCLIP_E2E_PICK_FILE: path.join(REPO_ROOT, 'fixtures', 'talk-en-16x9.mp4'),
        // Keep the seeded "processing" project processing (see main/index.ts).
        VEROCLIP_TEST_NO_RESUME: '1',
        VEROCLIP_TOOLS_DIR: toolsDir,
      },
    })
    try {
      const { page } = app
      await invoke(page, 'settings:update', { firstRunDone: true })
      // A full-page capture has no page scrollbar, but Playwright sizes the image from the
      // width measured with it: Windows' classic scrollbar (15 px) would cut the right edge
      // off. Without it, the page lays out at the full width, as with macOS overlay ones.
      await page.addStyleTag({ content: 'html { scrollbar-width: none; }' })
      for (const lang of LANGUAGES) {
        for (const theme of THEMES) {
          await invoke(page, 'settings:update', { uiLanguage: lang, theme })
          for (const screen of SCREENS.filter((s) => s.seeded === seeded)) {
            // Park the mouse so nothing is hovered (clip previews play on hover).
            await page.mouse.move(0, 0)
            screen.before?.(toolsDir)
            await navigate(page, screen.path)
            await screen.prepare?.(page, app.app)
            await page.mouse.move(0, 0)
            for (const width of WIDTHS) {
              await app.app.evaluate(
                ({ BrowserWindow }, size) => {
                  BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height)
                },
                { width, height: HEIGHT },
              )
              await page.waitForFunction((w) => window.innerWidth === w, width)
              await page.waitForTimeout(150 + (screen.settle ?? 0))
              const file = path.join(OUT, lang, theme, `${screen.name}-${width}.png`)
              fs.mkdirSync(path.dirname(file), { recursive: true })
              await page.screenshot({ path: file, fullPage: true, animations: 'disabled' })
            }
          }
        }
      }
    } finally {
      await app.close()
      fs.rmSync(toolsDir, { recursive: true, force: true })
    }
  })
}
