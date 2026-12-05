// Checks a PACKAGED build (fuses on, so Playwright's Electron launcher, which needs --inspect,
// cannot drive it): starts the app with a CDP port, walks the first run, and checks the
// library shows in the given language. Usage:
//   node scripts/check-packaged.mjs <path to VeroClip executable> <os-locale> <out-dir> [port]
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'

const [exe, locale, outDir, port = '9333'] = process.argv.slice(2)
fs.mkdirSync(outDir, { recursive: true })
const dataDir = fs.mkdtempSync(path.join(outDir, `data-${locale}-`))
const child = spawn(exe, [`--remote-debugging-port=${port}`], {
  env: { ...process.env, VEROCLIP_DATA_DIR: dataDir, VEROCLIP_OS_LOCALE: locale },
  stdio: 'ignore',
})
let browser
try {
  for (let i = 0; i < 50; i++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
      break
    } catch {
      await new Promise((r) => setTimeout(r, 300))
    }
  }
  const page =
    browser.contexts()[0].pages()[0] ?? (await browser.contexts()[0].waitForEvent('page'))
  await page.waitForSelector('[data-testid="screen-first-run"]', { timeout: 15000 })
  await page.screenshot({ path: path.join(outDir, `packaged-${locale}-welcome.png`) })
  for (let i = 0; i < 3; i++) await page.click('[data-testid="first-run-next"]')
  await page.click('[data-testid="first-run-finish"]')
  await page.waitForSelector('[data-testid="screen-library"]', { timeout: 15000 })
  const heading = await page.textContent('h1')
  await page.screenshot({ path: path.join(outDir, `packaged-${locale}-library.png`) })
  const info = await page.evaluate(() => window.veroclip.invoke('app:info'))
  console.log(JSON.stringify({ locale, heading, info }))
} finally {
  await browser?.close().catch(() => {})
  child.kill()
}
