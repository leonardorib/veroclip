/** The ingest stages of a project: `audio` (WAV for transcription) and `preview` (preview copy + thumbnail). */
import fs from 'node:fs'
import { AppError } from '@shared/errors'
import type { MainContext } from '../context'
import {
  extractAudio,
  isTruncated,
  makePreview,
  makeThumbnail,
  PREVIEW_HEIGHT,
  PREVIEW_KEYFRAME_SEC,
  wavSeconds,
} from '../media/ingest'
import { probeFile } from '../media/probe'
import { projectFile } from '../storage/project-files'
import { mediaTools } from './media'
import { isStageFresh, runStage, stageKey } from './stages'

export type StageProgress = (stage: string, fraction: number) => void

const AUDIO_VERSION = 1
const PREVIEW_VERSION = 1

async function sourceOf(ctx: MainContext, id: string) {
  const manifest = await ctx.projects.manifest(id)
  const source =
    manifest.source.kind === 'file'
      ? manifest.source.path
      : `${ctx.projects.folderOf(id)}/${manifest.source.path}`
  if (!fs.existsSync(source)) throw new AppError('fileNotFound', 'source video missing')
  ctx.scrubber.addRedaction(source.split(/[\\/]/).pop() ?? '')
  return { manifest, source }
}

export async function runAudioStage(
  ctx: MainContext,
  id: string,
  signal?: AbortSignal,
  onProgress?: StageProgress,
): Promise<string> {
  const { manifest, source } = await sourceOf(ctx, id)
  const folder = ctx.projects.folderOf(id)
  const out = projectFile(folder, 'audio')
  const tools = await mediaTools(ctx)
  await runStage(folder, {
    stage: 'audio',
    key: stageKey({ hash: manifest.source.hash, v: AUDIO_VERSION }),
    outputs: [out],
    run: async () => {
      const probe = await probeFile(tools.ffprobe, source, signal)
      if (probe.audioStream === null) throw new AppError('noAudio')
      await extractAudio(tools.ffmpeg, source, probe.audioStream, out, {
        signal,
        durationSec: probe.info.durationSec,
        onProgress: (f) => onProgress?.('audio', f),
      })
      // A file cut short (an interrupted copy or download) still opens, with the full
      // length in its header. Say so now rather than make clips from half a video.
      const decoded = wavSeconds((await fs.promises.stat(out)).size)
      if (isTruncated(decoded, probe.audioEndSec ?? probe.info.durationSec)) {
        await fs.promises.rm(out, { force: true })
        throw new AppError('unsupportedFile', 'the file ends before its declared length')
      }
    },
  })
  return out
}

/** The preview stage's stamp key: everything the copy depends on. */
export function previewStageKey(sourceHash: string): string {
  return stageKey({
    hash: sourceHash,
    v: PREVIEW_VERSION,
    h: PREVIEW_HEIGHT,
    k: PREVIEW_KEYFRAME_SEC,
  })
}

export async function runPreviewStage(
  ctx: MainContext,
  id: string,
  signal?: AbortSignal,
  onProgress?: StageProgress,
): Promise<string> {
  const manifest = await ctx.projects.manifest(id)
  const folder = ctx.projects.folderOf(id)
  const out = projectFile(folder, 'preview')
  const thumb = projectFile(folder, 'thumbnail')
  const key = previewStageKey(manifest.source.hash)
  // A finished copy doesn't need the source: face analysis and the editor work from it
  // even after the user moved or deleted the video (D-026: re-planning from the editor).
  if (await isStageFresh(folder, 'preview', key, [out, thumb])) {
    ctx.scrubber.addRedaction(manifest.source.path.split(/[\\/]/).pop() ?? '')
    return out
  }
  const { source } = await sourceOf(ctx, id)
  const tools = await mediaTools(ctx)
  const ran = await runStage(folder, {
    stage: 'preview',
    key,
    outputs: [out, thumb],
    run: async () => {
      const probe = await probeFile(tools.ffprobe, source, signal)
      const log = ctx.log.child('preview')
      const started = Date.now()
      log.info('preview copy started', {
        id,
        durationSec: Math.round(probe.info.durationSec),
        encoder: tools.encoder,
      })
      await makePreview(
        tools.ffmpeg,
        source,
        probe.info,
        { video: probe.videoStream, audio: probe.audioStream },
        tools.encoder,
        out,
        {
          signal,
          durationSec: probe.info.durationSec,
          onProgress: (f) => onProgress?.('preview', f),
        },
      )
      await makeThumbnail(tools.ffmpeg, source, probe.info, thumb, signal)
      log.info('preview copy done', {
        id,
        seconds: Math.round((Date.now() - started) / 100) / 10,
        sizeMB: Math.round((await fs.promises.stat(out)).size / 1048576),
      })
    },
  })
  if (ran) await ctx.projects.index(id)
  return out
}
