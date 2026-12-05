/**
 * The transcription engine interface (D-021): audio in, words with timings out.
 * Parakeet through sherpa-onnx implements it today; whisper.cpp or a cloud
 * speech-to-text key could implement it later without touching the pipeline.
 *
 * Engines are plain Node modules (no Electron imports). They run inside the
 * transcription utility process, never in the main process.
 */
import type { Word } from '@veroclip/core'

export interface EngineInput {
  /** A 16 kHz mono 16-bit PCM WAV file (ingest makes it). */
  wavPath: string
  /** ISO 639-1 code picked by the user at import ('pt', 'en'…). */
  language: string
  /**
   * Optional slice of the file, in seconds (windowed transcription: long files run in
   * fresh processes so onnxruntime's arena never outgrows Electron's allocator). Word
   * and speech times stay absolute (source seconds).
   */
  startSec?: number
  endSec?: number
}

export interface EngineProgress {
  /** 0–1 over the whole file. */
  fraction: number
  /** Seconds of audio processed so far. */
  audioSeconds: number
}

export interface EngineStats {
  /** Seconds to load the models. */
  loadSeconds: number
  /** Seconds spent transcribing (after loading). */
  transcribeSeconds: number
  audioSeconds: number
  speechSeconds: number
  chunks: number
  threads: number
}

export interface EngineResult {
  /** Source seconds (D-023). */
  words: Word[]
  /** Speech regions from voice detection, source seconds, sorted, non-overlapping. */
  speech: [number, number][]
  duration: number
  engine: { name: string; model: string }
  stats: EngineStats
}

export interface EngineRunOptions {
  onProgress?: (p: EngineProgress) => void
  signal?: AbortSignal
}

export interface TranscriptionEngine {
  transcribe(input: EngineInput, options?: EngineRunOptions): Promise<EngineResult>
}
