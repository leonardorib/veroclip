/**
 * Messages between the main process and the transcription utility process (D-021).
 * Both sides validate everything they receive with these schemas (D-019).
 */
import { WordSchema } from '@veroclip/core'
import { z } from 'zod'

export const TRANSCRIPTION_ERROR_CODES = [
  /** The audio isn't a 16 kHz mono 16-bit WAV, or can't be read. */
  'bad-audio',
  /** Model files are missing: download them first. */
  'models-missing',
  /** The native module (sherpa-onnx) failed to load. */
  'native-load',
  /** The utility process died (out of memory, crash). */
  'crashed',
  'cancelled',
  'protocol',
  'unknown',
] as const
export const TranscriptionErrorCodeSchema = z.enum(TRANSCRIPTION_ERROR_CODES)
export type TranscriptionErrorCode = z.infer<typeof TranscriptionErrorCodeSchema>

export const TranscribeRequestSchema = z.object({
  type: z.literal('transcribe'),
  id: z.string().min(1),
  wavPath: z.string().min(1),
  language: z.string().min(2),
  modelsRoot: z.string().min(1),
  /** 'vad': voice detection only, no Parakeet (D-025: regions to clamp cloud words to). */
  mode: z.enum(['transcribe', 'vad']).default('transcribe'),
  /** Optional slice of the WAV in seconds (windowed transcription). */
  startSec: z.number().nonnegative().optional(),
  endSec: z.number().positive().optional(),
  threads: z.number().int().min(1).max(64).optional(),
  /** Hand sherpa-onnx model paths relative to the models folder (see sherpa-engine). */
  relativeModelPaths: z.boolean().default(true),
  vad: z
    .object({
      threshold: z.number().min(0).max(1),
      minSilenceSeconds: z.number().positive(),
      minSpeechSeconds: z.number().positive(),
      maxSpeechSeconds: z.number().positive(),
    })
    .partial()
    .optional(),
  chunk: z
    .object({
      maxSeconds: z.number().positive(),
      maxGapSeconds: z.number().nonnegative(),
      padSeconds: z.number().nonnegative(),
    })
    .partial()
    .optional(),
})
export type TranscribeRequest = z.input<typeof TranscribeRequestSchema>

export const WorkerRequestSchema = TranscribeRequestSchema

const Range = z.tuple([z.number(), z.number()])

export const EngineResultSchema = z.object({
  words: z.array(WordSchema),
  speech: z.array(Range),
  duration: z.number().nonnegative(),
  engine: z.object({ name: z.string(), model: z.string() }),
  stats: z.object({
    loadSeconds: z.number(),
    transcribeSeconds: z.number(),
    audioSeconds: z.number(),
    speechSeconds: z.number(),
    chunks: z.number().int(),
    threads: z.number().int(),
  }),
})

export const WorkerMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('loaded'), id: z.string(), loadSeconds: z.number() }),
  z.object({
    type: z.literal('progress'),
    id: z.string(),
    fraction: z.number().min(0).max(1),
    audioSeconds: z.number().nonnegative(),
    rssBytes: z.number().nonnegative(),
  }),
  z.object({
    type: z.literal('result'),
    id: z.string(),
    result: EngineResultSchema,
    /** The worker's peak resident memory, in bytes. */
    peakRssBytes: z.number().nonnegative(),
    /** CPU time (user + system) the worker used, all threads. Less noisy than wall time. */
    cpuSeconds: z.number().nonnegative(),
  }),
  z.object({
    type: z.literal('error'),
    id: z.string(),
    code: TranscriptionErrorCodeSchema,
    message: z.string(),
  }),
])
export type WorkerMessage = z.infer<typeof WorkerMessageSchema>
export type WorkerResult = Extract<WorkerMessage, { type: 'result' }>
