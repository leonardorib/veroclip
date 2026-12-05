/**
 * Developer page for the caption preview (D-013): the JASSUB overlay over a 9:16 panel,
 * for each caption template, with synthetic word timings. Used by the e2e test and by the
 * performance and parity checks (plans/research/caption-preview.md).
 *
 * Only reachable in development and test mode (`/dev/captions`). Its labels are for
 * developers, not users, so they are not translated.
 */
import { generateAss, TEMPLATES } from '@veroclip/captions'
import type { Word } from '@veroclip/core'
import { useEffect, useMemo, useRef, useState } from 'react'
import { CaptionOverlay, type CaptionOverlayHandle } from '@/components/caption-overlay'
import type { CaptionRenderStats } from '@/lib/caption-renderer'
import { useApp } from '@/lib/stores'

const SAMPLE = (
  'So the thing about building a product is that nobody tells you how much of it is ' +
  'just showing up every single day and doing the boring work. Ação, coração e ' +
  'atenção: não é mágica, é constância. Then one morning the numbers move, and ' +
  'everybody calls it luck.'
).split(' ')

/** Synthetic transcript: `wordsPerSecond` words, each spoken for 85% of its slot. */
export function syntheticWords(wordsPerSecond: number, duration: number): Word[] {
  const slot = 1 / wordsPerSecond
  const words: Word[] = []
  for (let i = 0; i * slot < duration; i++) {
    const start = Math.round(i * slot * 1000) / 1000
    words.push({
      text: SAMPLE[i % SAMPLE.length]!,
      start,
      end: Math.round((start + slot * 0.85) * 1000) / 1000,
    })
  }
  return words
}

export type PanelSize = 'small' | 'medium' | 'parity'

export interface DevCaptionOptions {
  template: string
  panel: PanelSize
  wordsPerSecond: number
  duration: number
  /** Panel background (behind the video, or alone). */
  background: string
  playing: boolean
  /** Off: the panel without the overlay (the baseline for the performance check). */
  captions: boolean
}

declare global {
  interface Window {
    /** Test hooks of the caption preview page. */
    __captionDev?: {
      set(options: Partial<DevCaptionOptions>): void
      renderAt(outputTime: number): void
      stats(): CaptionRenderStats | null
      resetStats(): void
      ass(): string
      ready(): boolean
    }
  }
}

const PANEL_CSS: Record<Exclude<PanelSize, 'parity'>, { width: number; height: number }> = {
  small: { width: 360, height: 640 },
  medium: { width: 405, height: 720 },
}

export function DevCaptionsScreen() {
  const info = useApp((s) => s.info)
  if (!info?.isTest && !import.meta.env.DEV) return null
  return <DevCaptions />
}

function DevCaptions() {
  const [options, setOptions] = useState<DevCaptionOptions>({
    template: 'pop',
    panel: 'medium',
    wordsPerSecond: 4,
    duration: 30,
    background: '#4a4a6a',
    playing: true,
    captions: true,
  })
  const [videoUrl, setVideoUrl] = useState<string | null>(null)
  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const overlay = useRef<CaptionOverlayHandle>(null)

  const ass = useMemo(() => {
    const template = TEMPLATES.find((t) => t.id === options.template) ?? TEMPLATES[0]!
    return generateAss({
      template,
      words: syntheticWords(options.wordsPerSecond, options.duration),
      ranges: [[0, options.duration]],
      output: { width: 1080, height: 1920 },
      keywords: ['product', 'luck'],
    })
  }, [options.template, options.wordsPerSecond, options.duration])

  // A remounted overlay loads again.
  useEffect(() => {
    if (!options.captions) setReady(false)
  }, [options.captions])

  // Without a video, a display-rate clock plays the captions.
  useEffect(() => {
    if (videoUrl || !options.playing || !ready) return
    let raf = 0
    const start = performance.now()
    const tick = () => {
      const t = ((performance.now() - start) / 1000) % options.duration
      overlay.current?.renderAt(t)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [videoUrl, options.playing, options.duration, ready])

  useEffect(() => {
    if (!video) return
    if (options.playing) void video.play().catch(() => {})
    else video.pause()
  }, [video, options.playing])

  useEffect(() => {
    window.__captionDev = {
      set: (o) => setOptions((prev) => ({ ...prev, ...o })),
      renderAt: (t) => overlay.current?.renderAt(t),
      stats: () => overlay.current?.stats() ?? null,
      resetStats: () => {
        const s = overlay.current?.stats()
        if (!s) return
        s.requested = 0
        s.drawn = 0
        s.skipped = 0
        s.durations.length = 0
      },
      ass: () => ass,
      ready: () => ready,
    }
  }, [ass, ready])
  useEffect(
    () => () => {
      delete window.__captionDev
    },
    [],
  )

  const dpr = window.devicePixelRatio || 1
  const size =
    options.panel === 'parity'
      ? { width: 1080 / dpr, height: 1920 / dpr }
      : PANEL_CSS[options.panel]

  return (
    <div className="dark flex min-h-screen gap-4 bg-neutral-950 p-4 text-neutral-100 text-sm">
      <div
        data-testid="caption-panel"
        className="relative shrink-0 overflow-hidden"
        style={{ width: size.width, height: size.height, background: options.background }}
      >
        {videoUrl && (
          <video
            ref={setVideo}
            src={videoUrl}
            muted
            loop
            playsInline
            className="absolute inset-0 size-full object-cover"
          />
        )}
        {options.captions && (
          <CaptionOverlay
            ref={overlay}
            ass={ass}
            video={video}
            onReady={() => setReady(true)}
            onError={(e) => setError(e.message)}
          />
        )}
      </div>
      <div className="flex flex-col gap-3" data-testid="caption-dev-controls">
        <div className="flex flex-wrap gap-2">
          {TEMPLATES.map((t) => (
            <button
              key={t.id}
              type="button"
              data-testid={`template-${t.id}`}
              onClick={() => setOptions((o) => ({ ...o, template: t.id }))}
              className={`rounded border px-2 py-1 ${options.template === t.id ? 'border-white' : 'border-neutral-700'}`}
            >
              {t.id}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          {(['small', 'medium', 'parity'] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setOptions((o) => ({ ...o, panel: p }))}
              className={`rounded border px-2 py-1 ${options.panel === p ? 'border-white' : 'border-neutral-700'}`}
            >
              {p}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setOptions((o) => ({ ...o, playing: !o.playing }))}
            className="rounded border border-neutral-700 px-2 py-1"
          >
            {options.playing ? 'pause' : 'play'}
          </button>
        </div>
        <input
          type="file"
          accept="video/*"
          data-testid="caption-dev-video"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (videoUrl) URL.revokeObjectURL(videoUrl)
            setVideo(null)
            setVideoUrl(file ? URL.createObjectURL(file) : null)
          }}
        />
        <div data-testid="caption-dev-status">
          {error ? `error: ${error}` : ready ? 'ready' : 'loading'} · {options.template} ·{' '}
          {options.wordsPerSecond} words/s · {Math.round(size.width)}×{Math.round(size.height)} CSS
          px @ {dpr}x
        </div>
      </div>
    </div>
  )
}
