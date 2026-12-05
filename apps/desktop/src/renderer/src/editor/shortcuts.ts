/**
 * Editor keyboard shortcuts (design.md "Keyboard shortcuts"): Space play/pause, ←/→ one
 * frame, Shift+←/→ one second, S split at the playhead, Delete removes the selected
 * sentence (Trim) or segment (otherwise), Cmd/Ctrl+Z undo, Shift+Cmd/Ctrl+Z (or Ctrl+Y)
 * redo. Ignored while typing, and on controls that use those keys themselves.
 */
import {
  outputDuration,
  outputToSource,
  sentenceState,
  sourceToOutputClamped,
} from '@veroclip/core'
import { useEffect } from 'react'
import { player } from './player'
import { sentenceIndexAt } from './preview-math'
import { redo, undo, useEditor } from './store'

/** Elements whose own keyboard handling wins. */
function ownsKeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  if (target.closest('input, textarea, select, [data-own-keys]')) return true
  const role = target.getAttribute('role')
  return (
    role === 'slider' ||
    role === 'option' ||
    role === 'menuitem' ||
    role === 'combobox' ||
    role === 'listbox'
  )
}

/** Arrow keys are also owned by radio-like groups (tabs, toggle groups). */
function ownsArrows(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const role = target.getAttribute('role')
  return (
    role === 'radio' || role === 'tab' || !!target.closest('[role="radiogroup"], [role="tablist"]')
  )
}

export function stepOutput(deltaSec: number): void {
  const s = useEditor.getState()
  const ranges = s.doc?.ranges
  if (!ranges) return
  player.pause()
  const out = sourceToOutputClamped(ranges, s.playhead)
  const next = Math.min(outputDuration(ranges), Math.max(0, out + deltaSec))
  s.setPlayhead(outputToSource(ranges, next))
}

export function deleteSelection(): void {
  const s = useEditor.getState()
  if (!s.doc) return
  if (s.tool === 'trim') {
    const i = sentenceIndexAt(s.sentences, s.playhead)
    const sentence = s.sentences[i]
    if (sentence && sentenceState(s.doc.ranges, sentence) === 'kept') s.toggleSentence(i)
    return
  }
  s.mergeSegment(s.selectedSegment)
}

export function useEditorShortcuts(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || ownsKeys(e.target)) return
      const mod = e.metaKey || e.ctrlKey
      const key = e.key.toLowerCase()
      if (mod && key === 'z') {
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
        return
      }
      if (mod && key === 'y') {
        e.preventDefault()
        redo()
        return
      }
      if (mod || e.altKey) return
      const s = useEditor.getState()
      const fps = s.data?.media?.fps || 30
      if (e.key === ' ') {
        e.preventDefault()
        player.toggle()
      } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !ownsArrows(e.target)) {
        e.preventDefault()
        const dir = e.key === 'ArrowLeft' ? -1 : 1
        stepOutput(dir * (e.shiftKey ? 1 : 1 / fps))
      } else if (key === 's' && !e.shiftKey) {
        e.preventDefault()
        s.splitAtPlayhead()
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        deleteSelection()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [enabled])
}
