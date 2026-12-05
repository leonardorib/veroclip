/** The caption preview page's test hooks (src/renderer/src/screens/dev-captions.tsx). */
interface CaptionDevStats {
  requested: number
  drawn: number
  skipped: number
  durations: number[]
}

interface Window {
  __captionDev?: {
    set(options: {
      template?: string
      panel?: 'small' | 'medium' | 'parity'
      wordsPerSecond?: number
      duration?: number
      background?: string
      playing?: boolean
      captions?: boolean
    }): void
    renderAt(outputTime: number): void
    stats(): CaptionDevStats | null
    resetStats(): void
    ass(): string
    ready(): boolean
  }
}
