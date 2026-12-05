/** Resolves ffmpeg/ffprobe and the hardware encoder once per process. */
import fs from 'node:fs'
import path from 'node:path'
import { AppError } from '@shared/errors'
import { app } from 'electron'
import type { MainContext } from '../context'
import {
  detectEncoder,
  type EncoderDetection,
  nextWorkingEncoder,
  testEncoder,
} from '../media/detect'
import { HARDWARE_CANDIDATES, type VideoEncoder } from '../media/encoders'
import { locateFfmpeg, type ToolPaths } from '../media/tools'

export interface MediaTools extends ToolPaths {
  encoder: VideoEncoder
  detection: EncoderDetection
}

let cached: Promise<MediaTools> | null = null

const cacheFile = (ctx: MainContext) => path.join(ctx.paths.dataRoot, 'encoders.json')

/**
 * The error for "no H.264 encoder works" (D-012, PLAN.md §4). Windows N editions come
 * without Media Foundation, so `h264_mf` can't run there until the Media Feature Pack is
 * installed: its `mfplat.dll` is what's missing.
 */
export function noEncoderError(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  exists: (file: string) => boolean = fs.existsSync,
): AppError {
  if (platform === 'win32') {
    const windows = env.SystemRoot ?? env.windir ?? 'C:\\Windows'
    if (!exists(path.win32.join(windows, 'System32', 'mfplat.dll'))) {
      return new AppError('mediaFeaturePackMissing', 'mfplat.dll is missing (a Windows N edition)')
    }
  }
  return new AppError('noEncoder', 'no working H.264 encoder')
}

export function mediaTools(ctx: MainContext): Promise<MediaTools> {
  cached ??= (async () => {
    const tools = locateFfmpeg(ctx.paths.binDir, app.isPackaged)
    if (!tools) throw new AppError('generic', 'ffmpeg not found')
    if (tools.source !== 'bundled')
      ctx.log.warn('using a non-bundled ffmpeg (development only)', { source: tools.source })
    const detection = await detectEncoder(tools.ffmpeg, cacheFile(ctx))
    if (!detection.encoder) throw noEncoderError(process.platform, process.env)
    ctx.log.info('video encoder detected', { encoder: detection.encoder })
    return { ...tools, encoder: detection.encoder, detection }
  })()
  cached.catch(() => {
    cached = null
  })
  return cached
}

/**
 * After a render failed with each of `failed` (the last one just now): the next encoder
 * to try for that clip, the first candidate that hasn't failed and passes a test encode,
 * or null. When the last one fails its test encode too, it's broken (a driver change, a
 * GPU busy elsewhere), so detection runs again and later exports use the new pick. A
 * failure that the test encode doesn't reproduce stays with that clip. Throws the "no
 * encoder" error when detection finds none at all.
 */
export async function fallbackEncoder(
  ctx: MainContext,
  failed: readonly VideoEncoder[],
): Promise<VideoEncoder | null> {
  const tools = await mediaTools(ctx)
  const works = (encoder: VideoEncoder) => testEncoder(tools.ffmpeg, encoder)
  const last = failed.at(-1)
  if (last && !(await works(last))) {
    ctx.log.warn('the video encoder stopped working; detecting again', { encoder: last })
    const detection = await detectEncoder(tools.ffmpeg, cacheFile(ctx), process.platform, {
      force: true,
    })
    ctx.log.info('video encoder detected', { encoder: detection.encoder })
    if (!detection.encoder) {
      cached = null
      throw noEncoderError(process.platform, process.env)
    }
    cached = Promise.resolve({ ...tools, encoder: detection.encoder, detection })
  }
  return nextWorkingEncoder(HARDWARE_CANDIDATES[process.platform] ?? [], failed, works)
}
