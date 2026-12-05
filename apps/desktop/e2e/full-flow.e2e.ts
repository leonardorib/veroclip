/**
 * M5 "done when": from a short fixture video to an exported clip using only the UI.
 * Needs the speech models (VEROCLIP_MODELS_DIR, e.g. after `pnpm cli models download`);
 * skipped without them. Clip finding uses the offline sample runner (no AI, no cost).
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { APP_DIR, launchApp, REPO_ROOT } from './launch'

const MODELS = process.env.VEROCLIP_MODELS_DIR
const FIXTURE = path.join(REPO_ROOT, 'fixtures', 'talk-en-16x9.mp4')
const FFPROBE = path.join(
  APP_DIR,
  'resources',
  'bin',
  `${process.platform}-${process.arch}`,
  process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe',
)

test.skip(
  !MODELS || !fs.existsSync(MODELS),
  'set VEROCLIP_MODELS_DIR to a folder with the speech models',
)
test.setTimeout(300_000)

/** First run, then the fixture through the library's "Find clips", up to the clips page. */
async function processFixture(page: Page): Promise<void> {
  for (let i = 0; i < 3; i++) await page.getByTestId('first-run-next').click()
  await page.getByTestId('first-run-finish').click()
  // Library: choose the file, set English, find clips.
  await page.getByRole('button', { name: 'Choose a file' }).click()
  await expect(page.getByText('talk-en-16x9.mp4')).toBeVisible()
  await page.getByTestId('video-language').click()
  await page.getByRole('option', { name: 'English' }).click()
  await page.getByTestId('find-clips').click()
  // Processing, then the clips page.
  await expect(page.getByTestId('screen-processing')).toBeVisible()
  await expect(page.getByTestId('screen-clips')).toBeVisible({ timeout: 240_000 })
}

test('import a fixture video, process it, and export a clip, through the UI only', async () => {
  const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip exports é '))
  const app = await launchApp({
    osLocale: 'en-US',
    env: {
      VEROCLIP_MODELS_DIR: MODELS!,
      VEROCLIP_SAMPLE_AI: '1',
      VEROCLIP_E2E_PICK_FILE: FIXTURE,
      VEROCLIP_E2E_PICK_FOLDER: exportDir,
    },
  })
  try {
    const { page } = app
    await processFixture(page)
    // Every clip was framed automatically: none ran out of time or failed here.
    await expect(page.getByTestId('clip-row').first()).toBeVisible()
    await expect(page.getByTestId('framing-notice')).toHaveCount(0)
    const rows = page.getByTestId('clip-row')
    expect(await rows.count()).toBeGreaterThan(0)
    // Export the first clip in 9:16 at 720p.
    await rows.first().getByTestId('clip-export').click()
    await expect(page.getByTestId('export-dialog')).toBeVisible()
    await page.getByRole('button', { name: 'Choose folder' }).click()
    await page.getByRole('radio', { name: 'Standard (720p)' }).click()
    await page.getByTestId('export-start').click()
    await expect(page.getByTestId('export-close')).toBeVisible({ timeout: 120_000 })
    const files = fs.readdirSync(exportDir).filter((f) => f.endsWith('.mp4'))
    expect(files).toHaveLength(1)
    const probe = JSON.parse(
      execFileSync(
        FFPROBE,
        [
          '-v',
          'error',
          '-print_format',
          'json',
          '-show_streams',
          '-show_format',
          path.join(exportDir, files[0]!),
        ],
        {
          encoding: 'utf8',
        },
      ),
    ) as {
      streams: { codec_type: string; codec_name: string; width?: number; height?: number }[]
      format: { duration: string }
    }
    const video = probe.streams.find((s) => s.codec_type === 'video')!
    expect(video.codec_name).toBe('h264')
    expect([video.width, video.height]).toEqual([720, 1280])
    expect(probe.streams.some((s) => s.codec_type === 'audio' && s.codec_name === 'aac')).toBe(true)
    expect(Number(probe.format.duration)).toBeGreaterThan(10)
  } finally {
    await app.close()
    fs.rmSync(exportDir, { recursive: true, force: true })
  }
})

test('when finding faces is too slow here, the clips still open and say why', async () => {
  const app = await launchApp({
    osLocale: 'en-US',
    env: {
      VEROCLIP_MODELS_DIR: MODELS!,
      VEROCLIP_SAMPLE_AI: '1',
      VEROCLIP_E2E_PICK_FILE: FIXTURE,
      // A 1 ms limit per clip: every clip runs out of time.
      VEROCLIP_FACE_BUDGET_MS: '1',
    },
  })
  try {
    const { page } = app
    await processFixture(page)
    await expect(page.getByTestId('clip-row').first()).toBeVisible()
    const notice = page.getByTestId('framing-notice')
    await expect(notice).toHaveAttribute('data-reason', 'tooSlow')
    await expect(notice).toContainText('took too long on this computer')
  } finally {
    await app.close()
  }
})
