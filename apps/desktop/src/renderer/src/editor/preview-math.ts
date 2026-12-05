/**
 * Pure helpers for the clip preview and the timeline (no DOM, unit-tested).
 *
 * The preview draws the rectangles from `previewDrawOps` (@veroclip/core), built from the
 * same functions as the ffmpeg export, so the preview and the export frame the same
 * pixels (PLAN.md §5 "Preview/export parity"). These helpers only pick the layout under
 * the playhead, scale those rectangles to the preview copy and the canvas, and step the
 * playback through the clip's kept ranges (D-023).
 */
import {
  type ClipLayout,
  DEFAULT_LAYOUT,
  type DrawOp,
  type LayoutKind,
  type LayoutPiece,
  type LayoutSegment,
  mapSpanToOutput,
  type Range,
  type Size,
  segmentIndexAt,
  sourceToOutput,
} from '@veroclip/core'

type Governing = Pick<LayoutSegment, 'layout' | 'crops'>

/** The piece that covers output time `t` (the last one at the very end). */
export function pieceAtOutput(pieces: readonly LayoutPiece[], t: number): LayoutPiece | null {
  for (const p of pieces) if (t >= p.outStart && t < p.outEnd) return p
  const last = pieces[pieces.length - 1]
  return last && t >= last.outEnd - 1e-6 ? last : (pieces[0] ?? null)
}

/**
 * What the preview draws at source time `t`. Inside the kept ranges it's the render's own
 * piece (so the preview merges slivers exactly like the export); outside them (a removed
 * sentence the user is looking at) it's the segment under `t`.
 */
export function layoutAt(
  ranges: readonly Range[],
  segments: readonly LayoutSegment[],
  pieces: readonly LayoutPiece[],
  t: number,
): Governing {
  const out = sourceToOutput(ranges, t)
  if (out !== null) {
    const p = pieceAtOutput(pieces, out)
    if (p) return p
  }
  const seg = segments.length ? segments[segmentIndexAt({ segments } as ClipLayout, t)] : null
  return seg ?? DEFAULT_LAYOUT
}

export type PlaybackStep =
  | { kind: 'play' }
  | { kind: 'jump'; to: number }
  | { kind: 'end'; at: number }

/**
 * Where playback goes from source time `t`: keep playing inside a kept range, jump over a
 * cut to the next range, or stop at the end. `frameSec` is one source frame: a range is
 * left once the next frame would fall after its end (the export drops that frame too).
 *
 * `leadSec` is one frame of the preview copy. After a seek to a range start, the frame
 * shown is the one covering that moment, which usually begins a little earlier: it
 * counts as the range's start. Without that slack, playback would seek to the start
 * again on every frame and never move (a frozen picture and a buzz of audio).
 */
export function playbackStep(
  ranges: readonly Range[],
  t: number,
  frameSec: number,
  leadSec = 0,
): PlaybackStep {
  const margin = frameSec * 0.5
  for (let i = 0; i < ranges.length; i++) {
    const [s, e] = ranges[i]!
    if (t < s - leadSec - 1e-6) return { kind: 'jump', to: s }
    if (t + margin < e) return { kind: 'play' }
  }
  const last = ranges[ranges.length - 1]
  return { kind: 'end', at: last ? last[1] : t }
}

/** One `drawImage` call: source rectangle in video pixels, destination in canvas pixels. */
export interface CanvasDraw {
  sx: number
  sy: number
  sw: number
  sh: number
  dx: number
  dy: number
  dw: number
  dh: number
  /**
   * The fit layout's background, drawn like the export: scaled down to `small` (output
   * pixels), blurred with `sigma` there, dimmed, then scaled up to the destination.
   */
  blur?: { small: Size; sigma: number; brightness: number }
}

function evenAtLeast2(n: number): number {
  return Math.max(2, Math.round(n / 2) * 2)
}

/**
 * Scales draw operations (source pixels → output pixels) to the preview copy (video
 * pixels) and the canvas (canvas pixels). The preview copy has the source's timeline
 * but a smaller frame, so source rectangles scale by `video / source`.
 */
export function canvasDraws(
  ops: readonly DrawOp[],
  source: Size,
  video: Size,
  out: Size,
  canvas: Size,
): CanvasDraw[] {
  const vx = video.width / source.width
  const vy = video.height / source.height
  const kx = canvas.width / out.width
  const ky = canvas.height / out.height
  return ops.map((op) => {
    const d: CanvasDraw = {
      sx: op.src.x * vx,
      sy: op.src.y * vy,
      sw: op.src.w * vx,
      sh: op.src.h * vy,
      dx: op.dst.x * kx,
      dy: op.dst.y * ky,
      dw: op.dst.w * kx,
      dh: op.dst.h * ky,
    }
    if (op.blur) {
      // The export blurs a quarter-size copy (render/plan.ts): same size, same sigma here.
      const small = { width: evenAtLeast2(op.dst.w / 4), height: evenAtLeast2(op.dst.h / 4) }
      d.blur = {
        small,
        sigma: Math.max(1, Math.round(((op.blur * small.width) / op.dst.w) * 10) / 10),
        brightness: op.brightness ?? 1,
      }
    }
    return d
  })
}

/**
 * The fit background's dimming as a 4×5 color matrix (SVG `feColorMatrix`, in sRGB).
 * The export scales luma only (`lutyuv=y=(val-16)*k+16`) and keeps chroma, which in RGB
 * is subtracting (1 − k) × luma from every channel; CSS `brightness(k)` would scale the
 * chroma too and turn saturated colors darker than the export. BT.709 luma weights.
 */
export function lumaDimMatrix(k: number): number[] {
  const w = [0.2126, 0.7152, 0.0722]
  const d = 1 - k
  const row = (c: number) => [...w.map((x, i) => (i === c ? 1 : 0) - d * x), 0, 0]
  return [...row(0), ...row(1), ...row(2), 0, 0, 0, 1, 0]
}

/**
 * The canvas's pixel size: the output aspect fitted in the panel at the screen's pixel
 * ratio, never larger than the output itself.
 */
export function canvasSizeFor(box: Size, out: Size, dpr: number): Size {
  const scale = Math.min((box.width * dpr) / out.width, (box.height * dpr) / out.height, 1)
  return {
    width: Math.max(2, Math.round(out.width * scale)),
    height: Math.max(2, Math.round(out.height * scale)),
  }
}

/** The largest box of `aspect` (width / height) that fits in `avail`. */
export function fitAspect(avail: Size, aspect: number): Size {
  if (avail.width <= 0 || avail.height <= 0) return { width: 0, height: 0 }
  const w = Math.min(avail.width, avail.height * aspect)
  return { width: Math.floor(w), height: Math.floor(w / aspect) }
}

/** `m:ss` (or `h:mm:ss`) for the player and the timeline ruler. */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds + 1e-6))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

/**
 * The sentence the playhead is in: the last one starting at or before `t` (a pause
 * belongs to the sentence before it), looking `lead` seconds ahead so a playhead just
 * before a sentence (a clip start, a cut) points at it. -1 before the first sentence.
 */
export function sentenceIndexAt(
  sentences: readonly { start: number }[],
  t: number,
  lead = 0.3,
): number {
  let lo = 0
  let hi = sentences.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (sentences[mid]!.start <= t + lead + 1e-6) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return found
}

/** A segment as the timeline shows it: its pieces on the output timeline. */
export interface SegmentBlock {
  index: number
  layout: LayoutKind
  outStart: number
  outEnd: number
}

export function segmentBlocks(
  segments: readonly LayoutSegment[],
  ranges: readonly Range[],
): SegmentBlock[] {
  const blocks: SegmentBlock[] = []
  segments.forEach((s, index) => {
    for (const p of mapSpanToOutput(ranges, s.start, s.end)) {
      const last = blocks[blocks.length - 1]
      // A segment that spans a cut shows as one block (its two pieces touch on the output).
      if (last && last.index === index && Math.abs(last.outEnd - p.outStart) < 1e-6) {
        last.outEnd = p.outEnd
      } else {
        blocks.push({ index, layout: s.layout, outStart: p.outStart, outEnd: p.outEnd })
      }
    }
  })
  return blocks
}

/**
 * Draggable boundaries between segments: boundary `i` sits between segment `i` and
 * `i + 1`, at that source time. Only boundaries inside the kept ranges are shown.
 */
export function boundaryHandles(
  segments: readonly LayoutSegment[],
  ranges: readonly Range[],
): { index: number; out: number }[] {
  const handles: { index: number; out: number }[] = []
  for (let i = 0; i < segments.length - 1; i++) {
    const out = sourceToOutput(ranges, segments[i]!.end)
    if (out !== null) handles.push({ index: i, out })
  }
  return handles
}

/** Ruler tick spacing (seconds) for a zoom level, so labels stay about 80 px apart. */
export function rulerStep(pxPerSec: number): number {
  const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600]
  return steps.find((s) => s * pxPerSec >= 80) ?? steps[steps.length - 1]!
}

/**
 * Waveform buckets per kept range, proportional to each range's length, so the peaks of
 * all ranges laid end to end line up with the output timeline.
 */
export function waveformBuckets(ranges: readonly Range[], perSecond: number): number[] {
  return ranges.map(([s, e]) => Math.max(1, Math.round((e - s) * perSecond)))
}
