/**
 * The clip preview (design.md §3–4, PLAN.md §5): the project's 360p preview copy, framed
 * the way the export will frame it, with the caption overlay on top.
 *
 * One `<video>` decodes the preview copy; a `<canvas>` with the output's aspect draws
 * the rectangles from `previewDrawOps` (@veroclip/core) for the layout under the
 * playhead on every presented frame (`requestVideoFrameCallback`), and after every
 * seek. Those rectangles come from the same functions the ffmpeg export uses, so the
 * preview and the export show the same pixels. The fit layout's background is drawn the
 * way the export draws it: a quarter-size copy, blurred, dimmed and scaled up.
 *
 * Playback follows the clip's kept ranges (D-023): reaching the end of a range jumps to
 * the next one, and the clip end pauses. Every time here is a SOURCE time; the output
 * time comes from `sourceToOutput` (one mapping, in @veroclip/core).
 *
 * The same component is the live preview on the Clips screen's cards, with the same
 * captions. A card is 9:16; a 1:1 or 4:5 clip is letterboxed in it, and its captions sit
 * on the video, not on the whole card.
 */
import {
  type ClipLayout,
  type LayoutPiece,
  layoutPieces,
  OUTPUT_SIZES,
  previewDrawOps,
  previewFps,
  type Range,
  type Size,
  sourceToOutput,
} from '@veroclip/core'
import {
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { CaptionOverlay } from '@/components/caption-overlay'
import { cn } from '@/lib/utils'
import {
  type CanvasDraw,
  canvasDraws,
  canvasSizeFor,
  layoutAt,
  lumaDimMatrix,
  playbackStep,
} from './preview-math'

export interface ClipPreviewHandle {
  play(): void
  pause(): void
  toggle(): void
  /** Seeks to a source time; resolves once that frame is drawn. */
  seekSource(t: number): Promise<void>
  isPlaying(): boolean
  video(): HTMLVideoElement | null
  canvas(): HTMLCanvasElement | null
}

export interface ClipPreviewProps {
  /** The preview copy's `veroclip-media:` URL. */
  src: string
  /** The source's display size (crops are in source pixels); null = the preview copy's own size. */
  sourceSize: Size | null
  fps?: number
  ranges: readonly Range[]
  layout: Pick<ClipLayout, 'aspect' | 'segments'>
  /** Captions (ASS on the output timeline); null for none. */
  ass?: string | null
  /**
   * While set, the captions show no earlier than this output time. A card that hasn't
   * played shows its first caption on the still frame (the clip starts a moment before
   * its first word).
   */
  captionHold?: number | null
  muted?: boolean
  /** Where the video starts (source seconds). Default: the clip start. */
  startAt?: number
  /** Every frame shown and every seek, in source seconds. */
  onTime?(t: number): void
  onPlayingChange?(playing: boolean): void
  onVideo?(video: HTMLVideoElement | null): void
  /** The preview copy can't be played (missing or unreadable). */
  onError?(): void
  className?: string
  ref?: Ref<ClipPreviewHandle>
}

/** A scratch canvas, reused across frames. */
function scratch(cache: Map<string, HTMLCanvasElement>, key: string, w: number, h: number) {
  let c = cache.get(key)
  if (!c) {
    c = document.createElement('canvas')
    cache.set(key, c)
  }
  if (c.width !== w) c.width = w
  if (c.height !== h) c.height = h
  return c
}

/**
 * An SVG filter that dims luma only, like the export's `lutyuv` (see `lumaDimMatrix`).
 * Added to the document once per brightness; returns its id for `ctx.filter = url(#id)`.
 */
function lumaDimFilter(brightness: number): string {
  const id = `veroclip-luma-dim-${Math.round(brightness * 1000)}`
  if (document.getElementById(id)) return id
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  svg.setAttribute('aria-hidden', 'true')
  svg.style.position = 'absolute'
  const filter = document.createElementNS(ns, 'filter')
  filter.id = id
  // The export works on gamma-encoded values; so must the matrix (not linear light).
  filter.setAttribute('color-interpolation-filters', 'sRGB')
  const matrix = document.createElementNS(ns, 'feColorMatrix')
  matrix.setAttribute('type', 'matrix')
  matrix.setAttribute('values', lumaDimMatrix(brightness).join(' '))
  filter.appendChild(matrix)
  svg.appendChild(filter)
  document.body.appendChild(svg)
  return id
}

/** The fit layout's background, like the export: quarter size, edge-clamped blur, dimmed. */
function drawBlurred(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  d: CanvasDraw,
  cache: Map<string, HTMLCanvasElement>,
): void {
  const { small, sigma, brightness } = d.blur!
  const pad = Math.ceil(sigma * 3)
  const tmp = scratch(cache, 'pad', small.width + 2 * pad, small.height + 2 * pad)
  const t = tmp.getContext('2d')!
  t.drawImage(video, d.sx, d.sy, d.sw, d.sh, pad, pad, small.width, small.height)
  // Repeat the edge pixels into the padding so the blur doesn't darken the borders.
  t.drawImage(tmp, pad, pad, 1, small.height, 0, pad, pad, small.height)
  t.drawImage(
    tmp,
    pad + small.width - 1,
    pad,
    1,
    small.height,
    pad + small.width,
    pad,
    pad,
    small.height,
  )
  t.drawImage(tmp, 0, pad, tmp.width, 1, 0, 0, tmp.width, pad)
  t.drawImage(tmp, 0, pad + small.height - 1, tmp.width, 1, 0, pad + small.height, tmp.width, pad)
  const blurred = scratch(cache, 'blur', small.width, small.height)
  const b = blurred.getContext('2d')!
  b.filter = `blur(${sigma}px) url(#${lumaDimFilter(brightness)})`
  b.drawImage(tmp, -pad, -pad)
  b.filter = 'none'
  ctx.drawImage(blurred, 0, 0, small.width, small.height, d.dx, d.dy, d.dw, d.dh)
}

export function ClipPreview({
  src,
  sourceSize,
  fps,
  ranges,
  layout,
  ass,
  captionHold,
  muted,
  startAt,
  onTime,
  onPlayingChange,
  onVideo,
  onError,
  className,
  ref,
}: ClipPreviewProps) {
  const boxRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  const scratchCache = useRef(new Map<string, HTMLCanvasElement>())
  const pieces = useMemo<LayoutPiece[]>(
    () => layoutPieces(ranges, layout.segments),
    [ranges, layout.segments],
  )
  const latest = useRef({
    ranges,
    layout,
    sourceSize,
    fps,
    pieces,
    captionHold,
    onTime,
    onPlayingChange,
  })
  latest.current = {
    ranges,
    layout,
    sourceSize,
    fps,
    pieces,
    captionHold,
    onTime,
    onPlayingChange,
  }
  /** The video's box in the panel (CSS px): where the captions go. */
  const [frame, setFrame] = useState<Size | null>(null)
  const seekWaiters = useRef<(() => void)[]>([])

  const draw = useCallback(
    (t: number) => {
      const v = video
      const c = canvasRef.current
      if (!v || !c || v.readyState < 2 || !v.videoWidth) return
      const ctx = c.getContext('2d')
      if (!ctx) return
      const { ranges, layout, sourceSize, pieces } = latest.current
      const vs = { width: v.videoWidth, height: v.videoHeight }
      const src = sourceSize ?? vs
      const out = OUTPUT_SIZES[layout.aspect]
      const governing = layoutAt(ranges, layout.segments, pieces, t)
      const draws = canvasDraws(previewDrawOps(src, out, governing), src, vs, out, {
        width: c.width,
        height: c.height,
      })
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, c.width, c.height)
      for (const d of draws) {
        if (d.blur) drawBlurred(ctx, v, d, scratchCache.current)
        else ctx.drawImage(v, d.sx, d.sy, d.sw, d.sh, d.dx, d.dy, d.dw, d.dh)
      }
    },
    [video],
  )

  // Every frame (and every seek): draw it, follow the kept ranges, report the time.
  useEffect(() => {
    const v = video
    if (!v) return
    let stopped = false
    let handle = 0
    /**
     * The last range start jumped to, until playback runs inside a range again. A second
     * jump to the same start in a row would mean the frame shown there still reads as
     * before it (a preview copy with an unexpected frame rate): play on instead of
     * seeking again on every frame.
     */
    let jumpedTo: number | null = null
    const follow = (t: number) => {
      const fps = latest.current.fps || 30
      const next = playbackStep(latest.current.ranges, t, 1 / fps, 1 / previewFps(fps))
      if (next.kind === 'jump') {
        if (next.to !== jumpedTo) {
          jumpedTo = next.to
          v.currentTime = next.to
        }
      } else {
        jumpedTo = null
        if (next.kind === 'end') v.pause()
      }
    }
    const step = (t: number) => {
      draw(t)
      if (!v.paused && !v.seeking) follow(t)
      latest.current.onTime?.(t)
    }
    const onFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
      if (stopped) return
      step(meta.mediaTime)
      handle = v.requestVideoFrameCallback(onFrame)
    }
    const onSeeked = () => {
      step(v.currentTime)
      const waiters = seekWaiters.current.splice(0)
      for (const w of waiters) w()
    }
    // A backup for the range jumps in case frames aren't presented (a hidden window).
    const onTimeUpdate = () => {
      if (!v.paused && !v.seeking) follow(v.currentTime)
    }
    const onPlay = () => {
      jumpedTo = null
      latest.current.onPlayingChange?.(true)
    }
    const onPause = () => latest.current.onPlayingChange?.(false)
    handle = v.requestVideoFrameCallback(onFrame)
    v.addEventListener('seeked', onSeeked)
    v.addEventListener('loadeddata', onSeeked)
    v.addEventListener('timeupdate', onTimeUpdate)
    v.addEventListener('play', onPlay)
    v.addEventListener('pause', onPause)
    return () => {
      stopped = true
      v.cancelVideoFrameCallback(handle)
      v.removeEventListener('seeked', onSeeked)
      v.removeEventListener('loadeddata', onSeeked)
      v.removeEventListener('timeupdate', onTimeUpdate)
      v.removeEventListener('play', onPlay)
      v.removeEventListener('pause', onPause)
    }
  }, [video, draw])

  // Start at the clip start (or `startAt`) once the preview copy is loaded.
  const startTime = startAt ?? ranges[0]?.[0] ?? 0
  const startRef = useRef(startTime)
  startRef.current = startTime
  /**
   * The last seek asked for. It wins over the start time: `readyState` can reach 1 before
   * `loadedmetadata` is dispatched (seen on Windows), so a seek made in between would
   * otherwise be undone by the start seek.
   */
  const requestedSeek = useRef<number | null>(null)
  useEffect(() => {
    const v = video
    if (!v) return
    const onMeta = () => {
      v.currentTime = requestedSeek.current ?? startRef.current
    }
    if (v.readyState >= 1) onMeta()
    else v.addEventListener('loadedmetadata', onMeta, { once: true })
    return () => v.removeEventListener('loadedmetadata', onMeta)
  }, [video])

  // The canvas follows the panel's size (sharp on high-DPI screens, never above the output).
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new format resizes the canvas
  useEffect(() => {
    const box = boxRef.current
    const c = canvasRef.current
    if (!box || !c) return
    const resize = () => {
      const out = OUTPUT_SIZES[latest.current.layout.aspect]
      const avail = { width: box.clientWidth, height: box.clientHeight }
      const w = Math.min(avail.width, (avail.height * out.width) / out.height)
      setFrame((f) =>
        f && f.width === w && f.height === (w * out.height) / out.width
          ? f
          : { width: w, height: (w * out.height) / out.width },
      )
      const size = canvasSizeFor(avail, out, window.devicePixelRatio || 1)
      if (c.width !== size.width || c.height !== size.height) {
        c.width = size.width
        c.height = size.height
        if (video) draw(video.currentTime)
      }
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(box)
    return () => ro.disconnect()
  }, [video, draw, layout.aspect])

  // Edits while paused (a crop drag, a trim, a new format) redraw the current frame.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these props are the trigger (draw reads them from `latest`)
  useEffect(() => {
    if (video) draw(video.currentTime)
  }, [video, draw, ranges, layout, sourceSize])

  useEffect(() => {
    onVideo?.(video)
  }, [video, onVideo])

  const seekSource = useCallback(
    (t: number) =>
      new Promise<void>((resolve) => {
        const v = video
        if (!v) return resolve()
        seekWaiters.current.push(resolve)
        requestedSeek.current = t
        if (v.readyState >= 1) v.currentTime = t
      }),
    [video],
  )

  const play = useCallback(() => {
    const v = video
    if (!v) return
    const { ranges } = latest.current
    const fps = latest.current.fps || 30
    const next = playbackStep(ranges, v.currentTime, 1 / fps, 1 / previewFps(fps))
    if (next.kind === 'end') v.currentTime = ranges[0]?.[0] ?? 0
    else if (next.kind === 'jump') v.currentTime = next.to
    v.play().catch(() => {})
  }, [video])

  useImperativeHandle(
    ref,
    () => ({
      play,
      pause: () => video?.pause(),
      toggle: () => {
        if (!video) return
        if (video.paused) play()
        else video.pause()
      },
      seekSource,
      isPlaying: () => !!video && !video.paused,
      video: () => video,
      canvas: () => canvasRef.current,
    }),
    [video, play, seekSource],
  )

  const toOutputTime = useCallback((t: number) => {
    const out = sourceToOutput(latest.current.ranges, t)
    const hold = latest.current.captionHold
    return out === null || hold == null ? out : Math.max(out, hold)
  }, [])

  return (
    <div ref={boxRef} className={cn('relative overflow-hidden bg-black', className)}>
      {/* Decoded only; the canvas shows it. Kept tiny but rendered so frames are presented. */}
      <video
        ref={setVideo}
        src={src}
        crossOrigin="anonymous"
        preload="auto"
        playsInline
        muted={muted}
        onError={onError}
        className="pointer-events-none absolute top-0 left-0 size-0.5"
      />
      {/* Letterboxed when the box doesn't have the output's aspect (a 1:1 clip in a card). */}
      <div className="absolute inset-0 flex items-center justify-center">
        <canvas ref={canvasRef} className="max-h-full max-w-full" data-testid="preview-canvas" />
      </div>
      {ass ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="relative shrink-0" style={frame ?? { width: '100%', height: '100%' }}>
            <CaptionOverlay ass={ass} video={video} toOutputTime={toOutputTime} />
          </div>
        </div>
      ) : null}
    </div>
  )
}
