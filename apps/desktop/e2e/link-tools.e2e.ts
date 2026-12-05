/**
 * The link-import add-on (D-028), against a local fake of GitHub's releases: offered from the
 * Library when a link needs it, managed in Settings → Link import, and failures that show
 * what happened with a way to try again.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { bridge, invoke, type Launched, launchApp, navigate } from './launch'
import { PINNED_DENO, PINNED_YTDLP, startToolsServer, type ToolsServer } from './link-tools-server'

const POSIX = process.platform !== 'win32'
const LINK = 'https://example.com/watch?v=abc'

async function start(server: ToolsServer, to: string): Promise<Launched> {
  const app = await launchApp({ env: server.env })
  await invoke(app.page, 'settings:update', { firstRunDone: true })
  await navigate(app.page, to)
  return app
}

/** Pastes a link and confirms the rights: the add-on dialog opens instead of an import. */
async function importLink(page: Page): Promise<void> {
  await page.getByTestId('import-input').fill(LINK)
  await page.getByTestId('find-clips').click()
  await page.getByTestId('rights-confirm').click()
  await expect(page.getByTestId('link-tools-dialog')).toBeVisible()
}

const projectKinds = async (page: Page) =>
  (await bridge<{ sourceKind: string }[]>(page, 'projects:list')).map((p) => p.sourceKind)

test('a link offers the add-on, downloads it, then imports', async () => {
  test.skip(!POSIX, 'the fake tools are shell scripts')
  const server = await startToolsServer()
  const app = await start(server, '/')
  try {
    const { page } = app
    await importLink(page)
    const dialog = page.getByTestId('link-tools-dialog')
    await expect(dialog).toContainText('Link import needs a free add-on')
    // Nothing was created before the add-on was there.
    expect(await projectKinds(page)).toEqual([])

    await page.getByTestId('link-tools-dialog-download').click()
    await expect(dialog).toBeHidden({ timeout: 30_000 })
    // The import was retried by itself. (It then fails: the fake yt-dlp can't import.)
    await expect.poll(() => projectKinds(page)).toEqual(['link'])
    await expect.poll(() => server.runs()).toEqual([PINNED_YTDLP])
    expect(fs.existsSync(path.join(server.toolsDir, 'link-import', 'installed.json'))).toBe(true)

    await navigate(page, '/settings')
    await expect(page.getByTestId('link-tools-installed')).toHaveText(
      `yt-dlp ${PINNED_YTDLP} · Deno ${PINNED_DENO}`,
    )
  } finally {
    await app.close()
    await server.close()
  }
})

test('an import that outran yt-dlp updates it and tries again', async () => {
  test.skip(!POSIX, 'the fake tools are shell scripts')
  const server = await startToolsServer()
  const app = await start(server, '/')
  try {
    const { page } = app
    await bridge(page, 'linkTools:install')
    await invoke(page, 'settings:update', { linkRightsConfirmed: true })
    const project = await bridge<{ id: string }>(page, 'projects:importLink', {
      url: LINK,
      language: 'en',
    })
    await navigate(page, `/projects/${project.id}`)
    const error = page.getByTestId('processing-error')
    await expect(error).toContainText("can't keep up", { timeout: 30_000 })
    expect(server.runs()).toEqual([PINNED_YTDLP])

    // Nothing newer yet: it says so and doesn't retry.
    await page.getByTestId('link-update-retry').click()
    await expect(page.getByTestId('link-recovery-newest')).toContainText(PINNED_YTDLP)
    expect(server.runs()).toEqual([PINNED_YTDLP])

    // A fix is out: one click installs it, and the import runs again with it.
    server.publishLatest('2026.11.20')
    await page.getByTestId('link-update-retry').click()
    await expect
      .poll(() => server.runs(), { timeout: 30_000 })
      .toEqual([PINNED_YTDLP, '2026.11.20'])
    await expect(error).toContainText("can't keep up")

    // The add-on removed since: the retry fails for that, and the dialog downloads it and
    // runs the import again.
    await bridge(page, 'linkTools:remove')
    await page.getByTestId('processing-retry').click()
    await page.getByTestId('link-install-retry').click({ timeout: 30_000 })
    await page.getByTestId('link-tools-dialog-download').click()
    await expect
      .poll(() => server.runs(), { timeout: 30_000 })
      .toEqual([PINNED_YTDLP, '2026.11.20', PINNED_YTDLP])
  } finally {
    await app.close()
    await server.close()
  }
})

test('Settings → Link import downloads, updates and removes the add-on', async () => {
  test.skip(!POSIX, 'the fake tools are shell scripts')
  const server = await startToolsServer()
  const app = await start(server, '/settings')
  try {
    const { page } = app
    await expect(page.getByTestId('link-tools-missing')).toBeVisible()
    await page.getByTestId('link-tools-download').click()
    const installed = page.getByTestId('link-tools-installed')
    await expect(installed).toHaveText(`yt-dlp ${PINNED_YTDLP} · Deno ${PINNED_DENO}`, {
      timeout: 30_000,
    })

    await page.getByTestId('link-tools-check-updates').click()
    await expect(page.getByTestId('link-tools-update-result')).toHaveText('Up to date')

    server.publishLatest('2026.11.20')
    await page.getByTestId('link-tools-check-updates').click()
    await expect(page.getByTestId('link-tools-update-result')).toHaveText(
      'Updated to yt-dlp 2026.11.20',
      { timeout: 30_000 },
    )
    await expect(installed).toHaveText(`yt-dlp 2026.11.20 · Deno ${PINNED_DENO}`)
    // Deno didn't change, so it wasn't downloaded again.
    expect(server.hits.filter((h) => h.endsWith('deno.zip'))).toHaveLength(1)

    await page.getByTestId('link-tools-remove').click()
    await expect(page.getByTestId('link-tools-missing')).toBeVisible()
    expect(fs.existsSync(path.join(server.toolsDir, 'link-import'))).toBe(false)
  } finally {
    await app.close()
    await server.close()
  }
})

test('the add-on dialog cancels, shows a failed download, and retries', async () => {
  const server = await startToolsServer()
  const app = await start(server, '/')
  try {
    const { page } = app
    await importLink(page)

    // Cancel mid-download: back to the start, with no error.
    server.mode = 'stall'
    await page.getByTestId('link-tools-dialog-download').click()
    await expect(page.getByTestId('link-tools-dialog-progress')).toContainText('Downloading…')
    await page.getByTestId('link-tools-dialog-stop').click()
    await expect(page.getByTestId('link-tools-dialog-download')).toBeVisible()
    await expect(page.getByTestId('link-tools-dialog-error')).toHaveCount(0)

    // The server fails: the message says what to do, and Retry is offered.
    server.mode = 'error500'
    await page.getByTestId('link-tools-dialog-download').click()
    await expect(page.getByTestId('link-tools-dialog-error')).toContainText(
      "Couldn't download the link-import add-on",
    )
    await expect(page.getByTestId('link-tools-dialog-retry')).toBeVisible()
    expect(await projectKinds(page)).toEqual([])

    if (POSIX) {
      // The server is back: Retry resumes the download, installs, and imports.
      server.mode = 'ok'
      await page.getByTestId('link-tools-dialog-retry').click()
      await expect(page.getByTestId('link-tools-dialog')).toBeHidden({ timeout: 30_000 })
      await expect.poll(() => projectKinds(page)).toEqual(['link'])
      expect(server.hits.some((h) => h.endsWith('.zip'))).toBe(true)
    } else {
      await page.getByTestId('link-tools-dialog-cancel').click()
      await expect(page.getByTestId('link-tools-dialog')).toBeHidden()
    }
  } finally {
    await app.close()
    await server.close()
  }
})

test('Settings shows a failed add-on download with a way to try again', async () => {
  const server = await startToolsServer()
  server.mode = 'notFound'
  const app = await start(server, '/settings')
  try {
    const { page } = app
    await page.getByTestId('link-tools-download').click()
    await expect(page.getByTestId('link-tools-error')).toContainText(
      "Couldn't download the link-import add-on",
    )
    await expect(page.getByTestId('link-tools-download')).toHaveText('Try again')
    await expect(page.getByTestId('link-tools-missing')).toBeVisible()
    const status = await bridge<{ state: string; error: string | null }>(page, 'linkTools:status')
    expect(status).toMatchObject({ state: 'missing', error: 'linkToolsDownloadFailed' })
  } finally {
    await app.close()
    await server.close()
  }
})
