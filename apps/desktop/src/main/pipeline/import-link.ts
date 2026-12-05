/**
 * Import a video from a link (D-015): yt-dlp downloads it into the project's `source/` folder,
 * and from then on it is a normal project (hash, probe, manifest), cached by source hash like
 * a local file.
 *
 * Audio comes first, so the caller can start transcription while the video is still
 * downloading: `startLinkImport` returns `audioReady` (resolves when the audio file is
 * complete) and `done` (resolves when the project exists). The project folder is created at the
 * start, but `project.json` is only written at the end: it needs the hash of the final file, and
 * a project without a manifest is not in the index. Pass `resumeProjectId` to continue a
 * download that was interrupted (cancelled, offline, disk full): yt-dlp continues its `.part`
 * files.
 */
import fs from 'node:fs'
import path from 'node:path'
import { AppError } from '@shared/errors'
import type { ProjectManifest } from '@veroclip/core'
import { app } from 'electron'
import type { MainContext } from '../context'
import { acquireLinkTools } from '../link-tools/usage'
import { sourceHash } from '../media/hash'
import { probeFile } from '../media/probe'
import { CancelledError } from '../media/process'
import {
  DEFAULT_MAX_HEIGHT,
  downloadAudio,
  downloadVideo,
  ensureFreeSpace,
  type LinkMetadata,
  locateYtdlp,
  normalizeLinkUrl,
  probeLink,
  requiredFreeBytes,
  type YtdlpTools,
} from '../media/ytdlp'
import { PROJECT_FILES } from '../storage/project-files'
import { newProjectId } from '../storage/projects'
import { mediaTools } from './media'

export type LinkStage = 'probe' | 'audio' | 'video'

export interface LinkImportOptions {
  url: string
  language: string
  name?: string
  /** Highest video resolution to download (default 1080; the setting allows up to 4K = 2160). */
  maxHeight?: number
  signal?: AbortSignal
  onProgress?(stage: LinkStage, fraction: number): void
  /** Continue a partial download in this project folder. */
  resumeProjectId?: string
}

export interface AudioReady {
  projectId: string
  /** Absolute path of the downloaded audio-only file (any container: opus, m4a…). */
  audioFile: string
  durationSec: number | null
}

export interface LinkImportHandle {
  /** Resolves when the audio file is complete; rejects if the import fails first. */
  audioReady: Promise<AudioReady>
  /** Resolves when the project is created and indexed. */
  done: Promise<{ id: string; folder: string }>
}

let toolsCache: Promise<YtdlpTools> | null = null

/**
 * Resolves yt-dlp + Deno from the link-import add-on (D-028), once per process until the
 * add-on changes (`forgetYtdlpTools`). Throws `linkToolsMissing` when it isn't installed.
 */
export function ytdlpTools(ctx: MainContext): Promise<YtdlpTools> {
  toolsCache ??= (async () => {
    const media = await mediaTools(ctx)
    const tools = locateYtdlp(ctx.paths.toolsRoot, app.isPackaged, media.ffmpeg)
    if (!tools) throw new AppError('linkToolsMissing', 'yt-dlp or deno not found')
    if (tools.source !== 'addon')
      ctx.log.warn('using a yt-dlp from outside the add-on (development only)', {
        source: tools.source,
      })
    return tools
  })()
  toolsCache.catch(() => {
    toolsCache = null
  })
  return toolsCache
}

/** Called when the add-on is installed, updated or removed. */
export function forgetYtdlpTools(): void {
  toolsCache = null
}

/** Whether a link import could start now (the add-on, or a development fallback, is there). */
export async function linkToolsAvailable(ctx: MainContext): Promise<boolean> {
  return ytdlpTools(ctx).then(
    () => true,
    () => false,
  )
}

/** Failures after which the partial download is worth keeping for a retry. */
function keepsPartial(err: unknown): boolean {
  if (err instanceof CancelledError) return true
  return err instanceof AppError && (err.code === 'linkOffline' || err.code === 'diskFull')
}

export function startLinkImport(ctx: MainContext, o: LinkImportOptions): LinkImportHandle {
  let resolveAudio!: (a: AudioReady) => void
  let rejectAudio!: (e: unknown) => void
  const audioReady = new Promise<AudioReady>((res, rej) => {
    resolveAudio = res
    rejectAudio = rej
  })
  // Callers may only await `done`; a failure must not surface as an unhandled rejection here.
  audioReady.catch(() => {})
  let audioSettled = false

  const run = async (): Promise<{ id: string; folder: string }> => {
    // No update or removal of the add-on while yt-dlp runs (link-tools/usage.ts).
    const release = acquireLinkTools()
    try {
      return await download()
    } finally {
      release()
    }
  }

  const download = async (): Promise<{ id: string; folder: string }> => {
    const url = normalizeLinkUrl(o.url)
    const maxHeight = o.maxHeight ?? DEFAULT_MAX_HEIGHT
    const media = await mediaTools(ctx)
    const tools = await ytdlpTools(ctx)
    const cacheDir = path.join(ctx.paths.tmpRoot, 'ytdlp-cache')

    o.onProgress?.('probe', 0)
    ctx.log.info('link import: reading metadata')
    const meta: LinkMetadata = await probeLink(tools, url, {
      signal: o.signal,
      cacheDir,
      maxHeight,
    })
    ctx.scrubber.addRedaction(meta.title)
    o.onProgress?.('probe', 1)

    const id = o.resumeProjectId ?? newProjectId()
    const folder = ctx.projects.folderOf(id)
    const sourceDir = path.join(folder, PROJECT_FILES.sourceDir)
    await fs.promises.mkdir(sourceDir, { recursive: true })

    try {
      await ensureFreeSpace(sourceDir, requiredFreeBytes(meta.estimatedBytes, meta.durationSec))
      ctx.log.info('link import: downloading audio', {
        extractor: meta.extractor,
        durationSec: meta.durationSec,
        estimatedMB: meta.estimatedBytes ? Math.round(meta.estimatedBytes / 1e6) : null,
      })
      const audioFile = await downloadAudio(tools, url, sourceDir, {
        signal: o.signal,
        cacheDir,
        onProgress: (f) => o.onProgress?.('audio', f),
      })
      audioSettled = true
      resolveAudio({ projectId: id, audioFile, durationSec: meta.durationSec })

      ctx.log.info('link import: downloading video', { maxHeight })
      const videoFile = await downloadVideo(tools, url, sourceDir, {
        signal: o.signal,
        cacheDir,
        maxHeight,
        expectedBytes: meta.estimatedBytes,
        onProgress: (f) => o.onProgress?.('video', f),
      })
      ctx.scrubber.addRedaction(path.basename(videoFile))

      const probe = await probeFile(media.ffprobe, videoFile, o.signal)
      if (probe.audioStream === null) throw new AppError('noAudio')
      const { hash, sizeBytes } = await sourceHash(videoFile)

      const manifest: ProjectManifest = {
        schemaVersion: 1,
        id,
        name: o.name ?? meta.title,
        createdAt: new Date().toISOString(),
        language: o.language,
        source: {
          kind: 'link',
          // Relative to the project folder, with forward slashes on every OS.
          path: `${PROJECT_FILES.sourceDir}/${path.basename(videoFile)}`,
          url,
          hash,
          sizeBytes,
        },
        media: probe.info,
      }
      await ctx.projects.create(manifest)
      ctx.log.info('link import: project created', {
        id,
        durationSec: Math.round(probe.info.durationSec),
        height: probe.info.height,
        videoCodec: probe.info.videoCodec,
      })
      return { id, folder }
    } catch (err) {
      if (keepsPartial(err)) ctx.log.info('link import stopped; partial download kept', { id })
      else await ctx.projects.delete(id).catch(() => {})
      throw err
    }
  }

  const done = run()
  done.catch((err) => {
    if (!audioSettled) rejectAudio(err)
  })
  return { audioReady, done }
}

/** Convenience for callers that don't need the early audio. */
export async function importLink(
  ctx: MainContext,
  o: LinkImportOptions,
): Promise<{ id: string; folder: string }> {
  return startLinkImport(ctx, o).done
}
