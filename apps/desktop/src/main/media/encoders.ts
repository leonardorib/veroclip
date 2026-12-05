/**
 * The encoder allowlist (D-012, CLAUDE.md). Every ffmpeg command we build passes
 * through `assertAllowedEncoders`, and a unit test fails if a GPL or non-free encoder
 * (libx264, libx265, libfdk_aac…) appears in any arguments we build. Development
 * machines may have a GPL ffmpeg; our arguments must never rely on it.
 */

/** H.264/HEVC through OS and hardware encoders only, plus image and PCM encoders. */
export const ALLOWED_VIDEO_ENCODERS = [
  'h264_videotoolbox',
  'hevc_videotoolbox',
  'h264_nvenc',
  'hevc_nvenc',
  'h264_qsv',
  'hevc_qsv',
  'h264_amf',
  'hevc_amf',
  'h264_mf',
  'hevc_mf',
  'png',
  'mjpeg',
  'copy',
] as const

export const ALLOWED_AUDIO_ENCODERS = ['aac', 'pcm_s16le', 'pcm_f32le', 'copy'] as const

/** Known GPL or non-free encoders. Listed so the error can say why. */
export const FORBIDDEN_ENCODERS = [
  'libx264',
  'libx264rgb',
  'libx265',
  'libxvid',
  'libfdk_aac',
  'libxavs',
  'libxavs2',
  'libdavs2',
  'libvo_amrwbenc',
  'libopencore_amrnb',
] as const

export type VideoEncoder = (typeof ALLOWED_VIDEO_ENCODERS)[number]
export type AudioEncoder = (typeof ALLOWED_AUDIO_ENCODERS)[number]

const CODEC_FLAG = /^-(?:c|codec|vcodec|acodec|scodec)(?::[avsdt](?::\d+)?|:\d+)?$/

export class ForbiddenEncoderError extends Error {
  constructor(readonly encoder: string) {
    super(
      `ffmpeg encoder "${encoder}" is not allowed (D-012: LGPL build, OS/hardware encoders only)`,
    )
    this.name = 'ForbiddenEncoderError'
  }
}

/** Throws unless every codec chosen in `args` is on the allowlist. */
export function assertAllowedEncoders(args: readonly string[]): void {
  const allowed = new Set<string>([...ALLOWED_VIDEO_ENCODERS, ...ALLOWED_AUDIO_ENCODERS])
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (FORBIDDEN_ENCODERS.some((f) => a.includes(f))) throw new ForbiddenEncoderError(a)
    if (CODEC_FLAG.test(a)) {
      const value = args[i + 1]
      if (value === undefined) continue
      // `-c:s mov_text` and similar subtitle codecs aren't used; reject anything unknown.
      if (!allowed.has(value)) throw new ForbiddenEncoderError(value)
    }
  }
}

export const HARDWARE_CANDIDATES: Record<string, VideoEncoder[]> = {
  darwin: ['h264_videotoolbox'],
  win32: ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf'],
  linux: ['h264_nvenc', 'h264_qsv', 'h264_amf'],
}

export interface EncodeQuality {
  /** Target video bitrate in kbit/s. */
  bitrateKbps: number
}

/**
 * Encoder-specific arguments for an H.264 encode at a target bitrate. The software
 * fallback quality of h264_mf still needs tuning on Windows (D-012, M4).
 */
export function h264EncoderArgs(encoder: VideoEncoder, q: EncodeQuality): string[] {
  const b = `${Math.round(q.bitrateKbps)}k`
  const max = `${Math.round(q.bitrateKbps * 1.5)}k`
  const buf = `${Math.round(q.bitrateKbps * 2)}k`
  switch (encoder) {
    case 'h264_videotoolbox':
      return [
        '-c:v',
        encoder,
        '-b:v',
        b,
        '-maxrate',
        max,
        '-bufsize',
        buf,
        '-profile:v',
        'high',
        '-allow_sw',
        '1',
      ]
    case 'h264_nvenc':
      return [
        '-c:v',
        encoder,
        '-preset',
        'p5',
        '-rc',
        'vbr',
        '-b:v',
        b,
        '-maxrate',
        max,
        '-bufsize',
        buf,
        '-profile:v',
        'high',
      ]
    case 'h264_qsv':
      return [
        '-c:v',
        encoder,
        '-preset',
        'medium',
        '-b:v',
        b,
        '-maxrate',
        max,
        '-bufsize',
        buf,
        '-profile:v',
        'high',
      ]
    case 'h264_amf':
      return [
        '-c:v',
        encoder,
        '-quality',
        'quality',
        '-rc',
        'vbr_peak',
        '-b:v',
        b,
        '-maxrate',
        max,
        '-bufsize',
        buf,
      ]
    case 'h264_mf':
      // No -hw_encoding: Media Foundation then picks a hardware MFT when there is one.
      return ['-c:v', encoder, '-rate_control', 'u_vbr', '-b:v', b]
    default:
      throw new ForbiddenEncoderError(encoder)
  }
}
