/**
 * Caption preview check (D-013): JASSUB's frame time and CPU cost while a video plays, and
 * a pixel comparison of the JASSUB preview against the ffmpeg + libass burn-in.
 * Results: plans/research/caption-preview.md. Not part of `pnpm e2e` (it takes minutes).
 *
 *   cd apps/desktop && npx electron-vite build && npx playwright test -c e2e/bench.config.ts
 *
 * Env: CAPTION_BENCH_ONLY (parity, perf or swaps), VEROCLIP_FFMPEG (an LGPL ffmpeg with
 * libass; default resources/bin/<platform>-<arch>), CAPTION_BENCH_OUT (default
 * .artifacts/caption-preview), CAPTION_BENCH_SECONDS (default 12),
 * CAPTION_BENCH_SWAP_ROUNDS (default 8).
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { APP_DIR, invoke, launchApp, navigate, REPO_ROOT } from './launch'

const OUT = process.env.CAPTION_BENCH_OUT ?? path.join(REPO_ROOT, '.artifacts', 'caption-preview')
const FFMPEG =
  process.env.VEROCLIP_FFMPEG ??
  path.join(APP_DIR, 'resources', 'bin', `${process.platform}-${process.arch}`, 'ffmpeg')
const SECONDS = Number(process.env.CAPTION_BENCH_SECONDS ?? 12)
const SWAP_ROUNDS = Number(process.env.CAPTION_BENCH_SWAP_ROUNDS ?? 8)
const ONLY = process.env.CAPTION_BENCH_ONLY ?? null
const TEMPLATES = ['karaoke', 'pop', 'one-word', 'boxed', 'clean']
const BACKGROUND = '#4a4a6a'
/** Frame 39 at 30 fps; ffmpeg's subtitles filter truncates pts to whole milliseconds. */
const PARITY_FRAME = 39
const PARITY_TIME = Math.trunc(PARITY_FRAME * (1 / 30) * 1000) / 1000

function ffmpeg(args: string[], cwd?: string): string {
  return execFileSync(FFMPEG, ['-v', 'error', '-y', ...args], { cwd, encoding: 'utf8' })
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!
}

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d

async function ready(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__captionDev?.ready(), null, { timeout: 20_000 })
}

/** CPU seconds per process type since startup. */
async function cpuSeconds(app: ElectronApplication): Promise<Record<string, number>> {
  return app.evaluate(({ app }) => {
    const out: Record<string, number> = {}
    for (const m of app.getAppMetrics()) {
      const cpu = m.cpu as { cumulativeCPUUsage?: number }
      out[m.type] = (out[m.type] ?? 0) + (cpu.cumulativeCPUUsage ?? 0)
    }
    return out
  })
}

// ─── Performance ─────────────────────────────────────────────────────────────────

interface Scenario {
  name: string
  template: string
  wordsPerSecond: number
  captions: boolean
  video: boolean
  /** Chromium CPU throttling (DevTools), a rough stand-in for a slower machine. */
  throttle?: number
}

const SCENARIOS: Scenario[] = [
  {
    name: 'video only (baseline)',
    template: 'pop',
    wordsPerSecond: 4,
    captions: false,
    video: true,
  },
  ...TEMPLATES.map((t) => ({
    name: `${t}, 4 words/s`,
    template: t,
    wordsPerSecond: 4,
    captions: true,
    video: true,
  })),
  { name: 'pop, 8 words/s', template: 'pop', wordsPerSecond: 8, captions: true, video: true },
  { name: 'boxed, 8 words/s', template: 'boxed', wordsPerSecond: 8, captions: true, video: true },
  ...[4, 8].flatMap((throttle) => [
    {
      name: `video only, CPU throttled ×${throttle}`,
      template: 'pop',
      wordsPerSecond: 4,
      captions: false,
      video: true,
      throttle,
    },
    {
      name: `pop, 4 words/s, CPU throttled ×${throttle}`,
      template: 'pop',
      wordsPerSecond: 4,
      captions: true,
      video: true,
      throttle,
    },
    {
      name: `boxed, 8 words/s, CPU throttled ×${throttle}`,
      template: 'boxed',
      wordsPerSecond: 8,
      captions: true,
      video: true,
      throttle,
    },
  ]),
  {
    name: 'pop, 4 words/s, no video, every display frame',
    template: 'pop',
    wordsPerSecond: 4,
    captions: true,
    video: false,
  },
]

async function installMonitor(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>
    const state = { longTasks: 0, longTaskMs: 0, gaps: 0, frames: 0, last: -1 }
    w.__benchState = state
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        state.longTasks++
        state.longTaskMs += e.duration
      }
    }).observe({ type: 'longtask', buffered: false })
    const video = document.querySelector<HTMLVideoElement>('[data-testid=caption-panel] video')
    if (!video) return
    const onFrame = (_: number, meta: VideoFrameCallbackMetadata) => {
      // presentedFrames counts every frame the compositor showed; a jump of more than one
      // means frames the page never saw (stutter).
      if (state.last >= 0 && meta.presentedFrames > state.last + 1) {
        state.gaps += meta.presentedFrames - state.last - 1
      }
      state.last = meta.presentedFrames
      state.frames++
      video.requestVideoFrameCallback(onFrame)
    }
    video.requestVideoFrameCallback(onFrame)
  })
}

async function resetMonitor(page: Page): Promise<{ dropped: number; total: number }> {
  return page.evaluate(() => {
    const s = (window as unknown as { __benchState: Record<string, number> }).__benchState
    s.longTasks = 0
    s.longTaskMs = 0
    s.gaps = 0
    s.frames = 0
    window.__captionDev?.resetStats()
    const q = document.querySelector('video')?.getVideoPlaybackQuality()
    return { dropped: q?.droppedVideoFrames ?? 0, total: q?.totalVideoFrames ?? 0 }
  })
}

async function runPerf(): Promise<string[]> {
  const fixture = path.join(OUT, 'fixture-360p.mp4')
  if (!fs.existsSync(fixture)) {
    // Like the editor's preview copy: 360p H.264, a keyframe every 0.5 s.
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=640x360:r=30:d=40',
      '-c:v',
      process.platform === 'darwin' ? 'h264_videotoolbox' : 'h264_mf',
      '-b:v',
      '1200k',
      '-g',
      '15',
      '-pix_fmt',
      'yuv420p',
      fixture,
    ])
  }
  const launched = await launchApp()
  const { page, app } = launched
  const rows: string[] = []
  try {
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]!
      win.setContentSize(1280, 820)
      win.focus()
      win.webContents.setBackgroundThrottling(false)
    })
    await invoke(page, 'settings:update', { firstRunDone: true })
    const tStart = Date.now()
    await navigate(page, '/dev/captions')
    await ready(page)
    const startup = Date.now() - tStart
    const dpr = await page.evaluate(() => window.devicePixelRatio)
    const cdp = await page.context().newCDPSession(page)
    await page.getByTestId('caption-dev-video').setInputFiles(fixture)
    await page.waitForFunction(() => {
      const v = document.querySelector('video')
      return !!v && v.readyState >= 3 && !v.paused
    })
    await installMonitor(page)

    rows.push(
      `Panel 405×720 CSS px at devicePixelRatio ${dpr} (canvas ${405 * dpr}×${720 * dpr}), ${SECONDS} s per scenario.`,
      `Cold start (route chunk + WASM + 6 fonts → first frame ready): ${startup} ms.`,
      '',
      '| Scenario | Overlay frames drawn | Skipped (busy) | Draw p50 / p95 / p99 / max (ms) | Video frames dropped | Frames missed by rVFC | Long tasks | Renderer CPU | GPU process CPU |',
      '|---|---|---|---|---|---|---|---|---|',
    )
    for (const s of ONLY === 'swaps' ? [] : SCENARIOS) {
      await page.evaluate(
        (o) =>
          window.__captionDev!.set({
            template: o.template,
            wordsPerSecond: o.wordsPerSecond,
            captions: o.captions,
            panel: 'medium',
            playing: true,
          }),
        s,
      )
      // The no-video scenario: remove the video; the page's display-rate clock takes over.
      if (!s.video) await page.getByTestId('caption-dev-video').setInputFiles([])
      if (s.captions) await ready(page)
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: s.throttle ?? 1 })
      await page.waitForTimeout(1500)
      const q0 = await resetMonitor(page)
      const cpu0 = await cpuSeconds(app)
      const t0 = Date.now()
      await page.waitForTimeout(SECONDS * 1000)
      const wall = (Date.now() - t0) / 1000
      const cpu1 = await cpuSeconds(app)
      const r = await page.evaluate(() => {
        const s = (window as unknown as { __benchState: Record<string, number> }).__benchState
        const q = document.querySelector('video')?.getVideoPlaybackQuality()
        return {
          monitor: { ...s },
          stats: window.__captionDev?.stats() ?? null,
          dropped: q?.droppedVideoFrames ?? 0,
          total: q?.totalVideoFrames ?? 0,
        }
      })
      const cpu = (type: string) =>
        `${Math.round((((cpu1[type] ?? 0) - (cpu0[type] ?? 0)) / wall) * 100)}%`
      const d = r.stats?.durations ?? []
      const draw = s.captions
        ? [50, 95, 99].map((p) => round(percentile(d, p))).join(' / ') +
          ` / ${round(Math.max(0, ...d))}`
        : '–'
      rows.push(
        `| ${s.name} | ${s.captions ? r.stats?.drawn : '–'} | ${s.captions ? r.stats?.skipped : '–'} | ${draw} | ${s.video ? `${r.dropped - q0.dropped} of ${r.total - q0.total}` : '–'} | ${s.video ? r.monitor.gaps : '–'} | ${r.monitor.longTasks} (${round(r.monitor.longTaskMs ?? 0, 0)} ms) | ${cpu('Tab')} | ${cpu('GPU')} |`,
      )
      console.log(rows[rows.length - 1])
    }
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })

    // Swapping the ASS (style or text edits) many times must not leak.
    await page.evaluate(() => window.__captionDev!.set({ playing: false }))
    const mem = async () =>
      app.evaluate(({ app }) =>
        app
          .getAppMetrics()
          .filter((m) => m.type === 'Tab')
          .reduce((sum, m) => sum + m.memory.workingSetSize, 0),
      )
    const swaps = 300
    const sizes = [await mem()]
    const t1 = Date.now()
    for (let round = 0; round < SWAP_ROUNDS; round++) {
      for (let i = 0; i < swaps; i++) {
        await page.evaluate(
          (i) =>
            window.__captionDev!.set({
              template: ['karaoke', 'pop', 'one-word', 'boxed', 'clean'][i % 5],
              wordsPerSecond: 3 + (i % 3),
            }),
          i,
        )
        await page.waitForTimeout(10)
      }
      await page.waitForTimeout(1000)
      sizes.push(await mem())
    }
    rows.push(
      '',
      `ASS swaps: ${SWAP_ROUNDS} rounds of ${swaps} template/text changes (${round((Date.now() - t1) / 1000)} s); renderer working set after each round: ${sizes.map((b) => `${round(b / 1024)} MB`).join(' → ')}.`,
    )
    console.log(rows[rows.length - 1])

    // Mounting and unmounting the overlay (opening and closing the editor) must not leak
    // workers or WASM memory.
    const mounts: number[] = [await mem()]
    for (let round = 0; round < 8; round++) {
      for (let i = 0; i < 25; i++) {
        await page.evaluate(() => window.__captionDev!.set({ captions: false }))
        await page.waitForTimeout(30)
        await page.evaluate(() => window.__captionDev!.set({ captions: true }))
        await ready(page)
        await page.waitForTimeout(30)
      }
      await page.waitForTimeout(1500)
      mounts.push(await mem())
    }
    rows.push(
      `Mount/unmount: 8 rounds of 25 overlay mounts (each a new worker + WASM instance); renderer working set: ${mounts.map((b) => `${round(b / 1024)} MB`).join(' → ')}.`,
    )
    console.log(rows[rows.length - 1])
  } finally {
    await launched.close()
  }
  return rows
}

// ─── Parity ────────────────────────────────────────────────────────────────────

interface Diff {
  meanAbs: number
  /** Share of pixels whose largest channel difference is over 48. */
  differing: number
  inkA: [number, number, number, number] | null
  inkB: [number, number, number, number] | null
}

function rawRgb(png: string): Buffer {
  return execFileSync(
    FFMPEG,
    ['-v', 'error', '-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    {
      maxBuffer: 64 * 1024 * 1024,
    },
  )
}

function compare(a: string, b: string, width: number, bg: number[]): Diff {
  const A = rawRgb(a)
  const B = rawRgb(b)
  let sum = 0
  let differing = 0
  const box = () => [Infinity, Infinity, -Infinity, -Infinity] as [number, number, number, number]
  const inkA = box()
  const inkB = box()
  const grow = (bx: number[], x: number, y: number) => {
    bx[0] = Math.min(bx[0]!, x)
    bx[1] = Math.min(bx[1]!, y)
    bx[2] = Math.max(bx[2]!, x)
    bx[3] = Math.max(bx[3]!, y)
  }
  for (let i = 0; i < A.length; i += 3) {
    let max = 0
    let isInkA = false
    let isInkB = false
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(A[i + c]! - B[i + c]!)
      sum += d
      max = Math.max(max, d)
      if (Math.abs(A[i + c]! - bg[c]!) > 12) isInkA = true
      if (Math.abs(B[i + c]! - bg[c]!) > 12) isInkB = true
    }
    if (max > 48) differing++
    const p = i / 3
    if (isInkA) grow(inkA, p % width, Math.floor(p / width))
    if (isInkB) grow(inkB, p % width, Math.floor(p / width))
  }
  const fin = (b: [number, number, number, number]) => (Number.isFinite(b[0]) ? b : null)
  return {
    meanAbs: sum / A.length,
    differing: differing / (A.length / 3),
    inkA: fin(inkA),
    inkB: fin(inkB),
  }
}

async function runParity(): Promise<string[]> {
  const dir = path.join(OUT, 'parity')
  fs.mkdirSync(path.join(dir, 'fonts'), { recursive: true })
  const fontsSrc = path.join(REPO_ROOT, 'packages', 'captions', 'fonts', 'ttf')
  for (const f of fs.readdirSync(fontsSrc))
    fs.copyFileSync(path.join(fontsSrc, f), path.join(dir, 'fonts', f))

  const launched = await launchApp()
  const { page, app } = launched
  const rows: string[] = [
    `Same ASS, same moment (t = ${PARITY_TIME} s, frame ${PARITY_FRAME} at 30 fps), flat ${BACKGROUND} background, 1080×1920.`,
    '',
    '| Template | Mean abs. difference (0–255) | Pixels differing by > 48 | Ink bbox JASSUB (x0,y0,x1,y1) | Ink bbox ffmpeg |',
    '|---|---|---|---|---|',
  ]
  try {
    // The 1080×1920 parity panel is 1080/dpr CSS px wide; make the window big enough.
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]!
      win.setContentSize(1400, 1000)
      win.focus()
    })
    await invoke(page, 'settings:update', { firstRunDone: true })
    await navigate(page, '/dev/captions')
    await ready(page)
    const dpr = await page.evaluate(() => window.devicePixelRatio)
    if (dpr !== 2) console.warn(`devicePixelRatio is ${dpr}; the screenshots won't be 1080×1920`)
    await page.evaluate(
      (bg) => window.__captionDev!.set({ panel: 'parity', playing: false, background: bg }),
      BACKGROUND,
    )
    const bg = [1, 3, 5].map((i) => Number.parseInt(BACKGROUND.slice(i, i + 2), 16))

    for (const t of TEMPLATES) {
      await page.evaluate((t) => window.__captionDev!.set({ template: t }), t)
      await page.waitForTimeout(300)
      await page.evaluate((time) => window.__captionDev!.renderAt(time), PARITY_TIME)
      await page.waitForTimeout(500)
      const ass = await page.evaluate(() => window.__captionDev!.ass())
      fs.writeFileSync(path.join(dir, `${t}.ass`), ass)
      const jassub = path.join(dir, `${t}-jassub.png`)
      await page.getByTestId('caption-panel').screenshot({ path: jassub, animations: 'disabled' })

      // The burn-in: cwd = the folder with the .ass, relative names (CLAUDE.md).
      ffmpeg(
        [
          '-f',
          'lavfi',
          '-i',
          `color=c=0x${BACKGROUND.slice(1)}:s=1080x1920:r=30:d=2`,
          '-vf',
          `format=rgb24,subtitles=${t}.ass:fontsdir=fonts,select=eq(n\\,${PARITY_FRAME})`,
          '-frames:v',
          '1',
          '-update',
          '1',
          `${t}-ffmpeg.png`,
        ],
        dir,
      )
      // Side by side: JASSUB | ffmpeg | difference ×4.
      ffmpeg(
        [
          '-i',
          `${t}-jassub.png`,
          '-i',
          `${t}-ffmpeg.png`,
          '-filter_complex',
          '[0]format=rgb24,split[a0][a1];[1]format=rgb24,split[b0][b1];' +
            '[a0][b0]blend=all_mode=difference,lutrgb=r=val*4:g=val*4:b=val*4[d];' +
            '[a1][b1][d]hstack=3,crop=iw:700:0:1000',
          '-frames:v',
          '1',
          '-update',
          '1',
          `${t}-side-by-side.png`,
        ],
        dir,
      )
      const d = compare(jassub, path.join(dir, `${t}-ffmpeg.png`), 1080, bg)
      const fmt = (b: number[] | null) => (b ? b.join(',') : 'none')
      rows.push(
        `| ${t} | ${round(d.meanAbs, 2)} | ${round(d.differing * 100, 3)}% | ${fmt(d.inkA)} | ${fmt(d.inkB)} |`,
      )
      console.log(rows[rows.length - 1])
    }
  } finally {
    await launched.close()
  }
  return rows
}

test('caption preview: parity and performance', async () => {
  test.setTimeout(30 * 60_000)
  fs.mkdirSync(OUT, { recursive: true })
  const report: string[] = []
  if (ONLY !== 'perf' && ONLY !== 'swaps') report.push('## Parity', '', ...(await runParity()), '')
  if (ONLY !== 'parity') report.push('## Performance', '', ...(await runPerf()), '')
  fs.writeFileSync(path.join(OUT, 'results.md'), `${report.join('\n')}\n`)
  console.log(`\nWritten to ${path.join(OUT, 'results.md')}`)
})
