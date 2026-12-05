/**
 * The transcription stage (PLAN.md §4 stages 2–3): audio.wav → transcript.json.
 *
 * - Local (D-021): Parakeet in a utility process.
 * - Groq (D-025): the user's key; Groq takes what its allowance covers and Parakeet the
 *   rest, so the video always finishes (transcription/cloud/run.ts).
 *
 * Cached by the source hash, language, engine and range.
 */
import fs from 'node:fs'
import { AppError } from '@shared/errors'
import type { Settings, TranscriptionEngineId } from '@shared/settings'
import type { MainContext } from '../context'
import { isInstalled } from '../downloads/manifest'
import { CancelledError } from '../media/process'
import { GROQ_KEY_NAME } from '../secrets'
import { projectFile } from '../storage/project-files'
import { TranscriptionError } from '../transcription/client'
import { CloudSttError } from '../transcription/cloud/client'
import { groqBaseUrl } from '../transcription/cloud/config'
import { isFreePlan } from '../transcription/cloud/quota'
import { transcribeWithCloud } from '../transcription/cloud/run'
import { type CloudNotice, HybridFailure, type HybridProgress } from '../transcription/hybrid'
import { PARAKEET_V3_INT8, SILERO_VAD } from '../transcription/models'
import { transcribeFile } from '../transcription/run'
import { MODEL_NAME } from '../transcription/sherpa-engine'
import { buildTranscript, writeTranscript } from '../transcription/transcript'
import { mediaTools } from './media'
import { runStage, stageKey } from './stages'

const TRANSCRIBE_VERSION = 1

export async function modelsInstalled(ctx: MainContext): Promise<boolean> {
  return (
    (await isInstalled(ctx.paths.modelsRoot, PARAKEET_V3_INT8)) &&
    (await isInstalled(ctx.paths.modelsRoot, SILERO_VAD))
  )
}

export interface TranscribeStageOptions {
  /** Force an engine (dev CLI); otherwise Settings → Transcription. */
  engine?: TranscriptionEngineId
  /** A Groq key (dev CLI: `.env.local`); otherwise the key store's. */
  groqKey?: string
  onNotice?(n: CloudNotice): void
  onDetail?(p: HybridProgress): void
}

export interface TranscribeStageResult {
  file: string
  /** What ran: 'local', or 'groq' (possibly with Parakeet for part of it). */
  engine: TranscriptionEngineId
}

/** Blends a new local speed measurement into the saved one. */
function blendRtf(saved: number | null, measured: number | null): number | null {
  if (measured == null || !Number.isFinite(measured) || measured <= 0) return saved
  return saved == null ? measured : saved * 0.5 + measured * 0.5
}

function addUsage(
  saved: Settings['transcription']['groqUsage'],
  seconds: number,
  now = new Date(),
): Settings['transcription']['groqUsage'] {
  const month = now.toISOString().slice(0, 7)
  const base = saved && saved.month === month ? saved.seconds : 0
  return { month, seconds: base + seconds }
}

function hybridError(err: HybridFailure): AppError {
  switch (err.reason) {
    case 'unauthorized':
      return new AppError('sttKeyRejected')
    case 'spend-cap':
      return new AppError('sttSpendCap')
    case 'daily-limit':
      return new AppError('sttDailyLimit')
    case 'offline':
      return new AppError('offline')
    default:
      return new AppError('transcriptionFailed', `transcription: ${err.reason}`)
  }
}

export async function runTranscribeStage(
  ctx: MainContext,
  id: string,
  signal?: AbortSignal,
  onProgress?: (fraction: number) => void,
  options: TranscribeStageOptions = {},
): Promise<TranscribeStageResult> {
  const folder = ctx.projects.folderOf(id)
  const manifest = await ctx.projects.manifest(id)
  const wav = projectFile(folder, 'audio')
  const out = projectFile(folder, 'transcript')
  if (!fs.existsSync(wav)) throw new AppError('generic', 'audio.wav missing')
  const settings = await ctx.settings.get()
  const wanted = options.engine ?? settings.transcription.engine
  const groqKey =
    wanted === 'groq' ? (options.groqKey ?? (await ctx.secrets.get(GROQ_KEY_NAME))) : null
  if (wanted === 'groq' && !groqKey)
    ctx.log.warn('cloud transcription is on but no Groq key is saved; transcribing locally')
  const engine: TranscriptionEngineId = groqKey ? 'groq' : 'local'
  const range = manifest.range ?? null
  const log = ctx.log.child('transcribe')

  await runStage(folder, {
    stage: 'transcribe',
    key: stageKey({
      hash: manifest.source.hash,
      lang: manifest.language,
      model: MODEL_NAME,
      v: TRANSCRIBE_VERSION,
      ...(engine === 'groq' ? { engine } : {}),
      ...(range ? { range: range.join('-') } : {}),
    }),
    outputs: [out],
    run: async () => {
      const local = await modelsInstalled(ctx)
      const t0 = performance.now()
      try {
        if (engine === 'groq' && groqKey) {
          const tools = await mediaTools(ctx)
          const r = await transcribeWithCloud(
            {
              wavPath: wav,
              language: manifest.language,
              modelsRoot: ctx.paths.modelsRoot,
              ffmpeg: tools.ffmpeg,
              tmpDir: ctx.paths.tmpRoot,
              range,
              apiKey: groqKey,
              baseUrl: groqBaseUrl(),
              quota: settings.transcription.groqQuota,
              localRtf: settings.transcription.localRtf,
              localAvailable: local,
            },
            {
              ...(signal ? { signal } : {}),
              onProgress: (p) => {
                onProgress?.(p.fraction)
                options.onDetail?.(p)
              },
              onNotice: (n) => {
                log.info('cloud transcription', { ...n })
                options.onNotice?.(n)
              },
              log,
            },
          )
          const transcript = buildTranscript(r.result, {
            language: manifest.language,
            sourceHash: manifest.source.hash,
          })
          await writeTranscript(out, {
            ...transcript,
            ...(range ? { range } : {}),
            parts: r.parts,
          })
          const fresh = await ctx.settings.get()
          await ctx.settings.recordTranscription({
            ...(r.quota
              ? { groqQuota: r.quota, groqFreePlan: isFreePlan(r.quota.limitAudioSec) }
              : {}),
            localRtf: blendRtf(fresh.transcription.localRtf, r.localRtf),
            groqUsage: addUsage(fresh.transcription.groqUsage, r.billedSec),
          })
          log.info('transcribed', {
            engine: transcript.engine.name,
            words: transcript.words.length,
            durationSec: Math.round(transcript.duration),
            cloudSec: Math.round(r.cloudSec),
            localSec: Math.round(r.localSec),
            billedSec: Math.round(r.billedSec),
            cloudStopped: r.cloudStopped,
            seconds: Math.round((performance.now() - t0) / 1000),
          })
          return
        }

        if (!local) throw new AppError('modelsMissing')
        const result = await transcribeFile(
          {
            wavPath: wav,
            language: manifest.language,
            modelsRoot: ctx.paths.modelsRoot,
            ...(range ? { startSec: range[0], endSec: range[1] } : {}),
          },
          { ...(signal ? { signal } : {}), ...(onProgress ? { onProgress } : {}), log },
        )
        const transcript = buildTranscript(result, {
          language: manifest.language,
          sourceHash: manifest.source.hash,
        })
        await writeTranscript(out, { ...transcript, ...(range ? { range } : {}) })
        const audioSec = range ? range[1] - range[0] : transcript.duration
        const seconds = (performance.now() - t0) / 1000
        if (audioSec > 60) {
          const fresh = await ctx.settings.get()
          await ctx.settings.recordTranscription({
            localRtf: blendRtf(fresh.transcription.localRtf, seconds / audioSec),
          })
        }
        log.info('transcribed', {
          engine: 'local',
          words: transcript.words.length,
          durationSec: Math.round(transcript.duration),
          seconds: Math.round(seconds),
        })
      } catch (err) {
        if (err instanceof CloudSttError && err.code === 'cancelled') throw new CancelledError()
        if (err instanceof HybridFailure) throw hybridError(err)
        if (err instanceof TranscriptionError) {
          if (err.code === 'cancelled') throw new CancelledError()
          if (err.code === 'models-missing') throw new AppError('modelsMissing')
          throw new AppError('transcriptionFailed', `transcription: ${err.code}`)
        }
        throw err
      }
    },
  })
  return { file: out, engine }
}
