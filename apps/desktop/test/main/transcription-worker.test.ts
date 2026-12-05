import { TranscriptSchema } from '@veroclip/core'
import { describe, expect, it } from 'vitest'
import {
  type ForkWorker,
  startTranscription,
  TranscriptionError,
} from '../../src/main/transcription/client'
import type { EngineResult } from '../../src/main/transcription/engine'
import { buildTranscript, transcriptToText } from '../../src/main/transcription/transcript'
import { WavFormatError } from '../../src/main/transcription/wav-reader'
import {
  type EngineFactory,
  runWorker,
  type WorkerPort,
} from '../../src/main/transcription/worker-runtime'

const sample: EngineResult = {
  words: [
    { text: 'Olá,', start: 1, end: 1.4 },
    { text: 'mundo.', start: 1.5, end: 2 },
    { text: 'Tudo', start: 4, end: 4.3 },
    { text: 'bem?', start: 4.3, end: 4.6 },
  ],
  speech: [
    [0.9, 2.1],
    [3.9, 4.7],
  ],
  duration: 10,
  engine: { name: 'sherpa-onnx', model: 'parakeet-tdt-0.6b-v3-int8' },
  stats: {
    loadSeconds: 0.1,
    transcribeSeconds: 0.2,
    audioSeconds: 10,
    speechSeconds: 2,
    chunks: 1,
    threads: 2,
  },
}

/** Runs the worker runtime in-process behind the same handle the client uses. */
function inProcessFork(factory: EngineFactory, opts: { exitOnKill?: boolean } = {}) {
  const stats = { killed: 0 }
  const fork: ForkWorker = () => {
    const toClient: ((d: unknown) => void)[] = []
    const toWorker: ((e: { data: unknown }) => void)[] = []
    const exits: ((c: number) => void)[] = []
    const port: WorkerPort = {
      postMessage: (m) =>
        setImmediate(() => {
          for (const l of toClient) l(m)
        }),
      on: (_e, l) => toWorker.push(l),
    }
    runWorker(port, factory)
    return {
      pid: 4242,
      postMessage: (m) =>
        setImmediate(() => {
          for (const l of toWorker) l({ data: m })
        }),
      onMessage: (l) => toClient.push(l),
      onExit: (l) => exits.push(l),
      kill: () => {
        stats.killed++
        if (opts.exitOnKill)
          setImmediate(() => {
            for (const l of exits) l(0)
          })
      },
    }
  }
  return { fork, stats }
}

const request = { wavPath: '/x/áudio.wav', language: 'pt', modelsRoot: '/m' }

describe('transcription client ↔ worker', () => {
  it('relays load time and progress, then resolves with the validated result', async () => {
    const { fork, stats } = inProcessFork(() => ({
      load: async () => 1.5,
      transcribe: async (_input, o) => {
        o?.onProgress?.({ fraction: 0.5, audioSeconds: 5 })
        return sample
      },
    }))
    const progress: number[] = []
    let loaded = 0
    const job = startTranscription(request, {
      fork,
      onProgress: (p) => progress.push(p.fraction),
      onLoaded: (s) => {
        loaded = s
      },
    })
    const r = await job.result
    expect(loaded).toBe(1.5)
    expect(progress).toEqual([0.5])
    expect(r.result.words).toHaveLength(4)
    expect(r.peakRssBytes).toBeGreaterThan(0)
    expect(stats.killed).toBe(1) // the process is released after each job
  })

  it('maps engine errors to codes', async () => {
    const { fork } = inProcessFork(() => ({
      transcribe: async () => {
        throw new WavFormatError('expected 16000 Hz mono')
      },
    }))
    const err = await startTranscription(request, { fork }).result.catch((e) => e)
    expect(err).toBeInstanceOf(TranscriptionError)
    expect(err.code).toBe('bad-audio')
  })

  it('cancels by killing the process', async () => {
    const { fork, stats } = inProcessFork(
      () => ({ transcribe: () => new Promise<EngineResult>(() => {}) }),
      { exitOnKill: true },
    )
    const controller = new AbortController()
    const job = startTranscription(request, { fork, signal: controller.signal })
    setTimeout(() => controller.abort(), 5)
    const err = await job.result.catch((e) => e)
    expect(err.code).toBe('cancelled')
    expect(stats.killed).toBeGreaterThanOrEqual(1)
  })

  it('reports a crash when the process exits early', async () => {
    const fork: ForkWorker = () => {
      let onExit: (c: number) => void = () => {}
      return {
        pid: 1,
        postMessage: () => setImmediate(() => onExit(134)),
        onMessage: () => {},
        onExit: (l) => {
          onExit = l
        },
        kill: () => {},
      }
    }
    const err = await startTranscription(request, { fork }).result.catch((e) => e)
    expect(err.code).toBe('crashed')
  })

  it('rejects malformed messages from the worker', async () => {
    const fork: ForkWorker = () => {
      let onMessage: (d: unknown) => void = () => {}
      return {
        pid: 1,
        postMessage: () => setImmediate(() => onMessage({ type: 'result', id: 'x', bogus: 1 })),
        onMessage: (l) => {
          onMessage = l
        },
        onExit: () => {},
        kill: () => {},
      }
    }
    const err = await startTranscription(request, { fork }).result.catch((e) => e)
    expect(err.code).toBe('protocol')
  })

  it('answers invalid requests with a protocol error', async () => {
    const sent: unknown[] = []
    let listener: (e: { data: unknown }) => void = () => {}
    runWorker({ postMessage: (m) => sent.push(m), on: (_e, l) => (listener = l) }, () => {
      throw new Error('unused')
    })
    listener({ data: { type: 'transcribe', id: 'a' } })
    expect(sent[0]).toMatchObject({ type: 'error', id: 'a', code: 'protocol' })
  })
})

describe('transcript files', () => {
  it('builds a valid core Transcript', () => {
    const t = buildTranscript(sample, { language: 'pt', sourceHash: 'sha256:abc' })
    expect(TranscriptSchema.parse(t)).toEqual(t)
    expect(t.version).toBe(1)
    expect(t.engine).toEqual({ name: 'sherpa-onnx', model: 'parakeet-tdt-0.6b-v3-int8' })
  })

  it('writes one line per sentence with times', () => {
    expect(transcriptToText(sample.words, { offset: 60 })).toBe(
      '[01:01.0] Olá, mundo.\n[01:04.0] Tudo bem?\n',
    )
  })
})
