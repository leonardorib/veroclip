/**
 * Ingest (PLAN.md §4 stage 1): from the source video, a 16 kHz mono WAV for
 * transcription, a small H.264 preview copy for analysis and the editor (keyframe
 * about every 0.5 s for smooth scrubbing, PLAN.md §5), and a thumbnail. Outputs are
 * written to a temporary name and renamed when ffmpeg succeeds.
 */
import fs from 'node:fs'
import path from 'node:path'
import { type MediaInfo, previewFps } from '@veroclip/core'
import { withFsRetry } from '../storage/atomic'
import { h264EncoderArgs, type VideoEncoder } from './encoders'
import { type FfmpegOptions, runFfmpeg } from './ffmpeg'

export const PREVIEW_HEIGHT = 360
export const PREVIEW_KEYFRAME_SEC = 0.5
/** 640×360 H.264 looks clean at this rate; 700k made a 1.7 h preview 611 MB. */
export const PREVIEW_BITRATE_KBPS = 500

function tmpName(file: string): string {
  const ext = path.extname(file)
  return path.join(path.dirname(file), `.${path.basename(file, ext)}.partial${ext}`)
}

async function finish(tmp: string, file: string): Promise<void> {
  await withFsRetry(() => fs.promises.rename(tmp, file))
}

export function audioArgs(source: string, audioStream: number, out: string): string[] {
  return [
    '-i',
    source,
    '-map',
    `0:${audioStream}`,
    '-vn',
    '-sn',
    '-dn',
    // Pad the start with silence if the audio begins after the video, so word times
    // line up with the video's timeline.
    '-af',
    'aresample=async=1:first_pts=0',
    '-ac',
    '1',
    '-ar',
    '16000',
    '-c:a',
    'pcm_s16le',
    '-f',
    'wav',
    out,
  ]
}

/** A WAV from `audioArgs`: 16 kHz, mono, 16-bit, 44-byte header. */
export function wavSeconds(sizeBytes: number): number {
  return Math.max(0, sizeBytes - 44) / (16000 * 2)
}

/**
 * Whether a file ended before its header says it does: the decoded audio is more than
 * 3 s and 5% shorter than the audio the container declares (a download that stopped, a
 * copy that was cut). Smaller gaps are normal (video longer than audio, rounding).
 */
export function isTruncated(decodedSec: number, declaredSec: number): boolean {
  const gap = declaredSec - decodedSec
  return gap > 3 && gap > declaredSec * 0.05
}

/** The short side becomes PREVIEW_HEIGHT; vertical sources stay vertical. */
export function previewScaleFilter(info: Pick<MediaInfo, 'width' | 'height'>): string {
  return info.width >= info.height ? `scale=-2:${PREVIEW_HEIGHT}` : `scale=${PREVIEW_HEIGHT}:-2`
}

export function previewArgs(
  source: string,
  info: MediaInfo,
  streams: { video: number; audio: number | null },
  encoder: VideoEncoder,
  out: string,
): string[] {
  const fps = previewFps(info.fps)
  const args = ['-i', source, '-map', `0:${streams.video}`]
  if (streams.audio !== null) args.push('-map', `0:${streams.audio}`)
  args.push(
    '-sn',
    '-dn',
    '-vf',
    `${previewScaleFilter(info)}:flags=bicubic,fps=${fps},format=yuv420p`,
    ...h264EncoderArgs(encoder, { bitrateKbps: PREVIEW_BITRATE_KBPS }),
    '-g',
    String(Math.max(1, Math.round(fps * PREVIEW_KEYFRAME_SEC))),
    '-force_key_frames',
    `expr:gte(t,n_forced*${PREVIEW_KEYFRAME_SEC})`,
  )
  if (streams.audio !== null) args.push('-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-ar', '48000')
  args.push('-movflags', '+faststart', '-f', 'mp4', out)
  return args
}

export function thumbnailArgs(source: string, atSec: number, out: string): string[] {
  return [
    '-ss',
    atSec.toFixed(3),
    '-i',
    source,
    '-frames:v',
    '1',
    '-vf',
    'scale=480:-2:flags=bicubic',
    '-c:v',
    'mjpeg',
    '-q:v',
    '4',
    '-f',
    'image2',
    out,
  ]
}

export async function extractAudio(
  ffmpeg: string,
  source: string,
  audioStream: number,
  out: string,
  options: FfmpegOptions = {},
): Promise<void> {
  const tmp = tmpName(out)
  await fs.promises.mkdir(path.dirname(out), { recursive: true })
  await runFfmpeg(ffmpeg, audioArgs(source, audioStream, tmp), options)
  await finish(tmp, out)
}

export async function makePreview(
  ffmpeg: string,
  source: string,
  info: MediaInfo,
  streams: { video: number; audio: number | null },
  encoder: VideoEncoder,
  out: string,
  options: FfmpegOptions = {},
): Promise<void> {
  const tmp = tmpName(out)
  await fs.promises.mkdir(path.dirname(out), { recursive: true })
  await runFfmpeg(ffmpeg, previewArgs(source, info, streams, encoder, tmp), options)
  await finish(tmp, out)
}

export async function makeThumbnail(
  ffmpeg: string,
  source: string,
  info: MediaInfo,
  out: string,
  signal?: AbortSignal,
): Promise<void> {
  const tmp = tmpName(out)
  await fs.promises.mkdir(path.dirname(out), { recursive: true })
  const at = Math.min(Math.max(1, info.durationSec * 0.1), Math.max(0, info.durationSec - 0.5))
  await runFfmpeg(ffmpeg, thumbnailArgs(source, at, tmp), { signal })
  await finish(tmp, out)
}
