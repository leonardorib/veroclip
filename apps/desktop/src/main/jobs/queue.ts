/**
 * The processing queue (M5a): one heavy job at a time, cancellable, resumed after a
 * restart. A job runs a project's stages in order; each stage caches its outputs
 * (pipeline/stages.ts), so a resumed or retried job skips what's already done.
 * Kept free of Electron imports: the power-save blocker and event broadcast are injected.
 */
import { AppError } from '@shared/errors'
import type { TranscribeDetail } from '@shared/ipc'
import type { Logger } from '../logging/logger'
import { CancelledError } from '../media/process'
import type { ProjectStore } from '../storage/projects'
import type { HeavyLock } from './heavy-lock'

export const STAGE_ORDER = [
  'download',
  'prepare',
  'transcribe',
  'findClips',
  'preview',
  'analyzeFaces',
] as const
export type StageName = (typeof STAGE_ORDER)[number]

export interface StageContext {
  projectId: string
  signal: AbortSignal
  progress(fraction: number): void
  /** Extra live detail for the processing view (transcription with Groq, D-025). */
  detail?(d: TranscribeDetail | null): void
}

export type StageFn = (s: StageContext) => Promise<void>

export interface JobProgress {
  projectId: string
  stage: StageName
  progress: number
  /** Estimated seconds left in this stage, or null while unknown. */
  etaSec: number | null
  detail?: TranscribeDetail | null
}

export interface QueueDeps {
  projects: ProjectStore
  log: Logger
  /** Stages for a project, in order (link imports add `download`). */
  stagesFor(projectId: string): Promise<{ name: StageName; run: StageFn }[]>
  onProgress(p: JobProgress): void
  onChanged(): void
  /** Keeps the computer awake while a job runs; returns a release function. */
  keepAwake(): () => void
  /** Shared with exports: one heavy job at a time. */
  lock?: HeavyLock
  now?(): number
}

export class JobQueue {
  private queue: string[] = []
  private running: { id: string; controller: AbortController } | null = null
  private idleWaiters: (() => void)[] = []

  constructor(private readonly deps: QueueDeps) {}

  get active(): string | null {
    return this.running?.id ?? null
  }

  get pending(): readonly string[] {
    return this.queue
  }

  async enqueue(id: string): Promise<void> {
    if (this.running?.id === id || this.queue.includes(id)) return
    this.queue.push(id)
    await this.deps.projects.setState(id, { status: 'queued', errorCode: null })
    this.deps.onChanged()
    void this.pump()
  }

  /** Cancels a running or queued job. The project is marked failed with `cancelled`. */
  async cancel(id: string): Promise<void> {
    if (this.running?.id === id) {
      this.running.controller.abort()
      return
    }
    const i = this.queue.indexOf(id)
    if (i >= 0) {
      this.queue.splice(i, 1)
      await this.deps.projects.setState(id, {
        status: 'failed',
        errorCode: 'cancelled',
        progress: null,
      })
      this.deps.onChanged()
    }
  }

  /** Re-queues projects that were queued or processing when the app last quit. */
  async resume(): Promise<string[]> {
    const ids = (await this.deps.projects.list())
      .filter((p) => p.status === 'queued' || p.status === 'processing')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((p) => p.id)
    for (const id of ids) await this.enqueue(id)
    return ids
  }

  /** Resolves when nothing is running or queued (tests and the CLI). */
  whenIdle(): Promise<void> {
    if (!this.running && this.queue.length === 0) return Promise.resolve()
    return new Promise((r) => this.idleWaiters.push(r))
  }

  private async pump(): Promise<void> {
    if (this.running) return
    const id = this.queue.shift()
    if (!id) {
      for (const w of this.idleWaiters.splice(0)) w()
      return
    }
    const controller = new AbortController()
    this.running = { id, controller }
    const unlock = this.deps.lock ? await this.deps.lock.acquire() : () => {}
    const release = this.deps.keepAwake()
    try {
      await this.runJob(id, controller.signal)
    } finally {
      release()
      unlock()
      this.running = null
      this.deps.onChanged()
      void this.pump()
    }
  }

  private async runJob(id: string, signal: AbortSignal): Promise<void> {
    const { projects, log } = this.deps
    const now = this.deps.now ?? Date.now
    let current: StageName | null = null
    try {
      const stages = await this.deps.stagesFor(id)
      await projects.setState(id, { status: 'processing', errorCode: null })
      for (const stage of stages) {
        if (signal.aborted) throw new CancelledError()
        current = stage.name
        await projects.setState(id, { status: 'processing', stage: stage.name, progress: 0 })
        this.deps.onChanged()
        const started = now()
        let lastPersist = started
        let detail: TranscribeDetail | null = null
        let last = { f: 0, etaSec: null as number | null }
        // A stage can begin partway (the preview encode starts during clip finding), so
        // the ETA uses the progress made since this stage began.
        let startF: number | null = null
        await stage.run({
          projectId: id,
          signal,
          detail: (d) => {
            detail = d
            this.deps.onProgress({
              projectId: id,
              stage: stage.name,
              progress: last.f,
              etaSec: last.etaSec,
              detail,
            })
          },
          progress: (fraction) => {
            const f = Math.max(0, Math.min(1, fraction))
            const elapsed = (now() - started) / 1000
            // Only a value reported right away is a head start; later ones are progress.
            startF ??= elapsed < 1 ? f : 0
            const made = f - startF
            const etaSec =
              made > 0.02 && elapsed > 2 ? Math.round((elapsed / made) * (1 - f)) : null
            last = { f, etaSec }
            this.deps.onProgress({ projectId: id, stage: stage.name, progress: f, etaSec, detail })
            if (now() - lastPersist > 5000) {
              lastPersist = now()
              void projects.setState(id, { progress: f }).catch(() => {})
            }
          },
        })
        log.info('stage done', {
          id,
          stage: stage.name,
          seconds: Math.round((now() - started) / 100) / 10,
        })
      }
      await projects.setState(id, { status: 'ready', stage: null, progress: null, errorCode: null })
      await projects.index(id)
    } catch (err) {
      const cancelled =
        err instanceof CancelledError || signal.aborted || (err as Error)?.name === 'AbortError'
      const code = cancelled ? 'cancelled' : err instanceof AppError ? err.code : 'generic'
      if (!cancelled) log.error('job failed', err, { id, stage: current, code })
      await projects.setState(id, {
        status: 'failed',
        stage: current,
        errorCode: code,
        progress: null,
      })
    }
  }
}
