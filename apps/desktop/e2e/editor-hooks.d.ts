/** The editor's test hooks (src/renderer/src/screens/editor.tsx, VEROCLIP_TEST=1). */
interface Window {
  __veroclipEditor?: {
    seekOutput(t: number): Promise<void>
    canvasPixels(): { width: number; height: number; rgba: string } | null
    outputTime(): number
    flush(): Promise<void>
  }
}
