// Full-page PNGs of the website at 360, 768 and 1280 px, light and dark, English and
// Portuguese, in .artifacts/website/ (git-ignored). Uses Playwright's Chromium, or the
// installed Chrome when Playwright's browsers aren't downloaded.
// Usage: pnpm --filter @veroclip/website screenshots [--width 360] [--lang en] [--scheme dark]
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import { PUBLIC_DIR, serve } from './serve.mjs'

const { values } = parseArgs({
  options: { width: { type: 'string' }, lang: { type: 'string' }, scheme: { type: 'string' } },
})
const OUT = path.join(PUBLIC_DIR, '..', '..', '..', '.artifacts', 'website')
const PAGES = [
  { lang: 'en', path: '' },
  { lang: 'pt-BR', path: 'pt-br/' },
]
const WIDTHS = [360, 768, 1280]
const SCHEMES = ['light', 'dark']

async function launch() {
  try {
    return await chromium.launch()
  } catch {
    return await chromium.launch({ channel: 'chrome' })
  }
}

const server = await serve(0)
const browser = await launch()
try {
  for (const page of PAGES.filter((p) => !values.lang || p.lang === values.lang)) {
    for (const scheme of SCHEMES.filter((s) => !values.scheme || s === values.scheme)) {
      for (const width of WIDTHS.filter((w) => !values.width || w === Number(values.width))) {
        const context = await browser.newContext({
          viewport: { width, height: 900 },
          deviceScaleFactor: width < 768 ? 2 : 1,
          colorScheme: scheme,
          reducedMotion: 'reduce',
        })
        const tab = await context.newPage()
        await tab.goto(server.url + page.path, { waitUntil: 'networkidle' })
        await tab.evaluate(() => document.fonts.ready)
        const file = path.join(OUT, page.lang, scheme, `home-${width}.png`)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        await tab.screenshot({ path: file, fullPage: true })
        console.log(path.relative(process.cwd(), file))
        await context.close()
      }
    }
  }
} finally {
  await browser.close()
  server.close()
}
