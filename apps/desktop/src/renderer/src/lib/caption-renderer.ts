/**
 * The caption preview engine (D-013, PLAN.md §5 "Caption preview"): JASSUB, libass compiled
 * to WebAssembly, draws the same ASS file the export burns in with libass in ffmpeg.
 *
 * Everything JASSUB needs is a bundled renderer asset, served from `veroclip-app://` in
 * builds: its worker, both WASM builds (SIMD and plain) with their Emscripten glue, and
 * the caption fonts from `packages/captions/fonts/ttf`. Nothing comes from a CDN, system
 * fonts are never queried (`queryFonts: false`), and JASSUB's own default font is never
 * loaded (a bundled face is the default).
 *
 * JASSUB runs in canvas mode: the caller drives the clock with `render(outputTime)`, in
 * output-timeline seconds (D-023). The canvas fills whatever box it's given; the ASS's
 * PlayRes sets the coordinate space, so a 405×720 panel shows a 1080×1920 script scaled.
 */
import JASSUB from 'jassub'
import wasmWorkerUrl from 'jassub/dist/wasm/jassub-worker.js?url'
import wasmUrl from 'jassub/dist/wasm/jassub-worker.wasm?url'
import modernWasmWorkerUrl from 'jassub/dist/wasm/jassub-worker-modern.js?url'
import modernWasmUrl from 'jassub/dist/wasm/jassub-worker-modern.wasm?url'
import workerUrl from 'jassub/dist/worker/worker.js?worker&url'
import {
  assPlayRes,
  CAPTION_DEFAULT_FONT,
  captionFontUrls,
  type ScriptSize,
} from './caption-assets'

const fontModules = import.meta.glob<string>('@caption-fonts/*.ttf', {
  query: '?url',
  import: 'default',
  eager: true,
})

/** Absolute URL: the worker resolves relative URLs against its own location. */
function absolute(url: string): string {
  return new URL(url, window.location.href).href
}

export interface CaptionRenderStats {
  /** render() calls. */
  requested: number
  /** Frames JASSUB drew. */
  drawn: number
  /** Requests that arrived while a frame was still being drawn (JASSUB keeps only the latest). */
  skipped: number
  /** Request → drawn, milliseconds, for the frames that were drawn (latest 5000). */
  durations: number[]
}

const MAX_DURATIONS = 5000

export class CaptionRenderer {
  readonly ready: Promise<void>
  readonly stats: CaptionRenderStats = { requested: 0, drawn: 0, skipped: 0, durations: [] }
  private readonly jassub: JASSUB
  private size: ScriptSize
  private time = 0
  private destroyed = false
  private queuedAss: string | null = null
  private applying: Promise<void> | null = null

  constructor(canvas: HTMLCanvasElement, ass: string) {
    this.size = assPlayRes(ass)
    this.jassub = new JASSUB({
      canvas,
      subContent: ass,
      workerUrl: absolute(workerUrl),
      wasmUrl: absolute(wasmUrl),
      modernWasmUrl: absolute(modernWasmUrl),
      wasmWorkerUrl: absolute(wasmWorkerUrl),
      modernWasmWorkerUrl: absolute(modernWasmWorkerUrl),
      fonts: captionFontUrls(fontModules).map(absolute),
      defaultFont: CAPTION_DEFAULT_FONT,
      queryFonts: false,
    })
    this.ready = this.jassub.ready
  }

  /** Draws the captions at `outputTime` (seconds). `repaint` redraws even if nothing changed. */
  async render(outputTime: number, repaint = false): Promise<void> {
    this.time = outputTime
    await this.ready
    if (this.destroyed) return
    this.stats.requested++
    const busy = this.jassub.busy
    if (busy) this.stats.skipped++
    const t0 = performance.now()
    await this.jassub.manualRender(
      {
        mediaTime: outputTime,
        width: this.size.width,
        height: this.size.height,
        expectedDisplayTime: t0,
      },
      repaint,
    )
    if (busy || this.destroyed) return
    this.stats.drawn++
    const d = this.stats.durations
    d.push(performance.now() - t0)
    if (d.length > MAX_DURATIONS) d.splice(0, d.length - MAX_DURATIONS)
  }

  /**
   * Replaces the captions (the user edited text or style). Edits that arrive while one is
   * being applied are coalesced: only the latest is loaded. The canvas keeps the old
   * frame until the new one is drawn, so there's no flicker.
   */
  setAss(ass: string): Promise<void> {
    this.queuedAss = ass
    if (!this.applying) {
      this.applying = this.flush().finally(() => {
        this.applying = null
      })
    }
    return this.applying
  }

  private async flush(): Promise<void> {
    await this.ready
    while (this.queuedAss !== null && !this.destroyed) {
      const next = this.queuedAss
      this.queuedAss = null
      await this.jassub.renderer.setTrack(next)
      this.size = assPlayRes(next)
      await this.render(this.time, true)
    }
  }

  /** Redraws the current frame, e.g. after the panel was resized. */
  repaint(): Promise<void> {
    return this.render(this.time, true)
  }

  /** Stops the worker and frees libass's memory. The canvas is removed from the page. */
  async destroy(): Promise<void> {
    if (this.destroyed) return
    this.destroyed = true
    await this.jassub.destroy().catch(() => {})
  }
}
