/**
 * Face tracking (pipeline stage 7) runs in a hidden window with its own small page
 * (src/renderer/analysis.html → src/analysis/page), never in the main process. The app
 * and the CLI both use this class. One job runs at a time; faces stream back in batches.
 */
import path from 'node:path'
import { AppError } from '@shared/errors'
import type { FaceFrame } from '@veroclip/core'
import { BrowserWindow, type IpcMainEvent, ipcMain, protocol } from 'electron'
import {
  ANALYSIS_CHANNEL,
  DoneMessageSchema,
  ErrorMessageSchema,
  type FaceJob,
  FaceJobSchema,
  type FaceJobStats,
  FramesMessageSchema,
  NO_WEBGL_MESSAGE,
} from '../../analysis/messages'
import type { Logger } from '../logging/logger'
import { CancelledError } from '../media/process'

/** No message from the page for this long means it's stuck. */
const STALL_MS = 90_000
/**
 * Each job's time limit: a fixed part for setup, plus a share per second of video. The
 * low-end Windows laptop needs 0.12–0.16 s per second of clip (research/reframing.md,
 * 2026-12-05), so this leaves a wide margin for slower machines and Speaker clips, while
 * a computer where analysis crawls (a virtual machine without video decoding, a broken
 * driver) gives up after minutes instead of holding the project at "Analyzing faces".
 */
const BUDGET_BASE_MS = 30_000
const BUDGET_MS_PER_SOURCE_SEC = 2_000

/** How long a face job may take for this many seconds of video. */
export function faceJobBudgetMs(sourceSec: number, env: NodeJS.ProcessEnv = process.env): number {
  // Tests shorten it to see what the user sees when it runs out.
  const forced = env.VEROCLIP_TEST === '1' ? Number(env.VEROCLIP_FACE_BUDGET_MS) : Number.NaN
  if (Number.isFinite(forced) && forced >= 0) return forced
  return Math.round(BUDGET_BASE_MS + BUDGET_MS_PER_SOURCE_SEC * Math.max(0, sourceSec))
}
/**
 * The page sends "ready" as soon as its script runs. Without it in this long, the page
 * didn't load (under `pnpm dev`, a script the dev server couldn't serve once left a
 * project at "Analyzing faces" forever).
 */
const READY_MS = 60_000

export interface FaceJobResult {
  frames: FaceFrame[]
  stats: FaceJobStats
}

/** Where the analysis page is served from (the dev server, the app scheme, or a file). */
export function analysisPageTarget(): { url: string } | { file: string } {
  const dev = process.env.ELECTRON_RENDERER_URL
  if (dev) return { url: `${dev.replace(/\/$/, '')}/analysis.html` }
  // Packaged builds serve the renderer from the privileged app scheme (file:// is fused off).
  if (protocol.isProtocolHandled('veroclip-app')) {
    return { url: 'veroclip-app://renderer/analysis.html' }
  }
  return { file: path.join(__dirname, '../renderer/analysis.html') }
}

interface Pending {
  jobId: string
  frames: FaceFrame[]
  onProgress?(fraction: number): void
  resolve(r: FaceJobResult): void
  reject(err: unknown): void
  /** The stall timer (reset by every message) and the job's time limit. */
  timer: NodeJS.Timeout | null
  deadline: NodeJS.Timeout | null
}

export class FaceAnalyzer {
  private win: BrowserWindow | null = null
  private ready: Promise<void> | null = null
  private pending: Pending | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private seq = 0
  private onReady: (() => void) | null = null
  /** Set once the page failed to load: later jobs fail at once instead of waiting again. */
  private broken: Error | null = null
  private readonly listeners: [string, (e: IpcMainEvent, payload: unknown) => void][] = []

  constructor(private readonly log: Logger) {}

  private start(): Promise<void> {
    if (this.broken) return Promise.reject(this.broken)
    if (this.ready) return this.ready
    this.ready = new Promise<void>((resolveReady, rejectReady) => {
      const timer = setTimeout(() => {
        this.log.error('analysis page did not load', { seconds: READY_MS / 1000 })
        reject(new Error('the face analysis page did not load'))
        if (!win.isDestroyed()) win.destroy()
      }, READY_MS)
      const resolve = () => {
        clearTimeout(timer)
        resolveReady()
      }
      const reject = (err: unknown) => {
        clearTimeout(timer)
        this.onReady = null
        this.broken = err instanceof Error ? err : new Error(String(err))
        rejectReady(this.broken)
      }
      const win = new BrowserWindow({
        show: false,
        width: 320,
        height: 240,
        webPreferences: {
          preload: path.join(__dirname, '../preload/analysis.cjs'),
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          // A hidden window must not be throttled while it works.
          backgroundThrottling: false,
          spellcheck: false,
        },
      })
      this.win = win
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', (e) => e.preventDefault())
      win.webContents.on('console-message', (e) => {
        if (e.level === 'error' || e.level === 'warning')
          this.log.warn('analysis page', { message: e.message.slice(0, 500) })
      })
      win.webContents.on('render-process-gone', (_e, details) => {
        // A window we closed on purpose (a job out of time) isn't a crash.
        if (this.win !== win) return
        this.log.error('analysis page crashed', { reason: details.reason })
        this.fail(new Error(`face analysis stopped (${details.reason})`))
        this.win = null
        this.ready = null
      })
      win.on('closed', () => {
        if (this.win !== win) return
        this.win = null
        this.ready = null
      })

      this.onReady = resolve
      this.bind()

      const target = analysisPageTarget()
      const load = 'url' in target ? win.loadURL(target.url) : win.loadFile(target.file)
      load.catch(reject)
    })
    this.ready.catch(() => {
      this.ready = null
    })
    return this.ready
  }

  /** Registers the page's IPC listeners once; only our hidden window is listened to. */
  private bind(): void {
    if (this.listeners.length > 0) return
    const on = (channel: string, fn: (payload: unknown) => void) => {
      const handler = (e: IpcMainEvent, payload: unknown) => {
        if (e.sender !== this.win?.webContents) return
        fn(payload)
      }
      ipcMain.on(channel, handler)
      this.listeners.push([channel, handler])
    }
    on(ANALYSIS_CHANNEL.ready, () => this.onReady?.())
    on(ANALYSIS_CHANNEL.frames, (p) => {
      const m = FramesMessageSchema.safeParse(p)
      const job = this.pending
      if (!m.success || !job || m.data.jobId !== job.jobId) return
      this.touch(job)
      for (const f of m.data.frames) job.frames.push(f)
      job.onProgress?.(m.data.progress)
    })
    on(ANALYSIS_CHANNEL.done, (p) => {
      const m = DoneMessageSchema.safeParse(p)
      const job = this.pending
      if (!m.success || !job || m.data.jobId !== job.jobId) return
      this.settle()
      job.resolve({ frames: job.frames, stats: m.data.stats })
    })
    on(ANALYSIS_CHANNEL.error, (p) => {
      const m = ErrorMessageSchema.safeParse(p)
      const job = this.pending
      if (!m.success || !job || m.data.jobId !== job.jobId) return
      this.settle()
      job.reject(
        m.data.message === 'cancelled'
          ? new CancelledError()
          : m.data.message === NO_WEBGL_MESSAGE
            ? new AppError('speakerNeedsGraphics', 'face analysis: no WebGL for MediaPipe')
            : new Error(`face analysis failed: ${m.data.message}`),
      )
    })
  }

  private touch(job: Pending): void {
    if (job.timer) clearTimeout(job.timer)
    job.timer = setTimeout(
      () =>
        this.abandon(
          new AppError('faceAnalysisTooSlow', `stalled: no progress in ${STALL_MS / 1000} s`),
        ),
      STALL_MS,
    )
  }

  private settle(): void {
    if (this.pending?.timer) clearTimeout(this.pending.timer)
    if (this.pending?.deadline) clearTimeout(this.pending.deadline)
    this.pending = null
  }

  /**
   * Gives up on the running job and closes the page, which may still be working on it
   * (it only checks for a cancel between steps). The next job, if any, gets a fresh page.
   */
  private abandon(err: Error): void {
    if (!this.pending) return
    this.log.warn('face analysis gave up on a clip', { reason: err.message })
    this.fail(err)
    const win = this.win
    this.win = null
    this.ready = null
    if (win && !win.isDestroyed()) win.destroy()
  }

  private fail(err: unknown): void {
    const job = this.pending
    if (!job) return
    this.settle()
    job.reject(err)
  }

  /** Runs one job (queued behind any running one). */
  analyze(
    input: Omit<FaceJob, 'jobId'>,
    options: { signal?: AbortSignal; onProgress?(fraction: number): void } = {},
  ): Promise<FaceJobResult> {
    const run = async (): Promise<FaceJobResult> => {
      if (options.signal?.aborted) throw new CancelledError()
      await this.start()
      const job = FaceJobSchema.parse({ ...input, jobId: `job-${++this.seq}` })
      return new Promise<FaceJobResult>((resolve, reject) => {
        const pending: Pending = {
          jobId: job.jobId,
          frames: [],
          onProgress: options.onProgress,
          resolve,
          reject,
          timer: null,
          deadline: null,
        }
        this.pending = pending
        this.touch(pending)
        const sourceSec = job.ranges.reduce((a, [s, e]) => a + Math.max(0, e - s), 0)
        const budget = faceJobBudgetMs(sourceSec)
        pending.deadline = setTimeout(
          () =>
            this.abandon(
              new AppError(
                'faceAnalysisTooSlow',
                `over the ${Math.round(budget / 1000)} s limit for ${Math.round(sourceSec)} s of video`,
              ),
            ),
          budget,
        )
        const onAbort = () =>
          this.win?.webContents.send(ANALYSIS_CHANNEL.cancel, { jobId: job.jobId })
        options.signal?.addEventListener('abort', onAbort, { once: true })
        this.win?.webContents.send(ANALYSIS_CHANNEL.job, job)
      })
    }
    const result = this.queue.then(run, run)
    this.queue = result.catch(() => undefined)
    return result
  }

  dispose(): void {
    this.fail(new CancelledError())
    for (const [channel, handler] of this.listeners) ipcMain.removeListener(channel, handler)
    this.listeners.length = 0
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = null
    this.ready = null
  }
}
