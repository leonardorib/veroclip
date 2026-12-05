/**
 * The editor's playback state, shared by the preview, the timeline, the panels and the
 * keyboard shortcuts. The playhead itself lives in the editor store (source seconds);
 * seeking is just `useEditor.getState().setPlayhead(t)` and the preview follows it.
 */
import { create } from 'zustand'
import type { ClipPreviewHandle } from './clip-preview'

interface PlayerState {
  playing: boolean
  /** The preview's `<video>`, for the Reframe panel's source frame. */
  video: HTMLVideoElement | null
}

export const usePlayer = create<PlayerState>(() => ({ playing: false, video: null }))

let handle: ClipPreviewHandle | null = null

export const player = {
  attach(h: ClipPreviewHandle | null): void {
    handle = h
  },
  toggle(): void {
    handle?.toggle()
  },
  play(): void {
    handle?.play()
  },
  pause(): void {
    handle?.pause()
  },
  handle(): ClipPreviewHandle | null {
    return handle
  },
}
