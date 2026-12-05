/**
 * The clip-finding stage (PLAN.md §4): transcript.json → clips.json. Only this stage
 * talks to the network, and it sends transcript text only. Post-processing runs here,
 * locally, always.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { AppError, type ErrorCode } from '@shared/errors'
import { baseUrlOf, modelOf, type Settings } from '@shared/settings'
import {
  type ClipFinderRunner,
  createDirectRunner,
  defaultModelFor,
  type FindProgress,
  findClips,
  hasLongCalls,
  isClipFinderError,
  type ModelConfig,
} from '@veroclip/clip-finder'
import { TranscriptSchema } from '@veroclip/core'
import type { MainContext } from '../context'
import { aiKeyName, type SecretStore } from '../secrets'
import { readJson, writeJsonAtomic } from '../storage/atomic'
import { projectFile } from '../storage/project-files'
import { createClipFindingProgress } from './find-clips-progress'
import { longWaitFetch } from './local-ai-fetch'
import { runStage, stageKey } from './stages'

const KIND_TO_CODE: Record<string, ErrorCode> = {
  'missing-key': 'apiKeyMissing',
  'invalid-config': 'aiConfigInvalid',
  'key-rejected': 'apiKeyRejected',
  'quota-exceeded': 'quotaExceeded',
  'rate-limited': 'rateLimited',
  timeout: 'aiTimeout',
  network: 'offline',
  'ollama-not-running': 'ollamaNotRunning',
  'model-not-found': 'modelNotFound',
  'context-too-long': 'aiConfigInvalid',
  'server-error': 'aiServerError',
  'invalid-output': 'aiInvalidOutput',
}

/** Turns a clip-finder failure into a user-facing error code (never the raw message). */
export function toAppError(err: unknown): unknown {
  if (!isClipFinderError(err)) return err
  if (err.kind === 'cancelled') return err
  // A local model that runs out of time won't be faster on a retry: say what helps instead.
  if (err.kind === 'timeout' && err.provider === 'ollama') {
    return new AppError('ollamaTooSlow', 'clip finder: timeout (ollama)')
  }
  return new AppError(KIND_TO_CODE[err.kind] ?? 'generic', `clip finder: ${err.kind}`)
}

/**
 * The model config for the selected provider: its own model and base URL only, so a key is
 * never sent to a URL or model typed for another provider. An empty model means the
 * provider's suggested preset (D-018, D-034).
 */
export function modelConfigFromSettings(ai: Settings['ai'], apiKey?: string): ModelConfig {
  const baseUrl =
    ai.provider === 'ollama' ? `${ai.ollamaAddress.replace(/\/+$/, '')}/v1` : baseUrlOf(ai)
  return {
    provider: ai.provider,
    model: modelOf(ai).trim() || (defaultModelFor(ai.provider) ?? ''),
    ...(apiKey ? { apiKey } : {}),
    ...(baseUrl ? { baseUrl } : {}),
  }
}

/** The runner the app uses: the provider and model from settings, the key from the key store. */
export async function runnerFromSettings(
  ctx: MainContext,
  secrets: SecretStore,
): Promise<ClipFinderRunner> {
  const { ai } = await ctx.settings.get()
  const apiKey = (await secrets.get(aiKeyName(ai.provider))) ?? undefined
  const config = modelConfigFromSettings(ai, apiKey)
  try {
    return createDirectRunner(
      config,
      hasLongCalls(config.provider) ? { fetch: longWaitFetch() } : {},
    )
  } catch (err) {
    throw toAppError(err)
  }
}

export interface FindClipsStageOptions {
  signal?: AbortSignal
  onProgress?(fraction: number): void
  force?: boolean
}

export async function runFindClipsStage(
  ctx: MainContext,
  id: string,
  runner: ClipFinderRunner,
  options: FindClipsStageOptions = {},
): Promise<{ ran: boolean; clipCount: number }> {
  const folder = ctx.projects.folderOf(id)
  const transcriptFile = projectFile(folder, 'transcript')
  if (!fs.existsSync(transcriptFile)) throw new AppError('transcriptMissing')
  const transcriptHash = createHash('sha256')
    .update(await fs.promises.readFile(transcriptFile))
    .digest('hex')
  const out = projectFile(folder, 'clips')
  const ran = await runStage(
    folder,
    {
      stage: 'clips',
      key: stageKey({ t: transcriptHash, ...runner.info }),
      outputs: [out],
      run: async () => {
        const transcript = await readJson(transcriptFile, TranscriptSchema)
        if (!transcript) throw new AppError('transcriptMissing')
        // The bar moves during a model call too, not only between calls (minutes each on
        // a modest laptop with a local model).
        const progress = createClipFindingProgress()
        const report = () => options.onProgress?.(progress.fraction())
        const ticker = options.onProgress ? setInterval(report, 1000) : undefined
        try {
          const result = await findClips(transcript, runner, {
            ...(options.signal ? { signal: options.signal } : {}),
            onProgress: (p: FindProgress) => {
              progress.update(p)
              report()
            },
          })
          await writeJsonAtomic(out, result.file)
          ctx.log.info('clips found', {
            clips: result.file.clips.length,
            calls: result.calls,
            chunks: result.chunks,
            skippedChunks: result.skippedChunks,
            inputTokens: result.usage.inputTokens,
            outputTokens: result.usage.outputTokens,
          })
        } catch (err) {
          throw toAppError(err)
        } finally {
          clearInterval(ticker)
        }
      },
    },
    options.force,
  )
  await ctx.projects.index(id)
  const clips = await ctx.projects.clips(id)
  return { ran, clipCount: clips?.clips.length ?? 0 }
}
