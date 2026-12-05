/** ffprobe → MediaInfo (core). The parser is pure so it can be tested on saved JSON. */

import { AppError } from '@shared/errors'
import type { MediaInfo } from '@veroclip/core'
import { runProcess } from './process'

interface ProbeStream {
  index: number
  codec_type?: string
  codec_name?: string
  width?: number
  height?: number
  avg_frame_rate?: string
  r_frame_rate?: string
  channels?: number
  start_time?: string
  duration?: string
  disposition?: { default?: number; attached_pic?: number }
  tags?: Record<string, string>
  side_data_list?: { side_data_type?: string; rotation?: number }[]
}

export interface ProbeJson {
  streams?: ProbeStream[]
  format?: { duration?: string; start_time?: string; format_name?: string; size?: string }
}

export interface ProbeResult {
  info: MediaInfo
  /** ffmpeg stream index of the video and of the chosen audio stream (null: no audio). */
  videoStream: number
  audioStream: number | null
  /** Audio start minus video start, in seconds (non-zero on some recordings). */
  audioOffsetSec: number
  /**
   * When the first video frame comes, on the timeline ffmpeg gives the file (its earliest
   * stream starts at 0). Above 0 when the picture starts after the sound or the container
   * start, which a cut at the very start of the file has to fill, or picture and sound
   * would end up out of step.
   */
  videoStartSec: number
  /** Where the chosen audio stream ends on that timeline; null when it doesn't say. */
  audioEndSec: number | null
}

function rate(r: string | undefined): number {
  if (!r) return 0
  const [n, d] = r.split('/').map(Number)
  if (!n || !d) return 0
  return n / d
}

export function parseProbe(json: ProbeJson): ProbeResult {
  const streams = json.streams ?? []
  const video = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1)
  if (!video?.width || !video.height) throw new AppError('unsupportedFile', 'no video stream')
  const audios = streams.filter((s) => s.codec_type === 'audio')
  const audio = audios.find((s) => s.disposition?.default === 1) ?? audios[0] ?? null

  let rotation = 0
  const matrix = video.side_data_list?.find((d) => typeof d.rotation === 'number')
  if (matrix?.rotation !== undefined) rotation = matrix.rotation
  else if (video.tags?.rotate) rotation = -Number(video.tags.rotate)
  rotation = ((Math.round(rotation) % 360) + 360) % 360
  const swap = rotation === 90 || rotation === 270
  const avg = rate(video.avg_frame_rate)
  const real = rate(video.r_frame_rate)
  const fps = avg || real || 30
  const variableFrameRate = avg > 0 && real > 0 && Math.abs(avg - real) / real > 0.05

  const duration = Number(json.format?.duration ?? video.duration ?? audio?.duration ?? 0)
  const vStart = Number(video.start_time ?? 0) || 0
  const aStart = audio ? Number(audio.start_time ?? 0) || 0 : 0
  const fStart = Number(json.format?.start_time ?? 0) || 0
  const aDuration = audio?.duration !== undefined ? Number(audio.duration) : Number.NaN

  return {
    info: {
      durationSec: Number.isFinite(duration) ? duration : 0,
      width: swap ? video.height : video.width,
      height: swap ? video.width : video.height,
      fps: Math.round(fps * 1000) / 1000,
      rotation,
      videoCodec: video.codec_name ?? 'unknown',
      audioCodec: audio?.codec_name ?? null,
      audioChannels: audio?.channels ?? 0,
      audioStreams: audios.length,
      variableFrameRate,
    },
    videoStream: video.index,
    audioStream: audio ? audio.index : null,
    audioOffsetSec: audio ? Math.round((aStart - vStart) * 1000) / 1000 : 0,
    videoStartSec: Math.max(0, Math.round((vStart - fStart) * 1000) / 1000),
    audioEndSec:
      audio && Number.isFinite(aDuration)
        ? Math.round((aStart - fStart + aDuration) * 1000) / 1000
        : null,
  }
}

export async function probeFile(
  ffprobe: string,
  file: string,
  signal?: AbortSignal,
): Promise<ProbeResult> {
  const r = await runProcess(
    ffprobe,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
    { signal },
  )
  if (r.code !== 0) throw new AppError('unsupportedFile', `ffprobe exited with ${r.code}`)
  let json: ProbeJson
  try {
    json = JSON.parse(r.stdout) as ProbeJson
  } catch {
    throw new AppError('unsupportedFile', 'ffprobe output was not JSON')
  }
  return parseProbe(json)
}
