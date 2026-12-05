/**
 * Preview/export parity (M5 "done when", PLAN.md §5): the editor's preview canvas and the
 * exported video show the same picture. For a seeded clip of the fixture video with a
 * single, a split and a fit segment (captions off: their parity is checked separately,
 * plans/research/caption-preview.md), the preview canvas is captured at one moment of
 * each segment, the clip is exported, and ffmpeg extracts the export's frame at the same
 * output times. Both are box-downscaled 4× and compared by mean absolute difference.
 *
 * Side-by-sides (preview | export | difference ×4) and the numbers are written to
 * VEROCLIP_PARITY_OUT (default `.artifacts/parity/`).
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { seedProjects, VIDEO_PROJECT_ID } from './fixtures'
import { APP_DIR, bridge, launchApp, navigate, REPO_ROOT } from './launch'

const FFMPEG = path.join(
  APP_DIR,
  'resources',
  'bin',
  `${process.platform}-${process.arch}`,
  process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
)
const OUT = process.env.VEROCLIP_PARITY_OUT ?? path.join(REPO_ROOT, '.artifacts', 'parity')
const FPS = 15
const CLIP = 'clip-0002'
/** Frame-aligned at 15 fps: output frame n is source frame 321 + n. */
const RANGE: [number, number] = [21.4, 31.6]
const LAYOUT = {
  aspect: '9:16',
  focus: 'everyone',
  allowed: ['single', 'split', 'fit'],
  segments: [
    { start: 21.4, end: 24.8, layout: 'single', crops: [{ cx: 0.3, cy: 0.5 }], source: 'user' },
    {
      start: 24.8,
      end: 28.2,
      layout: 'split',
      crops: [
        { cx: 0.15, cy: 0.5 },
        { cx: 0.8, cy: 0.5 },
      ],
      source: 'user',
    },
    { start: 28.2, end: 31.6, layout: 'fit', crops: [], source: 'user' },
  ],
}
/** Output frames to compare (one per segment); compared at the middle of the frame. */
const MOMENTS = [
  { name: 'single', frame: 22 },
  { name: 'split', frame: 75 },
  { name: 'fit', frame: 127 },
]
/**
 * Mean absolute difference (0–255) after a 4× box downscale. Measured on 2026-11-08 (Mac,
 * VideoToolbox): single 2.4, split 2.5, fit 4.7; a wrong crop scores over 100.
 */
const MAX_MEAN_DIFF = { single: 5, split: 5, fit: 8 } as Record<string, number>

interface Image {
  width: number
  height: number
  /** RGB, 3 bytes per pixel. */
  rgb: Uint8Array
}

function rgbaToRgb(rgba: Buffer, width: number, height: number): Image {
  const rgb = new Uint8Array(width * height * 3)
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i]!
    rgb[j + 1] = rgba[i + 1]!
    rgb[j + 2] = rgba[i + 2]!
  }
  return { width, height, rgb }
}

/** Box-filter downscale by an integer factor (the same filter for both images). */
function downscale(img: Image, f: number): Image {
  const w = Math.floor(img.width / f)
  const h = Math.floor(img.height / f)
  const rgb = new Uint8Array(w * h * 3)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0
        for (let dy = 0; dy < f; dy++)
          for (let dx = 0; dx < f; dx++)
            sum += img.rgb[((y * f + dy) * img.width + (x * f + dx)) * 3 + c]!
        rgb[(y * w + x) * 3 + c] = Math.round(sum / (f * f))
      }
    }
  }
  return { width: w, height: h, rgb }
}

function meanAbsDiff(a: Image, b: Image): number {
  let sum = 0
  for (let i = 0; i < a.rgb.length; i++) sum += Math.abs(a.rgb[i]! - b.rgb[i]!)
  return sum / a.rgb.length
}

/** preview | export | |difference| × 4, as a PNG (encoded by Electron's nativeImage). */
async function sideBySide(app: ElectronApplication, a: Image, b: Image): Promise<Buffer> {
  const w = a.width
  const h = a.height
  const bgra = Buffer.alloc(w * 3 * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 3
      const put = (col: number, r: number, g: number, bl: number) => {
        const d = (y * w * 3 + col * w + x) * 4
        bgra[d] = bl
        bgra[d + 1] = g
        bgra[d + 2] = r
        bgra[d + 3] = 255
      }
      put(0, a.rgb[s]!, a.rgb[s + 1]!, a.rgb[s + 2]!)
      put(1, b.rgb[s]!, b.rgb[s + 1]!, b.rgb[s + 2]!)
      const diff = (c: number) => Math.min(255, Math.abs(a.rgb[s + c]! - b.rgb[s + c]!) * 4)
      put(2, diff(0), diff(1), diff(2))
    }
  }
  const png = await app.evaluate(
    ({ nativeImage }, { b64, width, height }) =>
      nativeImage
        .createFromBitmap(Buffer.from(b64, 'base64'), { width, height })
        .toPNG()
        .toString('base64'),
    { b64: bgra.toString('base64'), width: w * 3, height: h },
  )
  return Buffer.from(png, 'base64')
}

test.skip(!fs.existsSync(FFMPEG), 'needs the bundled ffmpeg (scripts/ffmpeg)')
test.setTimeout(180_000)

test('the preview canvas matches the exported video (single, split, fit)', async () => {
  const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip parity é '))
  const launched = await launchApp({ seed: seedProjects })
  try {
    const { page, app } = launched
    await bridge(page, 'settings:update', { firstRunDone: true, uiLanguage: 'en' })
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 860),
    )
    await bridge(page, 'clips:update', {
      projectId: VIDEO_PROJECT_ID,
      clipId: CLIP,
      patch: {
        ranges: [RANGE],
        captions: { enabled: false, templateId: 'karaoke', style: {}, textEdits: {} },
      },
    })
    await bridge(page, 'clips:setLayout', {
      projectId: VIDEO_PROJECT_ID,
      clipId: CLIP,
      layout: LAYOUT,
    })

    // The preview, at the middle of each chosen output frame.
    await navigate(page, `/projects/${VIDEO_PROJECT_ID}/clips/${CLIP}`)
    await page.waitForFunction(() => !!window.__veroclipEditor?.canvasPixels())
    const previews: Record<string, Image> = {}
    for (const m of MOMENTS) {
      const t = (m.frame + 0.5) / FPS
      await page.evaluate((x) => window.__veroclipEditor!.seekOutput(x), t)
      await page.waitForTimeout(150)
      const px = (await page.evaluate(() => window.__veroclipEditor!.canvasPixels()))!
      previews[m.name] = rgbaToRgb(Buffer.from(px.rgba, 'base64'), px.width, px.height)
    }

    // The export (1080×1920), through the same entry point as the Export dialog.
    await page.evaluate(() => {
      const w = window as unknown as { __exports: Record<string, { status: string }> }
      w.__exports = {}
      window.veroclip.on('export:update', (j) => {
        const job = j as { id: string; status: string }
        w.__exports[job.id] = job
      })
    })
    const job = await bridge<{ id: string }>(page, 'export:start', {
      projectId: VIDEO_PROJECT_ID,
      clipIds: [CLIP],
      aspects: ['9:16'],
      quality: 'high',
      folder: exportDir,
    })
    await page.waitForFunction(
      (id) => {
        const w = window as unknown as { __exports: Record<string, { status: string }> }
        const s = w.__exports[id]?.status
        return s && s !== 'running'
      },
      job.id,
      { timeout: 120_000 },
    )
    const file = fs.readdirSync(exportDir).find((f) => f.endsWith('.mp4'))
    expect(file).toBeTruthy()
    const exported = path.join(exportDir, file!)

    fs.mkdirSync(OUT, { recursive: true })
    const results: Record<string, number> = {}
    const exports: Record<string, Image> = {}
    for (const m of MOMENTS) {
      const prev = previews[m.name]!
      // The first frame at or after (n − ¼ frame) is frame n.
      const raw = execFileSync(
        FFMPEG,
        [
          '-v',
          'error',
          '-ss',
          ((m.frame - 0.25) / FPS).toFixed(4),
          '-i',
          exported,
          '-frames:v',
          '1',
          '-vf',
          `scale=${prev.width}:${prev.height}:flags=area`,
          '-f',
          'rawvideo',
          '-pix_fmt',
          'rgb24',
          '-',
        ],
        { maxBuffer: 64 * 1024 * 1024 },
      )
      const exp: Image = { width: prev.width, height: prev.height, rgb: new Uint8Array(raw) }
      expect(exp.rgb.length).toBe(prev.width * prev.height * 3)
      exports[m.name] = exp
      const a = downscale(prev, 4)
      const b = downscale(exp, 4)
      results[m.name] = Math.round(meanAbsDiff(a, b) * 100) / 100
      fs.writeFileSync(
        path.join(OUT, `${m.name}-side-by-side.png`),
        await sideBySide(app, prev, exp),
      )
    }
    // A control: the single preview against the split export must differ a lot,
    // or the metric can't tell a wrong crop from a right one.
    const control =
      Math.round(meanAbsDiff(downscale(previews.single!, 4), downscale(exports.split!, 4)) * 100) /
      100
    const summary = {
      date: new Date().toISOString(),
      canvas: `${previews.single!.width}x${previews.single!.height}`,
      export: '1080x1920',
      meanAbsDiff: results,
      controlSingleVsSplit: control,
    }
    fs.writeFileSync(path.join(OUT, 'parity.json'), `${JSON.stringify(summary, null, 2)}\n`)
    console.log('parity', JSON.stringify(summary))
    for (const m of MOMENTS) expect(results[m.name], m.name).toBeLessThan(MAX_MEAN_DIFF[m.name]!)
    expect(control).toBeGreaterThan(25)
  } finally {
    await launched.close()
    fs.rmSync(exportDir, { recursive: true, force: true })
  }
})
