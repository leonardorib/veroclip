// Starts a PACKAGED build with a DevTools port and connects Playwright to it. With the fuses
// on, Playwright's Electron launcher can't drive it (it needs --inspect). The app's output
// goes to <outDir>/<name>.log. If the app exits, or never opens the port, the error says so
// and shows the end of that log instead of failing later on an undefined browser.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** @returns {Promise<{ browser: import('playwright').Browser, close: () => Promise<void> }>} */
export async function launchPackaged({ exe, port, env, outDir, name, timeoutMs = 60000 }) {
  const logPath = path.join(outDir, `${name}.log`)
  const logFd = fs.openSync(logPath, 'w')
  const child = spawn(exe, [`--remote-debugging-port=${port}`], {
    env: { ...process.env, ...env },
    stdio: ['ignore', logFd, logFd],
  })
  fs.closeSync(logFd)
  let exited = null
  child.on('exit', (code, signal) => {
    exited = signal ? `signal ${signal}` : `exit code ${code}`
  })
  child.on('error', (e) => {
    exited = e.message
  })
  const close = async (browser) => {
    await browser?.close().catch(() => {})
    child.kill()
  }
  const deadline = Date.now() + timeoutMs
  while (!exited && Date.now() < deadline) {
    const browser = await chromium
      .connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 5000 })
      .catch(() => null)
    if (browser) return { browser, close: () => close(browser) }
    await sleep(300)
  }
  await close()
  const tail = fs.readFileSync(logPath, 'utf8').trimEnd().split('\n').slice(-40).join('\n')
  const what = exited
    ? `VeroClip quit (${exited}) before opening its DevTools port`
    : `VeroClip didn't open its DevTools port within ${timeoutMs / 1000} s`
  throw new Error(`${what}. Its output (${logPath}):\n${tail || '(nothing)'}`)
}
