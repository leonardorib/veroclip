// Checks a PACKAGED build (fuses on): starts the app with a DevTools port, walks the first
// run, and checks the library shows in the given language. Usage:
//   node scripts/check-packaged.mjs <path to VeroClip executable> <os-locale> <out-dir> [port]
import fs from 'node:fs'
import path from 'node:path'
import { launchPackaged } from './launch-packaged.mjs'

const [exe, locale, out, port = '9333'] = process.argv.slice(2)
// Absolute: the app's VEROCLIP_DATA_DIR must not depend on its working folder.
const outDir = path.resolve(out)
fs.mkdirSync(outDir, { recursive: true })
const dataDir = fs.mkdtempSync(path.join(outDir, `data-${locale}-`))
const { browser, close } = await launchPackaged({
  exe,
  port,
  env: { VEROCLIP_DATA_DIR: dataDir, VEROCLIP_OS_LOCALE: locale },
  outDir,
  name: `packaged-${locale}`,
})
try {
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
  await close()
}
