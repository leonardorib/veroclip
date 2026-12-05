/**
 * The local transcription engine (D-021): Silero VAD finds speech, Parakeet TDT
 * 0.6B v3 (int8) transcribes it, both through sherpa-onnx's Node bindings.
 *
 * The WAV is streamed in 5-second blocks. Only the audio still needed by voice
 * detection or by the chunk being assembled stays in memory, so memory doesn't grow
 * with the file's length.
 *
 * Plain Node (no Electron imports): it runs in the transcription utility process and
 * directly under Vitest.
 */
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import type { Word } from '@veroclip/core'
import type * as Sherpa from 'sherpa-onnx-node'
import { ChunkPlanner, mergeRanges, type SampleRange, splitLongRange } from './chunker'
import type { EngineInput, EngineResult, EngineRunOptions, TranscriptionEngine } from './engine'
import type { ModelPaths } from './models'
import { groupTokensIntoWords } from './tokens'
import { assertMono16k, readWavChunks, readWavInfo } from './wav-reader'

export const SAMPLE_RATE = 16000
export const ENGINE_NAME = 'sherpa-onnx'
export const MODEL_NAME = 'parakeet-tdt-0.6b-v3-int8'

export interface VadSettings {
  threshold: number
  minSilenceSeconds: number
  minSpeechSeconds: number
  maxSpeechSeconds: number
}

export interface ChunkSettings {
  maxSeconds: number
  maxGapSeconds: number
  padSeconds: number
}

export interface SherpaEngineOptions {
  models: ModelPaths
  /** Threads for the recognizer (voice detection uses one). */
  threads?: number
  /**
   * When set, the process changes its working directory here and hands sherpa-onnx
   * model paths relative to it. sherpa-onnx opens model files with narrow-char paths,
   * which can fail on Windows for folders like `C:\Users\João\…`; relative ASCII names
   * avoid that. Only for a dedicated process (the utility process), never the main one.
   */
  modelsCwd?: string
  vad?: Partial<VadSettings>
  chunk?: Partial<ChunkSettings>
}

export const DEFAULT_VAD: VadSettings = {
  threshold: 0.5,
  minSilenceSeconds: 0.3,
  minSpeechSeconds: 0.25,
  maxSpeechSeconds: 20,
}

/** The voice detector's sample buffer, in seconds (see createVad). */
export const VAD_BUFFER_SECONDS = 180

export const DEFAULT_CHUNK: ChunkSettings = {
  maxSeconds: 30,
  maxGapSeconds: 1.5,
  padSeconds: 0.25,
}

/**
 * Threads for the recognizer: half the logical cores (≈ physical cores), at most 4.
 * On the 4-core target laptop that's 4; measured in research/transcription.md.
 */
export function defaultThreads(logicalCores = os.availableParallelism()): number {
  return Math.max(1, Math.min(4, Math.floor(logicalCores / 2)))
}

export class TranscriptionCancelled extends Error {
  override name = 'TranscriptionCancelled'
  constructor() {
    super('transcription cancelled')
  }
}

let sherpaModule: typeof Sherpa | null = null
/** Loads the native module lazily, so importing this file never touches it. */
export function loadSherpa(): typeof Sherpa {
  if (!sherpaModule) {
    const req = createRequire(import.meta.url)
    sherpaModule = req('sherpa-onnx-node') as typeof Sherpa
  }
  return sherpaModule
}

/** Holds a sliding window of the source audio, addressed by absolute sample index. */
export class SampleWindow {
  private data = new Float32Array(SAMPLE_RATE * 60)
  private length = 0
  /** Absolute index of `data[0]`. */
  private base = 0

  get end(): number {
    return this.base + this.length
  }

  get start(): number {
    return this.base
  }

  append(samples: Float32Array): void {
    if (this.length + samples.length > this.data.length) {
      const next = new Float32Array(Math.max(this.data.length * 2, this.length + samples.length))
      next.set(this.data.subarray(0, this.length))
      this.data = next
    }
    this.data.set(samples, this.length)
    this.length += samples.length
  }

  /** A copy of `[start, end)`, clamped to what's held. */
  slice(start: number, end: number): Float32Array {
    const s = Math.max(start, this.base) - this.base
    const e = Math.min(end, this.end) - this.base
    return this.data.slice(s, Math.max(s, e))
  }

  /** Forgets everything before `index`. */
  dropBefore(index: number): void {
    const n = Math.min(Math.max(0, index - this.base), this.length)
    if (n === 0) return
    this.data.copyWithin(0, n, this.length)
    this.length -= n
    this.base += n
  }
}

export class SherpaEngine implements TranscriptionEngine {
  private recognizer: Sherpa.OfflineRecognizer | null = null
  private loadSeconds = 0
  readonly threads: number
  private readonly vad: VadSettings
  private readonly chunk: ChunkSettings

  constructor(private readonly options: SherpaEngineOptions) {
    this.threads = options.threads ?? defaultThreads()
    this.vad = { ...DEFAULT_VAD, ...options.vad }
    this.chunk = { ...DEFAULT_CHUNK, ...options.chunk }
  }

  private modelPath(p: string): string {
    const cwd = this.options.modelsCwd
    return cwd ? path.relative(cwd, p) : p
  }

  /** Loads the models (once). Returns the seconds it took. */
  async load(): Promise<number> {
    if (this.recognizer) return this.loadSeconds
    if (this.options.modelsCwd) process.chdir(this.options.modelsCwd)
    const sherpa = loadSherpa()
    const m = this.options.models
    const t0 = performance.now()
    this.recognizer = await sherpa.OfflineRecognizer.createAsync({
      featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
      modelConfig: {
        transducer: {
          encoder: this.modelPath(m.encoder),
          decoder: this.modelPath(m.decoder),
          joiner: this.modelPath(m.joiner),
        },
        tokens: this.modelPath(m.tokens),
        numThreads: this.threads,
        provider: 'cpu',
        debug: 0,
        modelType: 'nemo_transducer',
      },
      decodingMethod: 'greedy_search',
    })
    this.loadSeconds = (performance.now() - t0) / 1000
    return this.loadSeconds
  }

  private createVad(): Sherpa.Vad {
    const sherpa = loadSherpa()
    return new sherpa.Vad(
      {
        sileroVad: {
          model: this.modelPath(this.options.models.vad),
          threshold: this.vad.threshold,
          minSilenceDuration: this.vad.minSilenceSeconds,
          minSpeechDuration: this.vad.minSpeechSeconds,
          maxSpeechDuration: this.vad.maxSpeechSeconds,
          windowSize: 512,
        },
        sampleRate: SAMPLE_RATE,
        numThreads: 1,
        provider: 'cpu',
        debug: 0,
      },
      // Buffer seconds. Long stretches of continuous speech (lectures) overflowed a
      // 50 s buffer; sherpa-onnx then grows it internally, and the worker later crashed
      // natively (exit code 5) on two long eval videos. 180 s (~11 MB) avoids the resize.
      VAD_BUFFER_SECONDS,
    )
  }

  /**
   * Voice detection only, without loading Parakeet (D-025: cloud transcription clamps
   * Whisper's words to these regions). Returns no words.
   */
  async detectSpeech(input: EngineInput, options: EngineRunOptions = {}): Promise<EngineResult> {
    const { signal, onProgress } = options
    const info = await readWavInfo(input.wavPath)
    assertMono16k(info, SAMPLE_RATE)
    if (this.options.modelsCwd) process.chdir(this.options.modelsCwd)
    const t0 = performance.now()
    const sr = SAMPLE_RATE
    const startFrame = Math.max(0, Math.round((input.startSec ?? 0) * sr))
    const endFrame = Math.min(
      info.frames,
      input.endSec !== undefined ? Math.round(input.endSec * sr) : info.frames,
    )
    const sliceFrames = Math.max(0, endFrame - startFrame)
    const t0Sec = startFrame / sr
    const vad = this.createVad()
    const speech: [number, number][] = []
    let fed = 0
    let lastReport = 0
    const drain = () => {
      while (!vad.isEmpty()) {
        const seg = vad.front(false)
        vad.pop()
        speech.push([t0Sec + seg.start / sr, t0Sec + (seg.start + seg.samples.length) / sr])
      }
    }
    for await (const block of readWavChunks(input.wavPath, info, sr * 5, startFrame, endFrame)) {
      if (signal?.aborted) throw new TranscriptionCancelled()
      for (let i = 0; i < block.length; i += 512) vad.acceptWaveform(block.subarray(i, i + 512))
      fed += block.length
      drain()
      const now = performance.now()
      if (now - lastReport >= 250) {
        lastReport = now
        onProgress?.({
          fraction: sliceFrames ? Math.min(1, fed / sliceFrames) : 1,
          audioSeconds: t0Sec + fed / sr,
        })
      }
    }
    vad.flush()
    drain()
    const speechRanges = mergeRanges(
      speech.map(([s, e]) => [round3(s), round3(e)] as [number, number]),
    ).filter(([s, e]) => e > s)
    return {
      words: [],
      speech: speechRanges,
      duration: info.duration,
      engine: { name: ENGINE_NAME, model: 'silero-vad' },
      stats: {
        loadSeconds: 0,
        transcribeSeconds: (performance.now() - t0) / 1000,
        audioSeconds: info.duration,
        speechSeconds: speechRanges.reduce((a, [s, e]) => a + (e - s), 0),
        chunks: 0,
        threads: 1,
      },
    }
  }

  async transcribe(input: EngineInput, options: EngineRunOptions = {}): Promise<EngineResult> {
    const { signal, onProgress } = options
    const info = await readWavInfo(input.wavPath)
    assertMono16k(info, SAMPLE_RATE)
    const loadSeconds = await this.load()
    const recognizer = this.recognizer!
    const t0 = performance.now()
    const sr = SAMPLE_RATE
    // The slice to transcribe (the whole file by default). Sample indices below count
    // from its start; `t0Sec` turns them back into source seconds.
    const startFrame = Math.max(0, Math.round((input.startSec ?? 0) * sr))
    const endFrame = Math.min(
      info.frames,
      input.endSec !== undefined ? Math.round(input.endSec * sr) : info.frames,
    )
    const sliceFrames = Math.max(0, endFrame - startFrame)
    const t0Sec = startFrame / sr
    const vad = this.createVad()
    const planner = new ChunkPlanner({
      maxChunk: Math.round(this.chunk.maxSeconds * sr),
      maxGap: Math.round(this.chunk.maxGapSeconds * sr),
      pad: Math.round(this.chunk.padSeconds * sr),
    })
    const window = new SampleWindow()
    // Voice detection reports a segment up to max-speech + min-silence after it starts.
    const keepTail = Math.ceil((this.vad.maxSpeechSeconds + this.vad.minSilenceSeconds + 5) * sr)
    const words: Word[] = []
    const speech: [number, number][] = []
    let chunks = 0
    let fed = 0
    let lastReport = 0

    const check = () => {
      if (signal?.aborted) throw new TranscriptionCancelled()
    }
    const maxChunk = Math.round(this.chunk.maxSeconds * sr)
    const decode = async (range: SampleRange): Promise<void> => {
      if (range.end - range.start > maxChunk) {
        // Never send the model more than maxChunk at once (see splitLongRange).
        const all = window.slice(range.start, range.end)
        for (const piece of splitLongRange(range, all, maxChunk, sr)) await decode(piece)
        return
      }
      check()
      const samples = window.slice(range.start, range.end)
      if (samples.length === 0) return
      const stream = recognizer.createStream()
      stream.acceptWaveform({ samples, sampleRate: sr })
      const r = await recognizer.decodeAsync(stream)
      chunks++
      const ws = groupTokensIntoWords(
        {
          tokens: r.tokens,
          timestamps: r.timestamps,
          durations: r.durations,
          logProbs: r.ys_log_probs,
        },
        { offset: t0Sec + range.start / sr, segmentEnd: samples.length / sr },
      )
      for (const w of ws) words.push(w)
    }
    const report = (force = false) => {
      const now = performance.now()
      if (!force && now - lastReport < 250) return
      lastReport = now
      const done = Math.min(fed, planner.pendingStart() ?? fed)
      onProgress?.({
        fraction: sliceFrames ? Math.min(1, done / sliceFrames) : 1,
        audioSeconds: t0Sec + done / sr,
      })
    }
    const drainVad = async () => {
      while (!vad.isEmpty()) {
        const seg = vad.front(false)
        vad.pop()
        const start = seg.start
        const end = seg.start + seg.samples.length
        speech.push([t0Sec + start / sr, t0Sec + end / sr])
        const ready = planner.push({ start, end })
        if (ready) await decode(ready)
      }
    }

    report(true)
    for await (const block of readWavChunks(input.wavPath, info, sr * 5, startFrame, endFrame)) {
      check()
      window.append(block)
      for (let i = 0; i < block.length; i += 512) vad.acceptWaveform(block.subarray(i, i + 512))
      fed += block.length
      await drainVad()
      window.dropBefore(Math.min(planner.pendingStart() ?? fed, fed - keepTail))
      report()
    }
    vad.flush()
    await drainVad()
    const last = planner.finish(fed)
    if (last) await decode(last)
    report(true)

    const speechRanges = mergeRanges(
      speech.map(([s, e]) => [round3(s), round3(e)] as [number, number]),
    ).filter(([s, e]) => e > s)
    return {
      words,
      speech: speechRanges,
      duration: info.duration,
      engine: { name: ENGINE_NAME, model: MODEL_NAME },
      stats: {
        loadSeconds,
        transcribeSeconds: (performance.now() - t0) / 1000,
        audioSeconds: info.duration,
        speechSeconds: speechRanges.reduce((a, [s, e]) => a + (e - s), 0),
        chunks,
        threads: this.threads,
      },
    }
  }
}

function round3(t: number): number {
  return Math.round(t * 1000) / 1000
}
