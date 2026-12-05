/** Resolves ffmpeg/ffprobe and the hardware encoder once per process. */
import path from 'node:path'
import { AppError } from '@shared/errors'
import { app } from 'electron'
import type { MainContext } from '../context'
import { detectEncoder, type EncoderDetection } from '../media/detect'
import type { VideoEncoder } from '../media/encoders'
import { locateFfmpeg, type ToolPaths } from '../media/tools'

export interface MediaTools extends ToolPaths {
  encoder: VideoEncoder
  detection: EncoderDetection
}

let cached: Promise<MediaTools> | null = null

export function mediaTools(ctx: MainContext): Promise<MediaTools> {
  cached ??= (async () => {
    const tools = locateFfmpeg(ctx.paths.binDir, app.isPackaged)
    if (!tools) throw new AppError('generic', 'ffmpeg not found')
    if (tools.source !== 'bundled')
      ctx.log.warn('using a non-bundled ffmpeg (development only)', { source: tools.source })
    const detection = await detectEncoder(
      tools.ffmpeg,
      path.join(ctx.paths.dataRoot, 'encoders.json'),
    )
    if (!detection.encoder) throw new AppError('generic', 'no working H.264 encoder')
    ctx.log.info('video encoder detected', { encoder: detection.encoder })
    return { ...tools, encoder: detection.encoder, detection }
  })()
  cached.catch(() => {
    cached = null
  })
  return cached
}
