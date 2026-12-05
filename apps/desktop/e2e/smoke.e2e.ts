import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { APP_DIR, bridge, invoke, launchApp, navigate } from './launch'

test('starts, walks through first run, and shows the library (EN)', async () => {
  const app = await launchApp({ osLocale: 'en-US' })
  try {
    const { page } = app
    await expect(page.getByTestId('screen-first-run')).toBeVisible()
    await expect(page.getByText('Welcome to VeroClip')).toBeVisible()
    for (let i = 0; i < 3; i++) await page.getByTestId('first-run-next').click()
    await page.getByTestId('first-run-finish').click()
    await expect(page.getByTestId('screen-library')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Videos', exact: true })).toBeVisible()
    await expect(page.getByTestId('library-empty')).toBeVisible()
  } finally {
    await app.close()
  }
})

test('picks PT-BR from a Portuguese OS and remembers settings', async () => {
  const app = await launchApp({ osLocale: 'pt-BR' })
  try {
    const { page } = app
    await expect(page.getByText('Boas-vindas ao VeroClip')).toBeVisible()
    await invoke(page, 'settings:update', { firstRunDone: true })
    const settings = (await invoke(page, 'settings:get')) as {
      ok: boolean
      value: { firstRunDone: boolean }
    }
    expect(settings.ok).toBe(true)
    expect(settings.value.firstRunDone).toBe(true)
  } finally {
    await app.close()
  }
})

test('the bridge rejects invalid input and exports diagnostics', async () => {
  const app = await launchApp()
  try {
    const { page, dataDir } = app
    const bad = (await invoke(page, 'projects:rename', { id: '../etc', name: '' })) as {
      ok: boolean
    }
    expect(bad.ok).toBe(false)
    const unknown = await page.evaluate(() =>
      window.veroclip.invoke('fs:readFile', '/etc/passwd').then(
        () => 'resolved',
        () => 'rejected',
      ),
    )
    expect(unknown).toBe('rejected')
    const r = (await invoke(page, 'diagnostics:export')) as { ok: boolean; value: string }
    expect(r.ok).toBe(true)
    expect(r.value.startsWith(dataDir)).toBe(true)
    expect(fs.statSync(r.value).size).toBeGreaterThan(100)
  } finally {
    await app.close()
  }
})

// D-035: encrypted with DPAPI on Windows; on macOS a plain file only the user can read.
test('stores an API key only in its secrets file, and never returns it', async () => {
  const app = await launchApp()
  try {
    const { page, dataDir } = app
    const key = 'sk-test-0123456789abcdefghijklmnop'
    expect(
      ((await invoke(page, 'ai:hasKey', { provider: 'openai' })) as { value: boolean }).value,
    ).toBe(false)
    expect(
      ((await invoke(page, 'ai:setKey', { provider: 'openai', key })) as { ok: boolean }).ok,
    ).toBe(true)
    expect(
      ((await invoke(page, 'ai:hasKey', { provider: 'openai' })) as { value: boolean }).value,
    ).toBe(true)
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = `${dir}/${e.name}`
        return e.isDirectory() ? walk(p) : [p]
      })
    const read = (file: string): Buffer => {
      try {
        return fs.readFileSync(file)
      } catch (err) {
        // Chromium's LevelDB LOCK files are empty and locked exclusively on Windows.
        const code = (err as NodeJS.ErrnoException).code
        if (code === 'EBUSY' && path.basename(file) === 'LOCK') return Buffer.alloc(0)
        throw err
      }
    }
    const plainFile = path.resolve(dataDir, 'Secrets', 'ai-key-openai.key')
    const plainOnDisk = process.platform !== 'win32'
    for (const file of walk(dataDir)) {
      const expected = plainOnDisk && path.resolve(file) === plainFile
      expect(read(file).includes(Buffer.from(key)), file).toBe(expected)
    }
    if (plainOnDisk) expect(fs.statSync(plainFile).mode & 0o777).toBe(0o600)
    await invoke(page, 'ai:clearKey', { provider: 'openai' })
    expect(
      ((await invoke(page, 'ai:hasKey', { provider: 'openai' })) as { value: boolean }).value,
    ).toBe(false)
    expect(fs.readdirSync(path.join(dataDir, 'Secrets'))).toEqual([])
  } finally {
    await app.close()
  }
})

test('asks once for the rights to a linked video, then rejects an invalid link clearly', async () => {
  const app = await launchApp()
  try {
    const { page } = app
    await invoke(page, 'settings:update', { firstRunDone: true })
    await page.evaluate(() => window.__veroclipTest?.navigate('/'))
    await page.getByTestId('import-input').fill('ftp://example.com/video')
    await page.getByTestId('find-clips').click()
    await expect(page.getByTestId('rights-dialog')).toBeVisible()
    await page.getByTestId('rights-confirm').click()
    await expect(
      page.getByText("That doesn't look like a link to a video", { exact: false }),
    ).toBeVisible()
    const settings = (await invoke(page, 'settings:get')) as {
      value: { linkRightsConfirmed: boolean }
    }
    expect(settings.value.linkRightsConfirmed).toBe(true)
  } finally {
    await app.close()
  }
})

test("Settings keep each AI provider's model and base URL apart", async () => {
  const app = await launchApp({ osLocale: 'en-US' })
  try {
    const { page } = app
    await invoke(page, 'settings:update', { firstRunDone: true })
    await navigate(page, '/settings')
    const model = page.getByTestId('ai-model')
    const baseUrl = page.getByTestId('ai-base-url')
    const choose = async (name: string) => {
      await page.locator('#ai-provider').click()
      await page.getByRole('option', { name, exact: true }).click()
      await expect(page.locator('#ai-provider')).toHaveText(name)
    }

    await choose('Ollama')
    await expect(model).toHaveValue('')
    await expect(model).toHaveAttribute('placeholder', 'Default: qwen3.5:4b')
    await expect(page.getByRole('button', { name: /qwen3\.5:4b/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await model.fill('qwen3.5:9b')
    await model.press('Tab')
    await expect(baseUrl).toHaveCount(0)

    await choose('OpenAI')
    await expect(model).toHaveValue('')
    await expect(model).toHaveAttribute('placeholder', /^Default: (?!qwen)/)
    await baseUrl.fill('https://proxy.example/v1')
    await baseUrl.press('Tab')

    await choose('Anthropic')
    await expect(model).toHaveValue('')
    await expect(baseUrl).toHaveValue('')

    await choose('Ollama')
    await expect(model).toHaveValue('qwen3.5:9b')
    await choose('OpenAI')
    await expect(baseUrl).toHaveValue('https://proxy.example/v1')

    const settings = (await invoke(page, 'settings:get')) as {
      value: { ai: { models: object; baseUrls: object } }
    }
    expect(settings.value.ai.models).toEqual({ ollama: 'qwen3.5:9b' })
    expect(settings.value.ai.baseUrls).toEqual({ openai: 'https://proxy.example/v1' })
  } finally {
    await app.close()
  }
})

test('About and licenses opens the file with every license text, or says it is missing', async () => {
  // A development build has the file only after `node scripts/notices.mjs` (pnpm package).
  const present = fs.existsSync(path.join(APP_DIR, 'out', 'notices', 'THIRD_PARTY_NOTICES.txt'))
  const app = await launchApp({ osLocale: 'en-US' })
  try {
    const { page } = app
    await invoke(page, 'settings:update', { firstRunDone: true })
    await navigate(page, '/settings')
    await page.getByTestId('open-licenses').click()
    await expect(page.getByText('FFmpeg', { exact: true })).toBeVisible()
    await page.getByTestId('open-notices').click()
    const missing = page.getByText('Couldn’t find the file with the license texts', {
      exact: false,
    })
    if (present) {
      expect(await bridge(page, 'app:openNotices')).toBe(true)
      await expect(missing).toHaveCount(0)
    } else {
      await expect(missing).toBeVisible()
    }
  } finally {
    await app.close()
  }
})
