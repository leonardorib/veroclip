/**
 * Caption overlay for the editor preview (D-013): draws an ASS file with JASSUB (libass in
 * WebAssembly) over the 9:16 preview panel, so the preview matches the burned-in export.
 *
 * Place it inside the (positioned) preview panel; it fills the panel. The ASS's PlayRes
 * (1080×1920 for a vertical export) is scaled to the panel's size, whatever it is.
 *
 * The clock: pass `video` and the overlay follows it frame by frame
 * (requestVideoFrameCallback), mapping the video's time (source seconds) to the output
 * timeline with `toOutputTime` (D-023; return null outside the clip to hide captions).
 * Without a video, drive it with the handle: `ref.current.renderAt(outputSeconds)`.
 *
 * Changing `ass` swaps the captions in place (coalesced, no flicker). Unmounting stops the
 * worker and frees libass's memory.
 */
import { type Ref, useEffect, useImperativeHandle, useRef } from 'react'
import { CaptionRenderer, type CaptionRenderStats } from '@/lib/caption-renderer'
import { cn } from '@/lib/utils'

export interface CaptionOverlayHandle {
  /** Draws the captions at an output-timeline time, in seconds. */
  renderAt(outputTime: number): void
  /** Frame timing, for diagnostics and the performance check. */
  stats(): CaptionRenderStats | null
}

export interface CaptionOverlayProps {
  /** The full ASS file, from `generateAss` in @veroclip/captions. */
  ass: string
  /** A video to follow frame by frame. */
  video?: HTMLVideoElement | null
  /** Source seconds (the video's time) → output seconds, or null when outside the clip. Default: identity. */
  toOutputTime?: (mediaTime: number) => number | null
  className?: string
  onReady?: () => void
  onError?: (error: Error) => void
  ref?: Ref<CaptionOverlayHandle>
}

function toError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e))
}

export function CaptionOverlay({
  ass,
  video,
  toOutputTime,
  className,
  onReady,
  onError,
  ref,
}: CaptionOverlayProps) {
  const boxRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<CaptionRenderer | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const appliedAss = useRef<string | null>(null)
  const latest = useRef({ ass, toOutputTime, onReady, onError })
  latest.current = { ass, toOutputTime, onReady, onError }

  // The engine. A canvas can hand its control to a worker only once, so each engine gets
  // a fresh canvas (React StrictMode mounts effects twice).
  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const canvas = document.createElement('canvas')
    canvas.className = 'absolute inset-0 size-full'
    canvas.dataset.testid = 'caption-overlay-canvas'
    box.appendChild(canvas)
    let engine: CaptionRenderer
    try {
      engine = new CaptionRenderer(canvas, latest.current.ass)
    } catch (e) {
      canvas.remove()
      latest.current.onError?.(toError(e))
      return
    }
    engineRef.current = engine
    canvasRef.current = canvas
    appliedAss.current = latest.current.ass
    engine.ready.then(
      () => {
        if (engineRef.current !== engine) return
        // The text or style may have changed while the WASM was loading.
        if (appliedAss.current !== latest.current.ass) {
          appliedAss.current = latest.current.ass
          void engine.setAss(latest.current.ass)
        }
        latest.current.onReady?.()
      },
      (e: unknown) => {
        if (engineRef.current === engine) latest.current.onError?.(toError(e))
      },
    )
    // JASSUB resizes its canvas on its own; a resize clears it, so draw the frame again.
    const resized = new ResizeObserver(() => {
      void engine.repaint().catch(() => {})
    })
    resized.observe(canvas)
    return () => {
      resized.disconnect()
      engineRef.current = null
      canvasRef.current = null
      void engine.destroy()
    }
  }, [])

  // Text or style edits.
  useEffect(() => {
    const engine = engineRef.current
    if (!engine || appliedAss.current === ass) return
    appliedAss.current = ass
    engine.setAss(ass).catch((e: unknown) => latest.current.onError?.(toError(e)))
  }, [ass])

  // Following a video.
  useEffect(() => {
    if (!video) return
    let stopped = false
    let handle = 0
    const draw = (mediaTime: number) => {
      const engine = engineRef.current
      if (!engine) return
      const map = latest.current.toOutputTime
      const t = map ? map(mediaTime) : mediaTime
      if (canvasRef.current) canvasRef.current.style.visibility = t === null ? 'hidden' : ''
      if (t !== null) void engine.render(t).catch(() => {})
    }
    const onFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
      if (stopped) return
      draw(meta.mediaTime)
      handle = video.requestVideoFrameCallback(onFrame)
    }
    // A paused video presents no frames; seeking while paused still needs a redraw.
    const onSeeked = () => draw(video.currentTime)
    handle = video.requestVideoFrameCallback(onFrame)
    video.addEventListener('seeked', onSeeked)
    video.addEventListener('loadeddata', onSeeked)
    draw(video.currentTime)
    return () => {
      stopped = true
      video.cancelVideoFrameCallback(handle)
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('loadeddata', onSeeked)
    }
  }, [video])

  useImperativeHandle(
    ref,
    () => ({
      renderAt(outputTime: number) {
        if (canvasRef.current) canvasRef.current.style.visibility = ''
        void engineRef.current?.render(outputTime).catch(() => {})
      },
      stats: () => engineRef.current?.stats ?? null,
    }),
    [],
  )

  return (
    <div
      ref={boxRef}
      aria-hidden
      className={cn('pointer-events-none absolute inset-0 overflow-hidden', className)}
    />
  )
}
