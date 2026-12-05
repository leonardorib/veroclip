/**
 * Hardware encoder detection (PLAN.md §4, D-012): try each candidate with a tiny test
 * encode and keep the first that works. The result is cached per ffmpeg binary.
 */
import fs from 'node:fs'
import { HARDWARE_CANDIDATES, h264EncoderArgs, type VideoEncoder } from './encoders'
import { runFfmpeg } from './ffmpeg'

export interface EncoderDetection {
  encoder: VideoEncoder | null
  tried: { encoder: VideoEncoder; ok: boolean }[]
  ffmpeg: string
  ffmpegMtimeMs: number
  detectedAt: string
}

export async function testEncoder(
  ffmpeg: string,
  encoder: VideoEncoder,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    await runFfmpeg(
      ffmpeg,
      [
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=320x240:r=30:d=0.5',
        '-vf',
        'format=yuv420p',
        ...h264EncoderArgs(encoder, { bitrateKbps: 500 }),
        '-frames:v',
        '10',
        '-f',
        'null',
        '-',
      ],
      { signal },
    )
    return true
  } catch {
    return false
  }
}

export async function detectEncoder(
  ffmpeg: string,
  cacheFile: string | null,
  platform: NodeJS.Platform = process.platform,
): Promise<EncoderDetection> {
  const mtime = fs.statSync(ffmpeg).mtimeMs
  if (cacheFile && fs.existsSync(cacheFile)) {
    try {
      const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as EncoderDetection
      if (cached.ffmpeg === ffmpeg && cached.ffmpegMtimeMs === mtime && cached.encoder)
        return cached
    } catch {
      // Re-detect.
    }
  }
  const tried: EncoderDetection['tried'] = []
  let encoder: VideoEncoder | null = null
  for (const candidate of HARDWARE_CANDIDATES[platform] ?? []) {
    const ok = await testEncoder(ffmpeg, candidate)
    tried.push({ encoder: candidate, ok })
    if (ok) {
      encoder = candidate
      break
    }
  }
  const result: EncoderDetection = {
    encoder,
    tried,
    ffmpeg,
    ffmpegMtimeMs: mtime,
    detectedAt: new Date().toISOString(),
  }
  if (cacheFile) fs.writeFileSync(cacheFile, JSON.stringify(result, null, 2))
  return result
}
