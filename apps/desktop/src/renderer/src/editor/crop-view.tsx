/**
 * The source view of the Reframe panel (PLAN.md §5 "Manual crop editor"): the current
 * frame of the whole source video, with the crop rectangle locked to the output's aspect
 * ratio. Drag a rectangle (or click the frame) to move the crop; split-screen segments
 * show two rectangles, one per output panel; the fit layout shows none.
 *
 * Rectangles are placed with `resolveCrop`, the function the export uses, and every move
 * is clamped with `clampCenter`, so what's shown is exactly what will be cropped.
 */
import {
  type AspectId,
  type CropCenter,
  clampCenter,
  cropAspects,
  type LayoutSegment,
  OUTPUT_SIZES,
  resolveCrop,
  type Size,
} from '@veroclip/core'
import { type KeyboardEvent, type PointerEvent, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { useGesture } from './gesture'
import { useEditor } from './store'

export interface CropViewProps {
  video: HTMLVideoElement | null
  sourceSize: Size
  segmentIndex: number
  segment: LayoutSegment
  aspect: AspectId
  activeCrop: number
  onActiveCrop(i: number): void
}

/** Draws the video's current frame, whole, on every presented frame and after seeks. */
function useFrameCanvas(video: HTMLVideoElement | null) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const v = video
    const c = ref.current
    if (!v || !c) return
    let stopped = false
    let handle = 0
    const draw = () => {
      if (v.readyState < 2 || !v.videoWidth) return
      if (c.width !== v.videoWidth || c.height !== v.videoHeight) {
        c.width = v.videoWidth
        c.height = v.videoHeight
      }
      c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height)
    }
    const onFrame = () => {
      if (stopped) return
      draw()
      handle = v.requestVideoFrameCallback(onFrame)
    }
    handle = v.requestVideoFrameCallback(onFrame)
    v.addEventListener('seeked', draw)
    v.addEventListener('loadeddata', draw)
    draw()
    return () => {
      stopped = true
      v.cancelVideoFrameCallback(handle)
      v.removeEventListener('seeked', draw)
      v.removeEventListener('loadeddata', draw)
    }
  }, [video])
  return ref
}

export function CropView({
  video,
  sourceSize,
  segmentIndex,
  segment,
  aspect,
  activeCrop,
  onActiveCrop,
}: CropViewProps) {
  const { t } = useTranslation()
  const canvasRef = useFrameCanvas(video)
  const frameRef = useRef<HTMLDivElement>(null)
  const setCrop = useEditor((s) => s.setCrop)
  const gesture = useGesture()
  const aspects = cropAspects(segment.layout, OUTPUT_SIZES[aspect])
  const labels =
    segment.layout === 'split' ? [t('editor.reframe.top'), t('editor.reframe.bottom')] : []

  const move = (i: number, crop: CropCenter) => {
    gesture.change()
    setCrop(segmentIndex, i, clampCenter(sourceSize, aspects[i]!, crop))
  }

  /** Drags crop `i`; `jumpTo` first centers it on the pointer (a click on the frame). */
  const startDrag = (e: PointerEvent, i: number, jumpTo: boolean) => {
    const frame = frameRef.current
    const crop = segment.crops[i]
    if (!frame || !crop || e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    onActiveCrop(i)
    const box = frame.getBoundingClientRect()
    const toNorm = (ev: { clientX: number; clientY: number }) => ({
      x: (ev.clientX - box.left) / box.width,
      y: (ev.clientY - box.top) / box.height,
    })
    // Start from the center as shown (already clamped), so the rectangle never jumps.
    let origin = clampCenter(sourceSize, aspects[i]!, crop)
    const start = toNorm(e)
    if (jumpTo) {
      origin = { ...origin, cx: start.x, cy: start.y }
      move(i, origin)
    }
    const onMove = (ev: globalThis.PointerEvent) => {
      const p = toNorm(ev)
      move(i, { ...origin, cx: origin.cx + p.x - start.x, cy: origin.cy + p.y - start.y })
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      gesture.commit()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  /** Clicking the frame moves the nearest rectangle there. */
  const onFramePointerDown = (e: PointerEvent) => {
    if (!segment.crops.length || !frameRef.current) return
    const box = frameRef.current.getBoundingClientRect()
    const x = (e.clientX - box.left) / box.width
    const y = (e.clientY - box.top) / box.height
    let best = 0
    let bestD = Number.POSITIVE_INFINITY
    segment.crops.forEach((c, i) => {
      const d = (c.cx - x) ** 2 + (c.cy - y) ** 2
      if (d < bestD) {
        bestD = d
        best = i
      }
    })
    startDrag(e, best, true)
  }

  /** Arrow keys nudge the focused rectangle (1 %, or 5 % with Shift). */
  const onKey = (e: KeyboardEvent, i: number) => {
    const step = e.shiftKey ? 0.05 : 0.01
    const d = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    }[e.key]
    const crop = segment.crops[i]
    if (!d || !crop) return
    e.preventDefault()
    e.stopPropagation()
    const shown = clampCenter(sourceSize, aspects[i]!, crop)
    move(i, { ...shown, cx: shown.cx + d[0]!, cy: shown.cy + d[1]! })
    gesture.commit()
  }

  return (
    <div
      ref={frameRef}
      className="relative w-full touch-none overflow-hidden rounded-lg bg-black select-none"
      style={{ aspectRatio: `${sourceSize.width} / ${sourceSize.height}` }}
      onPointerDown={onFramePointerDown}
      data-testid="crop-view"
    >
      <canvas ref={canvasRef} className="absolute inset-0 size-full" />
      {segment.layout === 'fit' ? (
        <div className="absolute inset-0 flex items-center justify-center bg-black/30 p-4 text-center text-xs text-white/90">
          {t('editor.reframe.fitHint')}
        </div>
      ) : null}
      {segment.crops.map((crop, i) => {
        const r = resolveCrop(sourceSize, aspects[i]!, crop)
        const single = segment.layout === 'single'
        return (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: crops are positional (top, bottom)
            key={i}
            type="button"
            aria-label={labels[i] ?? t('editor.reframe.cropArea')}
            onPointerDown={(e) => startDrag(e, i, false)}
            onKeyDown={(e) => onKey(e, i)}
            data-own-keys
            data-testid={`crop-rect-${i}`}
            className={cn(
              'absolute cursor-grab rounded-[3px] border-2 outline-none focus-visible:ring-2 focus-visible:ring-white active:cursor-grabbing',
              i === 0 ? 'border-brand' : 'border-sky-400',
              activeCrop === i && segment.crops.length > 1 && 'z-10',
            )}
            style={{
              left: `${(r.x / sourceSize.width) * 100}%`,
              top: `${(r.y / sourceSize.height) * 100}%`,
              width: `${(r.w / sourceSize.width) * 100}%`,
              height: `${(r.h / sourceSize.height) * 100}%`,
              // Dim what's cropped away (single crop only; two would dim each other).
              boxShadow: single ? '0 0 0 9999px rgb(0 0 0 / 0.55)' : undefined,
            }}
          >
            {labels[i] ? (
              <span
                className={cn(
                  'absolute top-1 left-1 rounded px-1.5 py-0.5 text-[10px] font-semibold text-white',
                  i === 0 ? 'bg-brand' : 'bg-sky-500',
                )}
              >
                {labels[i]}
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
