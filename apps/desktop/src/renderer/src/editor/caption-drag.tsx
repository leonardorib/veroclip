/**
 * Moving the captions on the preview (design.md §4). Hovering the caption block outlines
 * it; pressing selects it and drags it. The selection (the outline) stays until a press
 * elsewhere or Escape. Arrow keys nudge the selected block (1 %, 5 % with Shift); the
 * other editor shortcuts (Space, S, undo) keep working while it's selected.
 *
 * A drag sets the style's position (`positionX`, `position`: the block's center, % of the
 * frame) as one undo step. It starts from the block as shown (already kept inside the
 * frame) and stays inside the range that page can move in, so it never jumps or sticks.
 * The horizontal center snaps, with a guide line.
 */
import {
  type CaptionLayout,
  type CaptionPage,
  type CaptionStyle,
  pageAt,
  StyleOverridesSchema,
} from '@veroclip/captions'
import { sourceToOutput } from '@veroclip/core'
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { useGesture } from './gesture'
import { useEditor } from './store'

/** A press that moves less than this (CSS px) is a click: it selects, it doesn't move. */
const DRAG_THRESHOLD = 3
/** The horizontal center pulls the block within this distance (CSS px). */
const SNAP = 6
/** Room between the text and the outline drawn around it (CSS px). */
const OUTLINE_GAP = 4

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi)
}

/** 0.1 % steps: about 2 px of a 1080×1920 frame, finer than a drag can aim. */
function pct(v: number, size: number): number {
  return Math.round((v / size) * 1000) / 10
}

function setPosition(patch: Pick<CaptionStyle, 'position' | 'positionX'>) {
  const s = useEditor.getState()
  const style = s.doc?.captions?.style ?? {}
  const parsed = StyleOverridesSchema.safeParse({ ...style, ...patch })
  if (parsed.success) s.setCaptions({ style: parsed.data })
}

export function CaptionDrag({
  layout,
  size,
}: {
  layout: CaptionLayout
  /** The preview's size on screen, CSS px (it has the output's aspect). */
  size: { width: number; height: number }
}) {
  const { t } = useTranslation()
  const gesture = useGesture()
  const boxRef = useRef<HTMLButtonElement>(null)
  const [selected, setSelected] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [snapped, setSnapped] = useState(false)
  // The page under the playhead (re-renders only when it changes).
  const pageIndex = useEditor((s) => {
    const out = s.doc ? sourceToOutput(s.doc.ranges, s.playhead) : null
    const page = out === null ? null : pageAt(layout, out)
    return page ? layout.pages.indexOf(page) : -1
  })
  const page: CaptionPage | null = layout.pages[pageIndex] ?? null
  const { width: W, height: H } = layout.output
  const k = size.width / W

  // A press anywhere else, or Escape, drops the selection.
  useEffect(() => {
    if (!selected) return
    const onDown = (e: globalThis.PointerEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setSelected(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [selected])

  const moveTo = (p: CaptionPage, x: number, y: number, snap: boolean) => {
    let cx = clamp(x, p.centerRange.minX, p.centerRange.maxX)
    const cy = clamp(y, p.centerRange.minY, p.centerRange.maxY)
    const onCenter = snap && Math.abs(cx - W / 2) < SNAP / k
    if (onCenter) cx = W / 2
    setSnapped(onCenter)
    gesture.change()
    setPosition({ positionX: pct(cx, W), position: pct(cy, H) })
  }

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !page) return
    e.preventDefault()
    e.stopPropagation()
    boxRef.current?.focus({ preventScroll: true })
    setSelected(true)
    const p = page
    const x0 = e.clientX
    const y0 = e.clientY
    let moved = false
    const onMove = (ev: globalThis.PointerEvent) => {
      const dx = ev.clientX - x0
      const dy = ev.clientY - y0
      if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      if (!moved) setDragging(true)
      moved = true
      moveTo(p, p.centerX + dx / k, p.centerY + dy / k, true)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      setDragging(false)
      setSnapped(false)
      gesture.commit()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      setSelected(false)
      boxRef.current?.blur()
      return
    }
    const step = e.shiftKey ? 0.05 : 0.01
    const d = {
      ArrowLeft: [-step * W, 0],
      ArrowRight: [step * W, 0],
      ArrowUp: [0, -step * H],
      ArrowDown: [0, step * H],
    }[e.key]
    if (!d || !page) return
    e.preventDefault()
    e.stopPropagation()
    setSelected(true)
    moveTo(page, page.centerX + d[0]!, page.centerY + d[1]!, false)
    gesture.commit()
  }

  if (!page) return null
  const box = page.box
  const active = selected || dragging
  return (
    <div className="pointer-events-none absolute inset-0">
      {dragging && snapped ? (
        <div
          className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-sky-400"
          data-testid="caption-snap-guide"
        />
      ) : null}
      <button
        ref={boxRef}
        type="button"
        aria-label={t('editor.captions.move')}
        aria-pressed={active}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
        onBlur={() => setSelected(false)}
        data-selected={active}
        data-testid="caption-box"
        className={cn(
          'pointer-events-auto absolute cursor-move touch-none rounded-[3px] border outline-none',
          active
            ? 'border-sky-400'
            : 'border-transparent hover:border-sky-400/80 focus-visible:border-sky-400',
        )}
        style={{
          left: box.left * k - OUTLINE_GAP,
          top: box.top * k - OUTLINE_GAP,
          width: box.width * k + 2 * OUTLINE_GAP,
          height: box.height * k + 2 * OUTLINE_GAP,
        }}
      />
    </div>
  )
}
