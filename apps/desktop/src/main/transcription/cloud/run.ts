/**
 * Cloud transcription of a project's WAV (D-025): Groq for the windows its allowance
 * covers, Parakeet for the rest (hybrid.ts), voice detection to clamp Whisper's words,
 * and one stitched result in the shape of a local engine's.
 *
 * Main process only: it holds the key, runs ffmpeg and forks the utility processes.
 */
import type { Word } from '@veroclip/core'
import type { Logger } from '../../logging/logger'
import { startTranscription } from '../client'
import type { EngineResult } from '../engine'
import { DEFAULT_LOCAL_RTF } from '../estimate'
import {
  type CloudNotice,
  type CloudStopReason,
  type EngineKind,
  type GridWindow,
  type HybridProgress,
  planGrid,
  type StitchedPart,
  stitchGrid,
  transcribeHybrid,
} from '../hybrid'
import { MODEL_NAME as PARAKEET_MODEL } from '../sherpa-engine'
import { readWavInfo } from '../wav-reader'
import { CloudSttClient, GROQ_BASE_URL, GROQ_ENGINE_NAME, GROQ_MODEL } from './client'
import { encodeWindow, UPLOAD_EXT, UPLOAD_MIME } from './encode'
import { billedSeconds, type QuotaSnapshot, QuotaTracker } from './quota'
import {
  clampWordsToSpeech,
  hasRepetitionLoop,
  mergeRegions,
  type Region,
  speechSecondsIn,
  tooFewWords,
  toSourceWords,
} from './words'

/** Voice detection tuned for clamping: pauses from 0.15 s split regions (default 0.3 s). */
const CLAMP_VAD = { minSilenceSeconds: 0.15 }
/** Fine regions merged back to roughly the default detector's, for `transcript.speech`. */
const SPEECH_MERGE_GAP = 0.3

export interface CloudRunRequest {
  wavPath: string
  language: string
  modelsRoot: string
  ffmpeg: string
  tmpDir: string
  /** Only this part of the source, in seconds (null: all of it). */
  range: [number, number] | null
  apiKey: string
  baseUrl?: string
  model?: string
  /** The allowance as last seen (settings), or null. */
  quota: QuotaSnapshot | null
  /** Seconds of local work per second of audio on this machine, or null if unknown. */
  localRtf: number | null
  /** Parakeet's models are installed. */
  localAvailable: boolean
}

export interface CloudRunOptions {
  signal?: AbortSignal
  onProgress?(p: HybridProgress): void
  onNotice?(n: CloudNotice): void
  log?: Logger
  fetch?: typeof fetch
}

export interface CloudRunResult {
  result: Pick<EngineResult, 'words' | 'speech' | 'duration' | 'engine'>
  parts: StitchedPart[]
  cloudSec: number
  localSec: number
  /** Seconds Groq billed (at least 10 per request, loop retries included). */
  billedSec: number
  cloudStopped: CloudStopReason | null
  quota: QuotaSnapshot | null
  /** Measured on the local windows of this run, or null if none ran. */
  localRtf: number | null
}

export function engineLabel(cloudSec: number, localSec: number): { name: string; model: string } {
  if (cloudSec > 0 && localSec > 0)
    return { name: `${GROQ_ENGINE_NAME}+sherpa-onnx`, model: `${GROQ_MODEL}+${PARAKEET_MODEL}` }
  if (localSec > 0) return { name: 'sherpa-onnx', model: PARAKEET_MODEL }
  return { name: GROQ_ENGINE_NAME, model: GROQ_MODEL }
}

export async function transcribeWithCloud(
  req: CloudRunRequest,
  o: CloudRunOptions = {},
): Promise<CloudRunResult> {
  const info = await readWavInfo(req.wavPath)
  const from = Math.max(0, req.range?.[0] ?? 0)
  const to = Math.min(info.duration, req.range?.[1] ?? info.duration)
  const windows = planGrid(from, to)
  const log = o.log
  const client = new CloudSttClient({
    baseUrl: req.baseUrl ?? GROQ_BASE_URL,
    model: req.model ?? GROQ_MODEL,
    apiKey: req.apiKey,
    ...(o.fetch ? { fetch: o.fetch } : {}),
  })
  const quota = new QuotaTracker(req.quota)

  // Voice detection over the whole range, alongside the uploads (it's fast: no Parakeet).
  // Its own controller, so it also stops when the run fails.
  const vadController = new AbortController()
  const stopVad = () => vadController.abort()
  if (o.signal?.aborted) stopVad()
  else o.signal?.addEventListener('abort', stopVad, { once: true })
  const vad: Promise<Region[] | null> = req.localAvailable
    ? startTranscription(
        {
          wavPath: req.wavPath,
          language: req.language,
          modelsRoot: req.modelsRoot,
          mode: 'vad',
          vad: CLAMP_VAD,
          startSec: from,
          endSec: to,
        },
        { signal: vadController.signal, ...(log ? { log } : {}) },
      ).result.then(
        (r) => r.result.speech as Region[],
        (err) => {
          log?.warn('voice detection for cloud transcription failed', { code: err?.code })
          return null
        },
      )
    : Promise.resolve(null)
  vad.catch(() => {})

  let billedSec = 0
  let localWorkSec = 0
  let localAudioSec = 0

  const cloud = async (w: GridWindow, x: { signal: AbortSignal; temperature: number }) => {
    const audio = await encodeWindow(req.ffmpeg, req.wavPath, w, req.tmpDir, x.signal)
    const r = await client.transcribe({
      audio,
      filename: `window-${w.index}${UPLOAD_EXT}`,
      mime: UPLOAD_MIME,
      language: req.language,
      temperature: x.temperature,
      signal: x.signal,
    })
    billedSec += billedSeconds(w.endSec - w.startSec)
    const words = toSourceWords(r.words, w.startSec).filter((x) => x.start < w.endSec)
    return { words, quota: r.quota }
  }

  const accept = async (w: GridWindow, words: Word[]): Promise<boolean> => {
    if (hasRepetitionLoop(words)) {
      log?.warn('cloud window looks like a repetition loop', { window: w.index })
      return false
    }
    const regions = await vad
    if (regions && tooFewWords(words.length, speechSecondsIn(regions, w.startSec, w.endSec))) {
      log?.warn('cloud window has too few words for its speech', {
        window: w.index,
        words: words.length,
      })
      return false
    }
    return true
  }

  const local = req.localAvailable
    ? async (w: GridWindow, x: { signal: AbortSignal; onProgress(f: number): void }) => {
        const t0 = performance.now()
        const job = startTranscription(
          {
            wavPath: req.wavPath,
            language: req.language,
            modelsRoot: req.modelsRoot,
            startSec: w.startSec,
            endSec: w.endSec,
          },
          {
            signal: x.signal,
            ...(log ? { log } : {}),
            onProgress: (p) => x.onProgress(p.fraction),
          },
        )
        const r = await job.result
        localWorkSec += (performance.now() - t0) / 1000
        localAudioSec += w.endSec - w.startSec
        return r.result.words
      }
    : null

  let h: Awaited<ReturnType<typeof transcribeHybrid>>
  try {
    h = await transcribeHybrid({
      windows,
      cloud,
      local,
      quota,
      localRtf: req.localRtf ?? DEFAULT_LOCAL_RTF,
      accept,
      ...(o.signal ? { signal: o.signal } : {}),
      ...(o.onProgress ? { onProgress: o.onProgress } : {}),
      ...(o.onNotice ? { onNotice: o.onNotice } : {}),
      onWindow: (w, engine: EngineKind, error) =>
        log?.info('transcription window', {
          window: w.index,
          engine,
          ...(error ? { error } : {}),
        }),
    })
  } catch (err) {
    stopVad()
    throw err
  } finally {
    o.signal?.removeEventListener('abort', stopVad)
  }

  const fine = await vad
  if (fine) {
    for (const r of h.results.values()) {
      if (r.engine === 'cloud') r.words = clampWordsToSpeech(r.words, fine)
    }
  }
  const { words, parts } = stitchGrid(windows, h.results, fine ?? undefined)
  return {
    result: {
      words,
      speech: fine ? mergeRegions(fine, SPEECH_MERGE_GAP) : [],
      duration: info.duration,
      engine: engineLabel(h.cloudSec, h.localSec),
    },
    parts,
    cloudSec: h.cloudSec,
    localSec: h.localSec,
    billedSec,
    cloudStopped: h.cloudStopped,
    quota: quota.current(),
    localRtf: localAudioSec > 0 ? localWorkSec / localAudioSec : null,
  }
}
