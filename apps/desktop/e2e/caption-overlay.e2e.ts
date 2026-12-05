/**
 * The caption preview (D-013): JASSUB loads its worker, WASM and the bundled caption fonts
 * from `veroclip-app://` under the app's CSP, and draws captions over the panel.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { APP_DIR, invoke, launchApp, navigate } from './launch'

const BACKGROUND = { r: 0x4a, g: 0x4a, b: 0x6a }

/** Screenshots the caption panel and counts pixels that differ from its background. */
async function inkPixels(app: ElectronApplication, page: Page): Promise<number> {
  const png = await page.getByTestId('caption-panel').screenshot({ animations: 'disabled' })
  return app.evaluate(
    ({ nativeImage }, { b64, bg }) => {
      const bitmap = nativeImage.createFromBuffer(Buffer.from(b64, 'base64')).toBitmap() // BGRA
      let count = 0
      for (let i = 0; i < bitmap.length; i += 4) {
        const db = Math.abs(bitmap[i]! - bg.b)
        const dg = Math.abs(bitmap[i + 1]! - bg.g)
        const dr = Math.abs(bitmap[i + 2]! - bg.r)
        if (dr + dg + db > 24) count++
      }
      return count
    },
    { b64: png.toString('base64'), bg: BACKGROUND },
  )
}

test('the caption overlay draws captions with the bundled fonts', async () => {
  const launched = await launchApp()
  try {
    const { page, app } = launched
    const requests: string[] = []
    page.on('request', (r) => requests.push(r.url()))
    await invoke(page, 'settings:update', { firstRunDone: true })
    await navigate(page, '/dev/captions')
    await page.waitForFunction(() => window.__captionDev?.ready(), null, { timeout: 20_000 })
    await page.evaluate(() => window.__captionDev!.set({ playing: false, template: 'boxed' }))

    // Before the first word: nothing drawn. (JASSUB renders in a worker: on a slower
    // machine the earlier frame can still be up after a fixed wait.)
    await page.evaluate(() => window.__captionDev!.renderAt(-1))
    await expect.poll(() => inkPixels(app, page), { timeout: 5000 }).toBe(0)

    // Mid-sentence: words, outlines and the highlight box.
    await page.evaluate(() => window.__captionDev!.renderAt(1.3))
    await expect.poll(() => inkPixels(app, page), { timeout: 5000 }).toBeGreaterThan(5000)

    // Resizing the panel while paused redraws the frame (a canvas resize clears it).
    await page.evaluate(() => window.__captionDev!.set({ panel: 'small' }))
    await page.waitForTimeout(500)
    expect(await inkPixels(app, page)).toBeGreaterThan(4000)

    // Everything came from the app itself: no CDN, no remote fonts.
    expect(requests.filter((u) => !/^(veroclip-app|blob|data):/.test(u))).toEqual([])
    const assets = requests.map((u) => u.replace(/^.*\/assets\//, ''))
    expect(assets.some((u) => /^jassub-worker.*\.wasm$/.test(u))).toBe(true)
    expect(assets.filter((u) => u.endsWith('.ttf'))).toHaveLength(6)
    // JASSUB's own fallback font is never loaded: a bundled face is the default.
    expect(assets.some((u) => u.startsWith('default-'))).toBe(false)
  } finally {
    await launched.close()
  }
})

test('the GPL-3.0 rvfc-polyfill and the unused fallback font from JASSUB are not bundled', () => {
  const assets = path.join(APP_DIR, 'out', 'renderer', 'assets')
  const scripts = fs.readdirSync(assets).filter((f) => f.endsWith('.js'))
  expect(scripts.some((f) => f.startsWith('dev-captions-'))).toBe(true)
  // JASSUB's unused fallback font isn't emitted either (scripts/vite-plugins.ts).
  expect(fs.readdirSync(assets).some((f) => f.startsWith('default-'))).toBe(false)
  for (const f of scripts) {
    expect(fs.readFileSync(path.join(assets, f), 'utf8'), f).not.toContain('_rvfcpolyfillmap')
  }
})
