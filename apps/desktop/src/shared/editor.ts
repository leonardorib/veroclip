/** Types for the editor's data, shared by main and renderer. */
import type { CaptionSettings, Clip, ClipLayout, MediaInfo, Range, Word } from '@veroclip/core'

export interface ClipPatch {
  title?: string
  favorite?: boolean
  ranges?: Range[]
  captions?: CaptionSettings
}

export interface EditorData {
  clip: Clip
  /** 1-based rank by score, and every clip id in rank order (the clip switcher). */
  rank: number
  clipIds: string[]
  layout: ClipLayout
  media: MediaInfo | null
  language: string
  /** Transcript words from two minutes before the clip to two minutes after it. */
  words: Word[]
  /** Camera cuts near the clip (snap targets). */
  shots: number[]
}

/** For the Clips screen's live previews (`projects:clipPreviews`). */
export interface ClipPreviewsData {
  /** The source's display size; null before the project was probed. */
  media: Pick<MediaInfo, 'width' | 'height' | 'fps'> | null
  /** Saved layouts by clip id (clips without one use the default layout). */
  layouts: Record<string, ClipLayout>
  /** Each clip's kept transcript text, by clip id (the card's transcript). */
  texts: Record<string, string>
  /** Each clip's captions as the export burns them in, by clip id; missing = none. */
  captions: Record<string, { ass: string; firstStart: number }>
  /**
   * Clips that kept the default framing in the last "Analyzing faces" run: out of time
   * on this computer, or failed for another reason (counts of clips that still exist).
   */
  framing: { tooSlow: number; failed: number }
}
