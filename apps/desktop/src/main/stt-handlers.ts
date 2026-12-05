/**
 * Bridge handlers for cloud transcription (D-025): the Groq key (checked before it's
 * saved, never sent back), the key test, the estimate before importing, and opening
 * Groq's pages. Calls to Groq happen here, in the main process.
 */
import { AppError } from '@shared/errors'
import { EXTERNAL_LINKS, type SttKeyStatus } from '@shared/ipc'
import { shell } from 'electron'
import type { MainContext } from './context'
import type { Handlers } from './ipc/dispatch'
import { probeFile } from './media/probe'
import { mediaTools } from './pipeline/media'
import { modelsInstalled } from './pipeline/transcribe-stage'
import { GROQ_KEY_NAME } from './secrets'
import { CloudSttClient, CloudSttError, GROQ_MODEL } from './transcription/cloud/client'
import { groqBaseUrl } from './transcription/cloud/config'
import { encodeSilence, UPLOAD_MIME } from './transcription/cloud/encode'
import { isFreePlan } from './transcription/cloud/quota'
import { estimateTranscription } from './transcription/estimate'

type SttHandlers = Pick<
  Handlers,
  | 'stt:setKey'
  | 'stt:hasKey'
  | 'stt:clearKey'
  | 'stt:test'
  | 'app:openExternal'
  | 'media:duration'
  | 'transcription:estimate'
>

function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err
  if (err instanceof CloudSttError) {
    switch (err.code) {
      case 'unauthorized':
        return new AppError('sttKeyRejected')
      case 'spend-cap':
        return new AppError('sttSpendCap')
      case 'rate-limited':
        return new AppError('rateLimited', 'groq: 429')
      case 'network':
      case 'timeout':
        return new AppError('offline', `groq: ${err.code}`)
      default:
        return new AppError('generic', `groq: ${err.code}`)
    }
  }
  return new AppError('generic')
}

export function sttHandlers(ctx: MainContext): SttHandlers {
  const client = (apiKey: string) =>
    new CloudSttClient({ baseUrl: groqBaseUrl(), model: GROQ_MODEL, apiKey })

  /** 10 s of silence (billed as 10 s): proves word timings come back, and reads the plan's limit. */
  const probePlan = async (apiKey: string): Promise<SttKeyStatus> => {
    const tools = await mediaTools(ctx)
    const audio = await encodeSilence(tools.ffmpeg, ctx.paths.tmpRoot)
    const r = await client(apiKey).transcribe({
      audio,
      filename: 'test.m4a',
      mime: UPLOAD_MIME,
      language: 'en',
    })
    const limit = r.quota.limitAudioSec
    const freePlan = isFreePlan(limit)
    if (limit != null && r.quota.remainingAudioSec != null) {
      await ctx.settings.recordTranscription({
        groqQuota: {
          limitAudioSec: limit,
          remainingAudioSec: r.quota.remainingAudioSec,
          at: Date.now(),
        },
        groqFreePlan: freePlan,
      })
    }
    ctx.log.info('groq key checked', { limitAudioSec: limit, freePlan })
    return { limitAudioSec: limit, freePlan }
  }

  return {
    'stt:setKey': async ({ key }) => {
      try {
        await client(key).checkKey()
      } catch (err) {
        throw toAppError(err)
      }
      await ctx.secrets.set(GROQ_KEY_NAME, key)
      ctx.log.info('groq key saved')
      try {
        return await probePlan(key)
      } catch (err) {
        // The key works; the plan stays unknown until the first transcription.
        ctx.log.warn('reading the groq plan failed', { code: toAppError(err).code })
        return { limitAudioSec: null, freePlan: null }
      }
    },
    'stt:hasKey': () => ctx.secrets.has(GROQ_KEY_NAME),
    'stt:clearKey': async () => {
      await ctx.secrets.delete(GROQ_KEY_NAME)
      ctx.log.info('groq key removed')
    },
    'stt:test': async () => {
      const key = await ctx.secrets.get(GROQ_KEY_NAME)
      if (!key) throw new AppError('apiKeyMissing')
      try {
        return await probePlan(key)
      } catch (err) {
        throw toAppError(err)
      }
    },
    'app:openExternal': async ({ link }) => {
      await shell.openExternal(EXTERNAL_LINKS[link])
    },
    'media:duration': async ({ path }) => {
      try {
        const tools = await mediaTools(ctx)
        const probe = await probeFile(tools.ffprobe, path)
        return probe.info.durationSec || null
      } catch {
        return null
      }
    },
    'transcription:estimate': async ({ durationSec }) => {
      const settings = await ctx.settings.get()
      const cloud =
        settings.transcription.engine === 'groq' && (await ctx.secrets.has(GROQ_KEY_NAME))
      return estimateTranscription({
        audioSec: durationSec,
        cloud,
        quota: settings.transcription.groqQuota,
        localRtf: settings.transcription.localRtf,
        localAvailable: await modelsInstalled(ctx),
        now: Date.now(),
      })
    },
  }
}
