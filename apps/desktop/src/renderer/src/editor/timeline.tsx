/**
 * The editor timeline (design.md "Timeline", PLAN.md §5): custom divs on the OUTPUT
 * timeline. Tracks: the caption words, the audio waveform and the layout segments
 * (colored by layout; drag a boundary to move it, snapping to camera cuts and sentence
 * edges). Cuts between kept ranges are marked. Click or drag anywhere to scrub; zoom in
 * and out. Stored times stay source times: every position goes through the one mapping
 * in @veroclip/core.
 */
import { timeWords } from '@veroclip/captions'
import {
  cutPoints,
  type LayoutKind,
  outputDuration,
  outputToSource,
  type Range,
  sourceToOutputClamped,
} from '@veroclip/core'
import { Scissors, ZoomIn, ZoomOut } from 'lucide-react'
import {
  type PointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import { create } from 'zustand'
import { Button } from '@/components/ui/button'
import { Slider } from '@/components/ui/slider'
import { call } from '@/lib/api'
import { cn } from '@/lib/utils'
import { localTextEdits } from './caption-text'
import { useGesture } from './gesture'
import { usePlayer } from './player'
import {
  boundaryHandles,
  formatClock,
  rulerStep,
  segmentBlocks,
  waveformBuckets,
} from './preview-math'
import { useEditor } from './store'

const LABEL_W = 76
const PAD = 12
const MAX_PX_PER_SEC = 240
const MAX_WIDTH_PX = 16000
const WAVE_PER_SEC = 40

/** Zoom (1 = the whole clip fits), shared with the toolbar's zoom controls. */
export const useTimelineView = create<{ zoom: number; maxZoom: number }>(() => ({
  zoom: 1,
  maxZoom: 1,
}))

export const LAYOUT_COLORS: Record<LayoutKind, string> = {
  single: 'bg-brand/35 border-brand/70',
  split: 'bg-sky-500/30 border-sky-400/70',
  fit: 'bg-violet-500/30 border-violet-400/70',
}

/** Peaks of the kept ranges, laid end to end on the output timeline. */
function useWaveform(projectId: string | null, ranges: readonly Range[]): number[] | null {
  const [peaks, setPeaks] = useState<number[] | null>(null)
  const key = JSON.stringify(ranges)
  useEffect(() => {
    if (!projectId) return
    let alive = true
    const parsed = JSON.parse(key) as [number, number][]
    const buckets = waveformBuckets(parsed, WAVE_PER_SEC)
    const timer = setTimeout(() => {
      Promise.all(
        parsed.map(([start, end], i) =>
          call('media:waveform', { projectId, start, end, buckets: buckets[i]! }),
        ),
      ).then(
        (parts) => alive && setPeaks(parts.flat()),
        () => alive && setPeaks(null),
      )
    }, 250)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [projectId, key])
  return peaks
}

function Waveform({ peaks, width }: { peaks: number[] | null; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const dpr = window.devicePixelRatio || 1
    const w = Math.max(1, Math.min(MAX_WIDTH_PX, Math.round(width)))
    const h = 36
    c.width = Math.round(w * dpr)
    c.height = Math.round(h * dpr)
    const ctx = c.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    if (!peaks?.length) return
    ctx.fillStyle = 'rgba(52, 211, 153, 0.75)'
    const per = w / peaks.length
    const bar = Math.max(1, per * 0.7)
    for (let i = 0; i < peaks.length; i++) {
      const v = Math.min(1, peaks[i]! * 1.4)
      const bh = Math.max(1, v * (h - 2))
      ctx.fillRect(i * per, (h - bh) / 2, bar, bh)
    }
  }, [peaks, width])
  return <canvas ref={ref} className="absolute inset-0 h-full" style={{ width }} />
}

function Track({
  label,
  children,
  className,
}: {
  label: string
  children: ReactNode
  className?: string
}) {
  return (
    <div className="flex items-stretch">
      <div
        className="sticky left-0 z-20 flex shrink-0 items-center bg-background pr-2 text-[11px] text-muted-foreground"
        style={{ width: LABEL_W }}
      >
        {label}
      </div>
      <div className={cn('relative', className)}>{children}</div>
    </div>
  )
}

export function Timeline({ wordOffset }: { wordOffset: number }) {
  const { t } = useTranslation()
  const projectId = useEditor((s) => s.projectId)
  const doc = useEditor((s) => s.doc!)
  const words = useEditor((s) => s.data?.words ?? [])
  const playhead = useEditor((s) => s.playhead)
  const selected = useEditor((s) => s.selectedSegment)
  const playing = usePlayer((s) => s.playing)
  const ranges = doc.ranges
  const duration = Math.max(0.1, outputDuration(ranges))
  const scrollRef = useRef<HTMLDivElement>(null)
  const [viewW, setViewW] = useState(800)
  const zoom = useTimelineView((s) => s.zoom)
  const boundaryGesture = useGesture()

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setViewW(el.clientWidth))
    ro.observe(el)
    setViewW(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  const fitPx = Math.max(1, (viewW - LABEL_W - PAD * 2) / duration)
  const maxZoom = Math.max(1, Math.min(MAX_PX_PER_SEC, MAX_WIDTH_PX / duration) / fitPx)
  const z = Math.min(zoom, maxZoom)
  useEffect(() => {
    if (useTimelineView.getState().maxZoom !== maxZoom) useTimelineView.setState({ maxZoom })
  }, [maxZoom])
  const pxPerSec = fitPx * z
  const width = duration * pxPerSec
  const x = (outT: number) => outT * pxPerSec

  const peaks = useWaveform(projectId, ranges)
  const timed = useMemo(
    () =>
      timeWords(
        words,
        ranges,
        localTextEdits(doc.captions?.textEdits ?? {}, wordOffset, words.length),
      ),
    [words, ranges, doc.captions?.textEdits, wordOffset],
  )
  const blocks = useMemo(
    () => segmentBlocks(doc.layout.segments, ranges),
    [doc.layout.segments, ranges],
  )
  const handles = useMemo(
    () => boundaryHandles(doc.layout.segments, ranges),
    [doc.layout.segments, ranges],
  )
  const cuts = useMemo(() => cutPoints(ranges), [ranges])
  const step = rulerStep(pxPerSec)
  const ticks = useMemo(() => {
    const out: number[] = []
    for (let s = 0; s <= duration + 1e-6; s += step) out.push(s)
    return out
  }, [duration, step])
  const playX = x(sourceToOutputClamped(ranges, playhead))

  // Keep the playhead in view while playing.
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !playing) return
    const left = playX + LABEL_W + PAD
    if (left < el.scrollLeft + LABEL_W || left > el.scrollLeft + el.clientWidth - 40) {
      el.scrollLeft = Math.max(0, left - LABEL_W - el.clientWidth * 0.2)
    }
  }, [playX, playing])

  /** Output time under the pointer. */
  const timeAt = (clientX: number): number => {
    const el = scrollRef.current
    if (!el) return 0
    const box = el.getBoundingClientRect()
    const px = clientX - box.left + el.scrollLeft - LABEL_W - PAD
    return Math.min(duration, Math.max(0, px / pxPerSec))
  }

  const seekTo = (clientX: number) => {
    useEditor.getState().setPlayhead(outputToSource(ranges, timeAt(clientX)))
  }

  const onScrub = (e: PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    seekTo(e.clientX)
    let frame = 0
    let lastX = e.clientX
    const onMove = (ev: globalThis.PointerEvent) => {
      lastX = ev.clientX
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        seekTo(lastX)
      })
    }
    const onUp = () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const onBoundary = (e: PointerEvent, index: number) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const onMove = (ev: globalThis.PointerEvent) => {
      boundaryGesture.change()
      const r = useEditor.getState().doc?.ranges ?? ranges
      useEditor.getState().moveBoundary(index, outputToSource(r, timeAt(ev.clientX)))
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      boundaryGesture.commit()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <div className="flex min-h-0 flex-col" data-testid="timeline">
      <div
        ref={scrollRef}
        className="relative overflow-x-auto overflow-y-hidden pb-2"
        onPointerDown={onScrub}
      >
        <div className="relative space-y-1.5" style={{ width: width + LABEL_W + PAD * 2 }}>
          {/* Ruler */}
          <Track label="" className="h-5">
            <div className="absolute inset-y-0" style={{ left: PAD, width }}>
              {ticks.map((s) => (
                <div key={s} className="absolute top-0 h-full" style={{ left: x(s) }}>
                  <div className="h-1.5 w-px bg-muted-foreground/50" />
                  <span
                    className={cn(
                      'absolute top-1.5 text-[10px] text-muted-foreground tabular-nums',
                      s === 0 ? 'left-1.5' : '-translate-x-1/2',
                    )}
                  >
                    {formatClock(s)}
                  </span>
                </div>
              ))}
              {cuts.map((c) => (
                <Scissors
                  key={`cut-${c}`}
                  className="absolute -top-0.5 size-3 -translate-x-1/2 text-rose-400"
                  style={{ left: x(c) }}
                  aria-label={t('editor.timeline.cut')}
                />
              ))}
            </div>
          </Track>
          <Track label={t('editor.tracks.captions')} className="h-7">
            <div className="absolute inset-y-0" style={{ left: PAD, width }}>
              {timed.map((w) => (
                <div
                  key={w.index}
                  className="absolute inset-y-0 overflow-hidden rounded-sm border border-sky-400/40 bg-sky-500/20 px-0.5 text-[10px] leading-6 whitespace-nowrap text-sky-100"
                  style={{ left: x(w.start), width: Math.max(2, x(w.end) - x(w.start) - 1) }}
                  title={w.text}
                >
                  {w.text}
                </div>
              ))}
            </div>
          </Track>
          <Track label={t('editor.tracks.audio')} className="h-9">
            <div
              className="absolute inset-y-0 overflow-hidden rounded-sm bg-emerald-500/5"
              style={{ left: PAD, width }}
            >
              <Waveform peaks={peaks} width={width} />
            </div>
          </Track>
          <Track label={t('editor.tracks.segments')} className="h-9">
            <div className="absolute inset-y-0" style={{ left: PAD, width }}>
              {blocks.map((b) => (
                <div
                  key={`${b.index}-${b.outStart}`}
                  className={cn(
                    'absolute inset-y-0 overflow-hidden rounded-md border px-1.5 text-[11px] leading-8 whitespace-nowrap text-foreground/90',
                    LAYOUT_COLORS[b.layout],
                    b.index === selected && 'ring-2 ring-foreground/80',
                  )}
                  style={{
                    left: x(b.outStart),
                    width: Math.max(2, x(b.outEnd) - x(b.outStart) - 1),
                  }}
                  data-testid="timeline-segment"
                >
                  {t(`editor.reframe.layouts.${b.layout}`)}
                </div>
              ))}
              {handles.map((h) => (
                <button
                  key={`b-${h.index}`}
                  type="button"
                  tabIndex={-1}
                  aria-label={t('editor.timeline.boundary')}
                  title={t('editor.timeline.boundary')}
                  className="group absolute inset-y-0 z-10 w-3 -translate-x-1/2 cursor-col-resize"
                  style={{ left: x(h.out) }}
                  onPointerDown={(e) => onBoundary(e, h.index)}
                  data-testid="timeline-boundary"
                >
                  <div className="mx-auto h-full w-1 rounded-full bg-foreground/60 group-hover:bg-foreground" />
                </button>
              ))}
            </div>
          </Track>
          {/* Cuts and the playhead span every track. */}
          <div
            className="pointer-events-none absolute inset-y-0"
            style={{ left: LABEL_W + PAD, width }}
          >
            {cuts.map((c) => (
              <div
                key={`cl-${c}`}
                className="absolute top-5 bottom-0 border-l border-dashed border-rose-400/70"
                style={{ left: x(c) }}
              />
            ))}
            <div
              className="absolute inset-y-0 z-30 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_0_1px_rgb(0_0_0/0.4)]"
              style={{ left: playX }}
              data-testid="timeline-playhead"
            >
              <div className="absolute -top-0.5 left-1/2 size-2.5 -translate-x-1/2 rounded-full bg-white" />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Zoom out / in, for the toolbar above the timeline. */
export function TimelineZoom() {
  const { t } = useTranslation()
  const zoom = useTimelineView((s) => s.zoom)
  const maxZoom = useTimelineView((s) => s.maxZoom)
  const z = Math.min(zoom, maxZoom)
  const set = (v: number) => useTimelineView.setState({ zoom: v })
  return (
    <div className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon"
        className="size-8"
        aria-label={t('editor.timeline.zoomOut')}
        onClick={() => set(Math.max(1, z / 1.5))}
        disabled={z <= 1.001}
      >
        <ZoomOut className="size-4" />
      </Button>
      <Slider
        className="w-24"
        min={0}
        max={1}
        step={0.01}
        value={[maxZoom > 1 ? Math.log(z) / Math.log(maxZoom) : 0]}
        onValueChange={([v]) => set(maxZoom ** (v ?? 0))}
        aria-label={t('editor.timeline.zoom')}
        disabled={maxZoom <= 1}
      />
      <Button
        variant="ghost"
        size="icon"
        className="size-8"
        aria-label={t('editor.timeline.zoomIn')}
        onClick={() => set(Math.min(maxZoom, z * 1.5))}
        disabled={z >= maxZoom - 0.001}
      >
        <ZoomIn className="size-4" />
      </Button>
    </div>
  )
}
