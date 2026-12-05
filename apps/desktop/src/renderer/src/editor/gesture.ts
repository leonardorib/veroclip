/**
 * One undo step per continuous gesture (a slider drag, a crop drag, a boundary drag):
 * the first change pauses the history and remembers the document; the end pushes that
 * document as a single undo step (store.ts `beginGesture`/`endGesture`).
 */
import { useEffect, useMemo } from 'react'
import { beginGesture, type EditorDoc, endGesture, useEditor } from './store'

export interface Gesture {
  /** Call before every change of the gesture. */
  change(): void
  /** Call once when the gesture ends (pointer up, slider commit). */
  commit(): void
}

export function createGesture(): Gesture {
  let before: EditorDoc | null | undefined
  return {
    change() {
      if (before !== undefined) return
      before = useEditor.getState().doc
      beginGesture()
    },
    commit() {
      if (before === undefined) return
      const b = before
      before = undefined
      endGesture(b)
    },
  }
}

/** A gesture that's also committed if the component unmounts mid-drag. */
export function useGesture(): Gesture {
  const g = useMemo(createGesture, [])
  useEffect(() => () => g.commit(), [g])
  return g
}
