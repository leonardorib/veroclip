/**
 * The transcription utility process's logic, kept free of Electron so tests can drive
 * it through a fake port. `transcribe-worker.ts` wires it to `process.parentPort`.
 *
 * One request per process: the main side forks a process per job and kills it to
 * cancel, so memory always returns to the OS.
 */
import fs from 'node:fs'
import type { EngineInput, EngineResult, EngineRunOptions, TranscriptionEngine } from './engine'
import { transcriptionModelPaths } from './models'
import { type TranscriptionErrorCode, type WorkerMessage, WorkerRequestSchema } from './protocol'
import { SherpaEngine, TranscriptionCancelled } from './sherpa-engine'
import { WavFormatError } from './wav-reader'

export interface WorkerPort {
  postMessage(message: unknown): void
  on(event: 'message', listener: (e: { data: unknown }) => void): void
}

export interface LoadableEngine extends TranscriptionEngine {
  load?(): Promise<number>
  /** Voice detection only (request mode 'vad'). */
  detectSpeech?(input: EngineInput, options?: EngineRunOptions): Promise<EngineResult>
}

type Request = ReturnType<typeof WorkerRequestSchema.parse>

export type EngineFactory = (req: Request) => LoadableEngine

export const sherpaEngineFactory: EngineFactory = (req) => {
  const models = transcriptionModelPaths(req.modelsRoot)
  const needed = req.mode === 'vad' ? [models.vad] : Object.values(models)
  for (const file of needed) {
    if (!fs.existsSync(file)) throw new WorkerFailure('models-missing', 'model files are missing')
  }
  return new SherpaEngine({
    models,
    threads: req.threads,
    modelsCwd: req.relativeModelPaths ? req.modelsRoot : undefined,
    vad: req.vad,
    chunk: req.chunk,
  })
}

export class WorkerFailure extends Error {
  constructor(
    readonly code: TranscriptionErrorCode,
    message: string,
  ) {
    super(message)
  }
}

/** Peak resident memory of this process, in bytes. */
export function peakRssBytes(): number {
  // libuv reports ru_maxrss in kilobytes on every platform.
  return Math.max(process.resourceUsage().maxRSS * 1024, process.memoryUsage.rss())
}

function classify(err: unknown): { code: TranscriptionErrorCode; message: string } {
  if (err instanceof WorkerFailure) return { code: err.code, message: err.message }
  if (err instanceof TranscriptionCancelled) return { code: 'cancelled', message: err.message }
  if (err instanceof WavFormatError) return { code: 'bad-audio', message: err.message }
  const e = err as NodeJS.ErrnoException
  if (e?.code === 'ENOENT' || e?.code === 'EACCES')
    return { code: 'bad-audio', message: `cannot read the audio file (${e.code})` }
  const message = e?.message ?? String(err)
  if (/sherpa-onnx|\.node|dlopen|DYLD|LoadLibrary|specified module/i.test(message))
    return { code: 'native-load', message }
  return { code: 'unknown', message }
}

export function runWorker(port: WorkerPort, factory: EngineFactory = sherpaEngineFactory): void {
  let busy = false
  port.on('message', (e) => {
    const parsed = WorkerRequestSchema.safeParse(e.data)
    const id =
      typeof (e.data as { id?: unknown })?.id === 'string' ? (e.data as { id: string }).id : '?'
    const send = (m: WorkerMessage) => port.postMessage(m)
    if (!parsed.success) {
      send({ type: 'error', id, code: 'protocol', message: 'invalid request' })
      return
    }
    if (busy) {
      send({ type: 'error', id, code: 'protocol', message: 'worker is busy' })
      return
    }
    busy = true
    void handle(parsed.data, factory, send).finally(() => {
      busy = false
    })
  })
}

async function handle(
  req: Request,
  factory: EngineFactory,
  send: (m: WorkerMessage) => void,
): Promise<void> {
  try {
    const engine = factory(req)
    if (req.mode === 'vad' && !engine.detectSpeech)
      throw new WorkerFailure('protocol', 'this engine has no voice-detection-only mode')
    if (req.mode !== 'vad' && engine.load) {
      const loadSeconds = await engine.load()
      send({ type: 'loaded', id: req.id, loadSeconds })
    }
    const input: EngineInput = {
      wavPath: req.wavPath,
      language: req.language,
      ...(req.startSec !== undefined ? { startSec: req.startSec } : {}),
      ...(req.endSec !== undefined ? { endSec: req.endSec } : {}),
    }
    const opts: EngineRunOptions = {
      onProgress: (p) =>
        send({
          type: 'progress',
          id: req.id,
          fraction: p.fraction,
          audioSeconds: p.audioSeconds,
          rssBytes: process.memoryUsage.rss(),
        }),
    }
    const result =
      req.mode === 'vad'
        ? await engine.detectSpeech!(input, opts)
        : await engine.transcribe(input, opts)
    const cpu = process.cpuUsage()
    send({
      type: 'result',
      id: req.id,
      result,
      peakRssBytes: peakRssBytes(),
      cpuSeconds: (cpu.user + cpu.system) / 1e6,
    })
  } catch (err) {
    const { code, message } = classify(err)
    send({ type: 'error', id: req.id, code, message })
  }
}
