/**
 * Downloading the speech models (first run, Settings, or on demand), through the
 * download manifest with checksums and resume (v0.md §3). One download at a time;
 * progress is broadcast to the renderer.
 */
import { AppError } from '@shared/errors'
import type { MainContext } from './context'
import { DownloadError } from './downloads/downloader'
import { entryTotalBytes, installEntry, isInstalled } from './downloads/manifest'
import { TRANSCRIPTION_MODELS } from './transcription/models'

export interface ModelsStatus {
  installed: boolean
  totalBytes: number
  downloading: boolean
  /** 0–1 while downloading. */
  progress: number | null
  /** Error code of the last failed download, until the next attempt. */
  error: string | null
}

export class ModelsService {
  private current: { controller: AbortController; promise: Promise<void> } | null = null
  private progress: number | null = null
  private lastError: string | null = null

  constructor(
    private readonly ctx: MainContext,
    private readonly onChange: (s: ModelsStatus) => void,
  ) {}

  async status(): Promise<ModelsStatus> {
    let installed = true
    for (const e of TRANSCRIPTION_MODELS)
      installed &&= await isInstalled(this.ctx.paths.modelsRoot, e)
    return {
      installed,
      totalBytes: TRANSCRIPTION_MODELS.reduce((n, e) => n + entryTotalBytes(e), 0),
      downloading: !!this.current,
      progress: this.current ? this.progress : null,
      error: this.lastError,
    }
  }

  /** Starts (or joins) the download. Resolves when it finishes. */
  download(): Promise<void> {
    if (this.current) return this.current.promise
    const controller = new AbortController()
    const total = TRANSCRIPTION_MODELS.reduce((n, e) => n + entryTotalBytes(e), 0)
    this.lastError = null
    const promise = (async () => {
      let done = 0
      this.progress = 0
      try {
        for (const entry of TRANSCRIPTION_MODELS) {
          const before = done
          await installEntry(this.ctx.paths.modelsRoot, entry, {
            signal: controller.signal,
            onProgress: (p) => {
              this.progress = Math.min(1, (before + p.bytes) / total)
              void this.status().then(this.onChange)
            },
          })
          done += entryTotalBytes(entry)
        }
        this.ctx.log.info('speech models installed')
      } catch (err) {
        this.lastError =
          err instanceof DownloadError
            ? err.code === 'disk-full'
              ? 'diskFull'
              : err.code === 'aborted'
                ? 'cancelled'
                : 'modelDownloadFailed'
            : 'modelDownloadFailed'
        if (err instanceof DownloadError) {
          if (err.code === 'disk-full') throw new AppError('diskFull')
          if (err.code === 'aborted') throw new AppError('cancelled')
          if (err.code === 'network' || err.code === 'http')
            throw new AppError('modelDownloadFailed', err.code)
          throw new AppError('modelDownloadFailed', err.code)
        }
        throw err
      } finally {
        this.current = null
        this.progress = null
        void this.status().then(this.onChange)
      }
    })()
    this.current = { controller, promise }
    void this.status().then(this.onChange)
    promise.catch(() => {})
    return promise
  }

  cancel(): void {
    this.current?.controller.abort()
  }
}
