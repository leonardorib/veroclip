/**
 * The render command builder (M3 + M4, PLAN.md §4 "Rendering and encoders", §5).
 * Pure: input → ffmpeg arguments plus the files the job folder must hold. No I/O.
 *
 * Shape of the command:
 *
 * - **One input per kept range,** seeked at the input level (`-ss start -t dur -i src`),
 *   so a clip from the third hour of a source never decodes the first two.
 * - **Each range is cut into pieces** at layout changes (`layoutPieces` in core): with
 *   several pieces the range's video is `split`, and each branch is `trim`med to its
 *   piece. Pieces are in time order, so the branches drain one after another.
 * - **Each piece gets its layout** at full source resolution, then is scaled to the
 *   output size:
 *     - single: `crop` (pixels from core `resolveCrop`, the function the CSS preview
 *       uses: parity is a hard rule) → `scale`;
 *     - split: two crops (top, bottom; panels from core `splitPanels`) → `vstack`;
 *     - fit: the whole frame scaled to the output width (core `fitPlacement`), over the
 *       centered cover crop blurred with `gblur` (never `boxblur`, which is GPL-only)
 *       at quarter size and dimmed.
 * - **Pieces of a range are concatenated (video only); then ranges are concatenated
 *   with their audio,** so A/V sync resets at every cut and never drifts. Each range's
 *   audio gets a few-millisecond fade in and out, so cuts don't click.
 * - **Captions** are burned in after the concat, on the output timeline, by libass in
 *   the same pass: `subtitles=captions.ass:fontsdir=fonts`, relative to ffmpeg's
 *   working directory (the job folder). An absolute Windows path (`C:\…`) in a filter
 *   string breaks on the drive colon, so none ever goes there.
 * - **Output:** 8-bit yuv420p BT.709 (HDR/10-bit sources are converted), H.264 through
 *   the detected OS/hardware encoder, AAC 192k stereo 48 kHz, `+faststart`.
 */
import path from 'node:path'
import {
  type AspectId,
  type ClipLayout,
  cropAspects,
  FIT_BACKGROUND,
  fitPlacement,
  type LayoutPiece,
  layoutPieces,
  type MediaInfo,
  normalizeRanges,
  outputDuration,
  type Range,
  resolveCrop,
  type Size,
  scaledOutputSize,
  splitPanels,
} from '@veroclip/core'
import { h264EncoderArgs, type VideoEncoder } from '../media/encoders'

/** Quality presets: the output width relative to the 1080-wide base sizes. */
export const QUALITY_SCALES = { high: 1, standard: 2 / 3 } as const
export type QualityId = keyof typeof QUALITY_SCALES

/** Audio fade at every range boundary, in seconds (removes clicks at cuts). */
export const CUT_FADE_SEC = 0.006

export const AUDIO_BITRATE_KBPS = 192

/** Keyframe interval of the export, in seconds. */
export const EXPORT_GOP_SEC = 2

/** Captions file and fonts folder names, relative to the job folder (ffmpeg's cwd). */
export const CAPTIONS_FILE = 'captions.ass'
export const FONTS_DIR = 'fonts'

/** Color properties of the source's video stream (from ffprobe). */
export interface SourceColor {
  pixFmt?: string
  space?: string
  transfer?: string
  primaries?: string
}

export interface RenderCaptions {
  /** The ASS file's text. Its times must be on the OUTPUT timeline (`generateAss` maps them). */
  ass: string
  /** Absolute folder holding the caption fonts (copied into the job folder). */
  fontsDir: string
  /** Font file names inside `fontsDir`. */
  fontFiles: readonly string[]
}

export interface RenderInput {
  /** Absolute path of the source video (only ever an `-i` argument, never in a filter). */
  source: string
  info: MediaInfo
  streams: { video: number; audio: number | null }
  /**
   * When the first video frame comes on the file's timeline (probe `videoStartSec`).
   * A range that starts before it gets the first frame held until the picture begins,
   * so sound and picture keep their source timing.
   */
  videoStartSec?: number
  /** The clip's kept source ranges (D-023). */
  ranges: readonly Range[]
  layout: Pick<ClipLayout, 'aspect' | 'segments'>
  quality: QualityId
  encoder: VideoEncoder
  captions?: RenderCaptions | null
  color?: SourceColor
  /** Where ffmpeg writes (the runner's temporary name), absolute. */
  output: string
}

/** A file the runner creates in the job folder before starting ffmpeg. */
export type JobFile = { path: string; content: string } | { path: string; copyFrom: string }

export interface RenderPlan {
  args: string[]
  files: JobFile[]
  /** Output duration in seconds (the sum of the kept ranges). */
  durationSec: number
  size: Size
  fps: string
  videoBitrateKbps: number
  pieces: LayoutPiece[]
}

/** A seconds value for ffmpeg arguments and filter options (µs precision, no exponent). */
export function sec(n: number): string {
  const s = Math.max(0, n).toFixed(6)
  return s.replace(/\.?0+$/, '') || '0'
}

const COMMON_RATES: [number, string][] = [
  [23.976, '24000/1001'],
  [24, '24'],
  [25, '25'],
  [29.97, '30000/1001'],
  [30, '30'],
  [48, '48'],
  [50, '50'],
  [59.94, '60000/1001'],
  [60, '60'],
]

/** The export frame rate: the source's, snapped to a standard rate, at most 60. */
export function outputFps(fps: number): string {
  const f = Number.isFinite(fps) && fps > 0 ? Math.min(60, fps) : 30
  let best: [number, string] | null = null
  for (const [rate, id] of COMMON_RATES) {
    const d = Math.abs(f - rate) / rate
    if (d < 0.0008 && (!best || d < best[0])) best = [d, id]
  }
  return best ? best[1] : sec(Math.round(f * 1000) / 1000)
}

function fpsValue(id: string): number {
  const [n, d] = id.split('/').map(Number)
  return d ? n! / d : n!
}

/** Video bitrate for an output size: about 9 Mbps for 1080×1920 at 30 fps. */
export function videoBitrateKbps(size: Size, fps: number): number {
  const base = 9000 * ((size.width * size.height) / (1080 * 1920))
  const motion = fps > 40 ? 1.25 : 1
  return Math.max(1500, Math.round((base * motion) / 100) * 100)
}

const BT2020 = /bt2020/
const HIGH_BIT = /(p10|p12|p16|10le|10be|12le|12be)/

/**
 * Filters that bring any source into 8-bit BT.709 before the layout. 10-bit SDR only
 * needs the bit depth reduced (`scale` does it later); BT.2020 sources are converted
 * with `colorspace`. PQ/HLG (HDR) transfer isn't tone mapped: the LGPL build has no
 * zscale/libplacebo, so HDR comes out dim and flat but with correct hues.
 */
export function colorFilters(color: SourceColor | undefined): string[] {
  if (!color) return []
  const wide = BT2020.test(color.primaries ?? '') || BT2020.test(color.space ?? '')
  if (!wide) return []
  const bits12 = /12/.test(color.pixFmt ?? '')
  const itrc = bits12 ? 'bt2020-12' : 'bt2020-10'
  const fmt = HIGH_BIT.test(color.pixFmt ?? '') ? 'yuv420p10' : 'yuv420p'
  return [`format=${fmt}`, `colorspace=all=bt709:iall=bt2020:itrc=${itrc}:format=yuv420p`]
}

const SCALE_FLAGS = 'flags=lanczos'
const OUT_COLOR = 'out_color_matrix=bt709:out_range=tv'
/**
 * Writes BT.709 limited range into the H.264 stream itself (its VUI). The container flags
 * alone aren't enough: h264_amf ignores them and leaves the VUI empty, and decoders then
 * assume BT.601 (saturated colors wash out). Same values as the -color_* flags below.
 */
const VUI_BT709 =
  'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0'

function cropFilter(r: { x: number; y: number; w: number; h: number }): string {
  return `crop=${r.w}:${r.h}:${r.x}:${r.y}`
}

/**
 * The filter chain for one piece: `[in]` (a source-resolution frame) → `[out]` (the
 * output size). Returns the chain text, which may contain internal labels.
 */
export function layoutFilter(
  piece: Pick<LayoutPiece, 'layout' | 'crops'>,
  src: Size,
  out: Size,
  inLabel: string,
  outLabel: string,
): string {
  const tag = outLabel.replace(/[[\]]/g, '')
  if (piece.layout === 'single') {
    const crop = piece.crops[0] ?? { cx: 0.5, cy: 0.5 }
    const r = resolveCrop(src, cropAspects('single', out)[0]!, crop)
    return `${inLabel}${cropFilter(r)},scale=${out.width}:${out.height}:${SCALE_FLAGS}:${OUT_COLOR},setsar=1${outLabel}`
  }
  if (piece.layout === 'split') {
    const panels = splitPanels(out)
    const aspects = cropAspects('split', out)
    const parts = [`${inLabel}split=2[${tag}_t][${tag}_b]`]
    panels.forEach((panel, i) => {
      const crop = piece.crops[i] ?? { cx: i === 0 ? 0.25 : 0.75, cy: 0.5 }
      const r = resolveCrop(src, aspects[i]!, crop)
      const name = i === 0 ? 't' : 'b'
      parts.push(
        `[${tag}_${name}]${cropFilter(r)},scale=${panel.width}:${panel.height}:${SCALE_FLAGS}:${OUT_COLOR},setsar=1[${tag}_${name}s]`,
      )
    })
    parts.push(`[${tag}_ts][${tag}_bs]vstack=inputs=2${outLabel}`)
    return parts.join(';')
  }
  // fit: the whole frame over a blurred, dimmed cover crop of itself.
  const fg = fitPlacement(src, out)
  const cover = resolveCrop(src, out.width / out.height, { cx: 0.5, cy: 0.5 })
  const small = { width: evenAtLeast2(out.width / 4), height: evenAtLeast2(out.height / 4) }
  const sigma = Math.max(1, Math.round(FIT_BACKGROUND.blur * small.width * 10) / 10)
  const dim = FIT_BACKGROUND.brightness
  return [
    `${inLabel}split=2[${tag}_bg][${tag}_fg]`,
    `[${tag}_bg]${cropFilter(cover)},scale=${small.width}:${small.height}:flags=bilinear,gblur=sigma=${sigma},lutyuv=y=(val-16)*${dim}+16,scale=${out.width}:${out.height}:flags=bilinear:${OUT_COLOR},setsar=1[${tag}_bgs]`,
    `[${tag}_fg]scale=${fg.w}:${fg.h}:${SCALE_FLAGS}:${OUT_COLOR},setsar=1[${tag}_fgs]`,
    `[${tag}_bgs][${tag}_fgs]overlay=${fg.x}:${fg.y}:format=yuv420,setsar=1${outLabel}`,
  ].join(';')
}

function evenAtLeast2(n: number): number {
  return Math.max(2, Math.round(n / 2) * 2)
}

export function buildRenderPlan(input: RenderInput): RenderPlan {
  const ranges = normalizeRanges(input.ranges)
  if (ranges.length === 0) throw new Error('a clip needs at least one kept range')
  const src: Size = { width: input.info.width, height: input.info.height }
  const out = scaledOutputSize(input.layout.aspect as AspectId, QUALITY_SCALES[input.quality])
  const fps = outputFps(input.info.fps)
  const fpsNum = fpsValue(fps)
  const pieces = layoutPieces(ranges, input.layout.segments, {
    minPieceSec: Math.max(0.1, 3 / fpsNum),
  })
  const durationSec = outputDuration(ranges)
  const bitrate = videoBitrateKbps(out, fpsNum)
  const hasAudio = input.streams.audio !== null
  const pre = colorFilters(input.color)

  const args: string[] = []
  ranges.forEach(([s, e]) => {
    args.push('-ss', sec(s), '-t', sec(e - s), '-i', input.source)
  })

  const graph: string[] = []
  ranges.forEach(([s, e], i) => {
    const mine = pieces.filter((p) => p.rangeIndex === i)
    let vIn = `[${i}:${input.streams.video}]`
    // The picture starts after this range does (it began later than the sound): hold its
    // first frame, or `setpts=PTS-STARTPTS` below would pull the picture ahead of the sound.
    const gap = (input.videoStartSec ?? 0) - s
    if (gap >= 0.5 / fpsNum) {
      graph.push(
        `${vIn}setpts=PTS-STARTPTS,tpad=start_duration=${sec(gap)}:start_mode=clone[r${i}pad]`,
      )
      vIn = `[r${i}pad]`
    }
    const prep = (extra: string[]) => [...extra, 'setpts=PTS-STARTPTS', ...pre].join(',')
    if (mine.length === 1) {
      const chain = prep([`trim=end=${sec(e - s)}`])
      graph.push(`${vIn}${chain}[r${i}in]`)
      graph.push(layoutFilter(mine[0]!, src, out, `[r${i}in]`, `[r${i}v]`))
    } else {
      graph.push(`${vIn}split=${mine.length}${mine.map((_, k) => `[r${i}s${k}]`).join('')}`)
      mine.forEach((p, k) => {
        // Trim points are relative to the range's start (the input was seeked there).
        const a = p.srcStart - s
        const b = p.srcEnd - s
        const trim = k === 0 ? `trim=end=${sec(b)}` : `trim=start=${sec(a)}:end=${sec(b)}`
        graph.push(`[r${i}s${k}]${prep([trim])}[r${i}p${k}in]`)
        graph.push(layoutFilter(p, src, out, `[r${i}p${k}in]`, `[r${i}p${k}]`))
      })
      graph.push(
        `${mine.map((_, k) => `[r${i}p${k}]`).join('')}concat=n=${mine.length}:v=1:a=0[r${i}v]`,
      )
    }
    if (hasAudio) {
      const d = e - s
      const fade = Math.min(CUT_FADE_SEC, d / 4)
      graph.push(
        `[${i}:${input.streams.audio}]aresample=48000:async=1:first_pts=0,atrim=end=${sec(d)},asetpts=PTS-STARTPTS,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,afade=t=in:d=${sec(fade)},afade=t=out:st=${sec(d - fade)}:d=${sec(fade)}[r${i}a]`,
      )
    }
  })

  const n = ranges.length
  const catInputs = ranges.map((_, i) => (hasAudio ? `[r${i}v][r${i}a]` : `[r${i}v]`)).join('')
  if (n === 1) {
    graph.push(`[r0v]null[vcat]`)
    if (hasAudio) graph.push(`[r0a]anull[aout]`)
  } else {
    graph.push(
      `${catInputs}concat=n=${n}:v=1:a=${hasAudio ? 1 : 0}[vcat]${hasAudio ? '[aout]' : ''}`,
    )
  }

  const post = [`fps=${fps}`, 'setsar=1', 'format=yuv420p']
  const files: JobFile[] = []
  if (input.captions) {
    files.push({ path: CAPTIONS_FILE, content: input.captions.ass })
    for (const f of input.captions.fontFiles) {
      files.push({
        path: `${FONTS_DIR}/${f}`,
        copyFrom: path.join(input.captions.fontsDir, f),
      })
    }
    post.push(`subtitles=${CAPTIONS_FILE}:fontsdir=${FONTS_DIR}`)
  }
  graph.push(`[vcat]${post.join(',')}[vout]`)

  args.push('-filter_complex', graph.join(';'), '-map', '[vout]')
  if (hasAudio) args.push('-map', '[aout]')
  args.push(
    '-sn',
    '-dn',
    ...h264EncoderArgs(input.encoder, { bitrateKbps: bitrate }),
    '-g',
    String(Math.max(1, Math.round(fpsNum * EXPORT_GOP_SEC))),
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
    '-colorspace',
    'bt709',
    '-color_range',
    'tv',
    '-bsf:v',
    VUI_BT709,
  )
  if (hasAudio) {
    args.push('-c:a', 'aac', '-b:a', `${AUDIO_BITRATE_KBPS}k`, '-ar', '48000', '-ac', '2')
  }
  args.push('-movflags', '+faststart', '-f', 'mp4', input.output)
  return { args, files, durationSec, size: out, fps, videoBitrateKbps: bitrate, pieces }
}

/** Rough size of the finished file in bytes, for the free-space check. */
export function estimateOutputBytes(plan: Pick<RenderPlan, 'durationSec' | 'videoBitrateKbps'>) {
  const kbps = plan.videoBitrateKbps * 1.5 + AUDIO_BITRATE_KBPS
  return Math.ceil((kbps * 1000 * plan.durationSec) / 8)
}
