/**
 * The live preview of a clip row on the Clips screen (design.md §3): the clip framed as
 * it will export (the same `ClipPreview` as the editor), with the captions the export
 * burns in. Before it plays, it shows its first frame with its first caption.
 *
 * A click plays or pauses it, with sound (judging a talk clip needs its words). The
 * speaker button mutes it; muting is shared by every card, like a usual video player.
 * One card plays at a time: playing another pauses the last. While it plays, moving the
 * mouse over it shows a pause icon for a moment, and a progress line runs along the
 * bottom.
 *
 * The video is only loaded while the card is near the viewport, so a long list doesn't
 * keep dozens of decoders open.
 */
import {
  type ClipLayout,
  outputDuration,
  type Range,
  type Size,
  sourceToOutputClamped,
} from '@veroclip/core'
import { Pause, Play, Volume2, VolumeX } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { create } from 'zustand'
import { cn } from '@/lib/utils'
import { ClipPreview, type ClipPreviewHandle } from './clip-preview'

export interface ClipCardPreviewProps {
  projectId: string
  ranges: readonly Range[]
  layout: Pick<ClipLayout, 'aspect' | 'segments'> | null
  sourceSize: Size | null
  fps?: number
  /** The clip's captions (`projects:clipPreviews`); null for none. */
  captions?: { ass: string; firstStart: number } | null
  className?: string
  /** Overlays (duration badge, favorite button). */
  children?: ReactNode
}

const useCardMute = create<{ muted: boolean; toggle(): void }>((set) => ({
  muted: false,
  toggle: () => set((s) => ({ muted: !s.muted })),
}))

/** The card playing now (one at a time). */
let current: { pause(): void } | null = null

/** How long the pause icon stays after the mouse stops moving over a playing clip. */
const CONTROLS_IDLE_MS = 2000

export function ClipCardPreview({
  projectId,
  ranges,
  layout,
  sourceSize,
  fps,
  captions,
  className,
  children,
}: ClipCardPreviewProps) {
  const { t } = useTranslation()
  const boxRef = useRef<HTMLDivElement>(null)
  const handle = useRef<ClipPreviewHandle>(null)
  const [near, setNear] = useState(false)
  const [failed, setFailed] = useState(false)
  const [playing, setPlaying] = useState(false)
  /** Played at least once: the progress line shows from then on. */
  const [started, setStarted] = useState(false)
  const progressRef = useRef<HTMLDivElement>(null)
  const muted = useCardMute((s) => s.muted)
  const toggleMute = useCardMute((s) => s.toggle)
  const self = useRef({ pause: () => handle.current?.pause() })
  /**
   * The mouse moved over the card in the last moments. While playing, the pause icon
   * shows then and fades after a still moment, like common video players: visible
   * enough to say "click to pause", without covering the speaker for the whole clip.
   */
  const [active, setActive] = useState(false)
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const poke = () => {
    setActive(true)
    clearTimeout(idle.current)
    idle.current = setTimeout(() => setActive(false), CONTROLS_IDLE_MS)
  }
  const rest = () => {
    clearTimeout(idle.current)
    setActive(false)
  }
  useEffect(() => () => clearTimeout(idle.current), [])

  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => setNear(!!e?.isIntersecting), {
      rootMargin: '300px 0px',
    })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  const live = near && !failed && !!layout
  // Scrolled far away: the preview unmounts, so it isn't playing anymore.
  useEffect(() => {
    if (!live) {
      setPlaying(false)
      setStarted(false)
    }
  }, [live])
  useEffect(
    () => () => {
      if (current === self.current) current = null
    },
    [],
  )

  const toggle = () => {
    if (playing) return handle.current?.pause()
    if (current && current !== self.current) current.pause()
    current = self.current
    handle.current?.play()
  }
  const onPlayingChange = (p: boolean) => {
    setPlaying(p)
    if (p) setStarted(true)
    if (!p && current === self.current) current = null
  }
  // Every frame: set the line's width directly rather than re-rendering the card.
  const total = outputDuration(ranges)
  const onTime = (t: number) => {
    const el = progressRef.current
    if (!el || total <= 0) return
    const f = Math.min(1, Math.max(0, sourceToOutputClamped(ranges, t) / total))
    el.style.transform = `scaleX(${f})`
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: mouse movement only reveals the pause icon; the button inside plays and pauses for keyboard and touch
    <div
      ref={boxRef}
      className={cn(
        'relative overflow-hidden bg-gradient-to-b from-zinc-700 to-zinc-900',
        className,
      )}
      onMouseMove={poke}
      onMouseLeave={rest}
      data-testid="clip-preview"
    >
      {live ? (
        <ClipPreview
          ref={handle}
          src={`veroclip-media://project/${encodeURIComponent(projectId)}/media/preview.mp4`}
          sourceSize={sourceSize}
          fps={fps}
          ranges={ranges}
          layout={layout}
          ass={captions?.ass ?? null}
          captionHold={started ? null : (captions?.firstStart ?? null)}
          muted={muted}
          onTime={onTime}
          onPlayingChange={onPlayingChange}
          onError={() => setFailed(true)}
          className="absolute inset-0 bg-transparent"
        />
      ) : null}
      {live ? (
        <button
          type="button"
          className="absolute inset-0 flex cursor-pointer items-center justify-center [&:focus-visible>span]:opacity-100"
          onClick={toggle}
          aria-label={playing ? t('editor.pause') : t('editor.play')}
          data-testid="clip-preview-play"
        >
          {/* Play while paused; pause while playing, shown after the mouse moves (and on
              keyboard focus). */}
          <span
            className={cn(
              'rounded-full bg-black/45 p-2.5 text-white backdrop-blur transition-opacity duration-300',
              playing && !active && 'opacity-0',
            )}
            data-testid="clip-preview-icon"
            data-visible={!playing || active}
          >
            {playing ? (
              <Pause className="size-5 fill-current" />
            ) : (
              <Play className="size-5 fill-current" />
            )}
          </span>
        </button>
      ) : null}
      {live && started ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-white/25">
          <div
            ref={progressRef}
            className="h-full origin-left bg-brand"
            style={{ transform: 'scaleX(0)' }}
            data-testid="clip-preview-progress"
          />
        </div>
      ) : null}
      {live && playing ? (
        <button
          type="button"
          className="absolute bottom-2 left-2 cursor-pointer rounded-md bg-black/70 p-1.5 text-white hover:bg-black/85"
          onClick={toggleMute}
          aria-label={muted ? t('clips.unmute') : t('clips.mute')}
          aria-pressed={muted}
          data-testid="clip-preview-mute"
        >
          {muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
        </button>
      ) : null}
      {children}
    </div>
  )
}
