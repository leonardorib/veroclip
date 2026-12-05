/**
 * Layout review sheets for the dev CLI: frames from the preview copy with each
 * segment's crop window(s) drawn on them (ffmpeg `drawbox`, LGPL-safe), the detected
 * faces as thin boxes, and next to each frame a rough vertical preview of what the
 * crop shows. Lets the framing be reviewed without the render engine.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  type ClipLayout,
  type FaceFrame,
  OUTPUT_SIZES,
  type PixelRect,
  resolveCrop,
  type Size,
} from '@veroclip/core'
import { runFfmpeg } from '../media/ffmpeg'

export interface SheetFrame {
  t: number
  segment: number
  label: string
}

const TILE_H = 360

/** Sample times for each segment: start, middle and end (fewer for short segments). */
export function sheetFrames(layout: ClipLayout, maxFrames = 36): SheetFrame[] {
  const segs = layout.segments
  const per = Math.max(1, Math.min(3, Math.floor(maxFrames / Math.max(1, segs.length))))
  const out: SheetFrame[] = []
  segs.forEach((g, i) => {
    const len = g.end - g.start
    const fractions =
      per >= 3 && len > 2 ? [0.1, 0.5, 0.9] : per >= 2 && len > 1 ? [0.2, 0.8] : [0.5]
    for (const f of fractions) {
      const t = Math.round((g.start + f * len) * 100) / 100
      out.push({
        t,
        segment: i,
        label: `#${i + 1} ${g.layout} ${fmt(g.start)}-${fmt(g.end)} @${fmt(t)}`,
      })
    }
  })
  return out
}

function fmt(t: number): string {
  const m = Math.floor(t / 60)
  const s = t - m * 60
  return `${m}:${s.toFixed(1).padStart(4, '0')}`
}

/** Pixel rectangles of a segment's crops on a frame of `frame` size. */
export function cropRects(layout: ClipLayout, segment: number, frame: Size): PixelRect[] {
  const g = layout.segments[segment]
  if (!g) return []
  const out = OUTPUT_SIZES[layout.aspect]
  const aspect = g.layout === 'split' ? out.width / (out.height / 2) : out.width / out.height
  return g.crops.map((c) => resolveCrop(frame, aspect, c))
}

function nearestFaces(frames: readonly FaceFrame[], t: number): FaceFrame | null {
  let best: FaceFrame | null = null
  for (const f of frames) if (!best || Math.abs(f.t - t) < Math.abs(best.t - t)) best = f
  return best && Math.abs(best.t - t) <= 0.2 ? best : null
}

function escapeText(s: string): string {
  return s.replace(/[\\:'%]/g, (c) => `\\${c}`)
}

/** The filter graph for one tile: annotated frame | vertical preview. */
export function tileFilter(
  layout: ClipLayout,
  frame: SheetFrame,
  size: Size,
  faces: FaceFrame | null,
  fontFile: string | null,
): string {
  const g = layout.segments[frame.segment]!
  const out = OUTPUT_SIZES[layout.aspect]
  const previewW = Math.round((TILE_H * out.width) / out.height / 2) * 2
  const rects = cropRects(layout, frame.segment, size)
  const colors = ['0x22d3ee', '0xf472b6']
  const draw: string[] = []
  for (const f of faces?.faces ?? []) {
    const x = Math.round(f.x * size.width)
    const y = Math.round(f.y * size.height)
    const label = f.jawOpen !== undefined ? ` j${f.jawOpen.toFixed(2)}` : ''
    draw.push(
      `drawbox=x=${x}:y=${y}:w=${Math.round(f.w * size.width)}:h=${Math.round(f.h * size.height)}:color=yellow@0.8:t=1`,
    )
    if (fontFile && label) {
      draw.push(
        `drawtext=fontfile=${fontFile}:text='${escapeText(label.trim())}':x=${x}:y=${Math.max(0, y - 12)}:fontsize=11:fontcolor=yellow`,
      )
    }
  }
  rects.forEach((r, i) => {
    draw.push(`drawbox=x=${r.x}:y=${r.y}:w=${r.w}:h=${r.h}:color=${colors[i]}:t=3`)
  })
  if (fontFile) {
    draw.push(
      `drawtext=fontfile=${fontFile}:text='${escapeText(frame.label)}':x=6:y=6:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=4`,
    )
  }
  const annotated = draw.length ? draw.join(',') : 'null'

  let preview: string
  if (g.layout === 'single' && rects[0]) {
    const r = rects[0]
    preview = `[b]crop=${r.w}:${r.h}:${r.x}:${r.y},scale=${previewW}:${TILE_H}[p]`
  } else if (g.layout === 'split' && rects[0] && rects[1]) {
    const [a, b] = rects
    preview =
      `[b]split[b1][b2];[b1]crop=${a.w}:${a.h}:${a.x}:${a.y},scale=${previewW}:${TILE_H / 2}[t];` +
      `[b2]crop=${b.w}:${b.h}:${b.x}:${b.y},scale=${previewW}:${TILE_H / 2}[u];[t][u]vstack[p]`
  } else {
    preview =
      `[b]split[f1][f2];[f1]scale=${previewW}:${TILE_H},gblur=sigma=12[bg];` +
      `[f2]scale=${previewW}:-2[fg];[bg][fg]overlay=0:(H-h)/2[p]`
  }
  return `[0:v]scale=${size.width}:${size.height},split[a][b];[a]${annotated}[a2];${preview};[a2][p]hstack[out]`
}

/**
 * Renders the sheet(s): one PNG per `perSheet` tiles in two columns. Returns the files.
 * `fontsDir` (optional) holds a TTF for the labels; ffmpeg runs there so the font path
 * is a plain relative name (safe on Windows).
 */
export async function renderLayoutSheet(opts: {
  ffmpeg: string
  preview: string
  previewSize: Size
  layout: ClipLayout
  faces: readonly FaceFrame[]
  outDir: string
  name: string
  fontsDir?: string
  perSheet?: number
}): Promise<string[]> {
  const work = path.join(opts.outDir, `.${opts.name}-tiles`)
  await fs.promises.rm(work, { recursive: true, force: true })
  await fs.promises.mkdir(work, { recursive: true })
  const font =
    opts.fontsDir && fs.existsSync(opts.fontsDir)
      ? (fs.readdirSync(opts.fontsDir).find((f) => /semibold\.ttf$/i.test(f)) ??
        fs.readdirSync(opts.fontsDir).find((f) => f.endsWith('.ttf')) ??
        null)
      : null
  const frames = sheetFrames(opts.layout)
  const tiles: string[] = []
  for (const [i, fr] of frames.entries()) {
    const tile = path.join(work, `tile-${String(i).padStart(3, '0')}.png`)
    await runFfmpeg(
      opts.ffmpeg,
      [
        '-ss',
        fr.t.toFixed(3),
        '-i',
        opts.preview,
        '-frames:v',
        '1',
        '-filter_complex',
        tileFilter(opts.layout, fr, opts.previewSize, nearestFaces(opts.faces, fr.t), font),
        '-map',
        '[out]',
        tile,
      ],
      { cwd: font ? opts.fontsDir : undefined },
    )
    tiles.push(tile)
  }
  const per = opts.perSheet ?? 12
  const sheets: string[] = []
  for (let s = 0; s * per < tiles.length; s++) {
    const chunk = tiles.slice(s * per, (s + 1) * per)
    const list = path.join(work, `list-${s}.txt`)
    await fs.promises.writeFile(
      list,
      chunk.map((f) => `file '${path.basename(f)}'`).join('\n'),
      'utf8',
    )
    const sheet = path.join(opts.outDir, `${opts.name}-${s + 1}.png`)
    const rows = Math.ceil(chunk.length / 2)
    await runFfmpeg(
      opts.ffmpeg,
      [
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        path.basename(list),
        '-vf',
        `tile=2x${rows}:padding=4:color=0x202020`,
        '-frames:v',
        '1',
        path.resolve(sheet),
      ],
      { cwd: work },
    )
    sheets.push(sheet)
  }
  await fs.promises.rm(work, { recursive: true, force: true })
  return sheets
}
