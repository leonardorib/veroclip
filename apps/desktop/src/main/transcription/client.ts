/**
 * Main-process side of transcription (D-021): forks the utility process, sends one
 * request, relays progress, and resolves with the validated result. Cancelling kills
 * the process. The pipeline calls `startTranscription`.
 *
 * The fork function is injectable so tests can run the worker logic in-process.
 */
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { Logger } from '../logging/logger'
import {
  type TranscribeRequest,
  type TranscriptionErrorCode,
  WorkerMessageSchema,
  type WorkerResult,
} from './protocol'

export class TranscriptionError extends Error {
  override name = 'TranscriptionError'
  constructor(
    readonly code: TranscriptionErrorCode,
    message: string,
  ) {
    super(message)
  }
}

export interface WorkerHandle {
  readonly pid: number | undefined
  postMessage(message: unknown): void
  onMessage(listener: (data: unknown) => void): void
  onExit(listener: (code: number) => void): void
  kill(): void
}

export type ForkWorker = () => WorkerHandle

export interface TranscriptionProgress {
  fraction: number
  audioSeconds: number
  rssBytes: number
}

export interface StartOptions {
  onProgress?: (p: TranscriptionProgress) => void
  onLoaded?: (loadSeconds: number) => void
  signal?: AbortSignal
  log?: Logger
  fork?: ForkWorker
}

export interface TranscriptionJob {
  /** Resolves with the result; rejects with a `TranscriptionError`. */
  result: Promise<WorkerResult>
  cancel(): void
  readonly pid: number | undefined
}

/** The bundled worker sits next to the main bundle (`out/main/transcribe-worker.cjs`). */
export function workerScriptPath(): string {
  return path.join(__dirname, 'transcribe-worker.cjs')
}

/** Forks the real Electron utility process. */
export const forkUtilityProcess: ForkWorker = () => {
  // Required lazily so this module can be imported (and tested) outside Electron.
  const { utilityProcess } = require('electron') as typeof import('electron')
  const child = utilityProcess.fork(workerScriptPath(), [], {
    serviceName: 'VeroClip Transcription',
    stdio: 'inherit',
  })
  return {
    get pid() {
      return child.pid
    },
    postMessage: (m) => child.postMessage(m),
    onMessage: (l) => child.on('message', l),
    onExit: (l) => child.on('exit', l),
    kill: () => {
      child.kill()
    },
  }
}

export function startTranscription(
  request: Omit<TranscribeRequest, 'type' | 'id'>,
  options: StartOptions = {},
): TranscriptionJob {
  const id = randomUUID()
  const log = options.log
  const worker = (options.fork ?? forkUtilityProcess)()
  let settled = false
  let resolve!: (r: WorkerResult) => void
  let reject!: (e: TranscriptionError) => void
  const result = new Promise<WorkerResult>((res, rej) => {
    resolve = res
    reject = rej
  })

  const settle = (outcome: WorkerResult | TranscriptionError) => {
    if (settled) return
    settled = true
    options.signal?.removeEventListener('abort', cancel)
    worker.kill()
    if (outcome instanceof TranscriptionError) reject(outcome)
    else resolve(outcome)
  }
  const fail = (code: TranscriptionErrorCode, message: string) =>
    settle(new TranscriptionError(code, message))
  function cancel() {
    fail('cancelled', 'transcription cancelled')
  }

  worker.onMessage((data) => {
    const parsed = WorkerMessageSchema.safeParse(data)
    if (!parsed.success) {
      fail('protocol', 'invalid message from the transcription process')
      return
    }
    const m = parsed.data
    if (m.id !== id || settled) return
    switch (m.type) {
      case 'loaded':
        log?.info('transcription models loaded', { loadSeconds: m.loadSeconds })
        options.onLoaded?.(m.loadSeconds)
        break
      case 'progress':
        options.onProgress?.({
          fraction: m.fraction,
          audioSeconds: m.audioSeconds,
          rssBytes: m.rssBytes,
        })
        break
      case 'result':
        settle(m)
        break
      case 'error':
        log?.warn('transcription failed', { code: m.code })
        fail(m.code, m.message)
        break
    }
  })
  worker.onExit((code) => fail('crashed', `the transcription process exited (code ${code})`))
  if (options.signal?.aborted) queueMicrotask(cancel)
  else options.signal?.addEventListener('abort', cancel, { once: true })

  worker.postMessage({ type: 'transcribe', id, ...request })
  return {
    result,
    cancel,
    get pid() {
      return worker.pid
    },
  }
}
