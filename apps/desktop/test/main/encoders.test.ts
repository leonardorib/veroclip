import { describe, expect, it } from 'vitest'
import {
  ALLOWED_VIDEO_ENCODERS,
  assertAllowedEncoders,
  FORBIDDEN_ENCODERS,
  HARDWARE_CANDIDATES,
  h264EncoderArgs,
} from '../../src/main/media/encoders'
import { ffmpegArgs } from '../../src/main/media/ffmpeg'
import { audioArgs, previewArgs, thumbnailArgs } from '../../src/main/media/ingest'
import { contactSheetArgs } from '../../src/main/render/contact-sheet'
import { buildRenderPlan } from '../../src/main/render/plan'
import { silenceArgs, windowAudioArgs } from '../../src/main/transcription/cloud/encode'

const info = {
  durationSec: 60,
  width: 1920,
  height: 1080,
  fps: 59.94,
  rotation: 0,
  videoCodec: 'h264',
  audioCodec: 'aac',
  audioChannels: 2,
  audioStreams: 1,
  variableFrameRate: false,
}

/** Every argument list our code builds. Add new builders here (D-012). */
function everyBuiltArgList(): string[][] {
  const lists: string[][] = [
    audioArgs('in.mp4', 1, 'a.wav'),
    thumbnailArgs('in.mp4', 3, 't.jpg'),
    contactSheetArgs('in.mp4', 30, 's.png'),
    windowAudioArgs('audio.wav', 600, 1230, 'w.m4a'),
    silenceArgs(10, 's.m4a'),
  ]
  const hw = new Set(Object.values(HARDWARE_CANDIDATES).flat())
  for (const enc of hw) {
    lists.push(h264EncoderArgs(enc, { bitrateKbps: 5000 }))
    lists.push(previewArgs('in.mp4', info, { video: 0, audio: 1 }, enc, 'p.mp4'))
    lists.push(previewArgs('in.mp4', info, { video: 0, audio: null }, enc, 'p.mp4'))
    for (const audio of [1, null]) {
      lists.push(
        buildRenderPlan({
          source: 'in.mp4',
          info,
          streams: { video: 0, audio },
          ranges: [
            [10, 20],
            [25, 30],
          ],
          layout: {
            aspect: '9:16',
            segments: [
              {
                start: 10,
                end: 15,
                layout: 'single',
                crops: [{ cx: 0.4, cy: 0.5 }],
                source: 'auto',
              },
              { start: 15, end: 30, layout: 'fit', crops: [], source: 'auto' },
            ],
          },
          quality: 'high',
          encoder: enc,
          captions: { ass: '', fontsDir: 'fonts-src', fontFiles: ['a.ttf'] },
          output: 'o.mp4',
        }).args,
      )
    }
  }
  return lists
}

describe('encoder allowlist (D-012)', () => {
  it('never puts a GPL or non-free encoder in arguments we build', () => {
    for (const args of everyBuiltArgList()) {
      const joined = args.join(' ')
      for (const bad of FORBIDDEN_ENCODERS) expect(joined).not.toContain(bad)
      expect(() => ffmpegArgs(args)).not.toThrow()
    }
  })
  it('rejects forbidden and unknown encoders in any codec flag form', () => {
    for (const flag of ['-c:v', '-vcodec', '-c', '-codec:v', '-c:v:0']) {
      expect(() => assertAllowedEncoders(['-i', 'x', flag, 'libx264', 'o.mp4'])).toThrow(
        /not allowed/,
      )
    }
    expect(() => assertAllowedEncoders(['-c:a', 'libfdk_aac'])).toThrow()
    expect(() => assertAllowedEncoders(['-c:v', 'libopenh264'])).toThrow()
    // D-025: ffmpeg's built-in Opus encoder makes files Groq can't transcribe.
    expect(() => assertAllowedEncoders(['-c:a', 'opus'])).toThrow()
    expect(() => assertAllowedEncoders(['-c:a', 'libopus'])).toThrow()
    expect(() => assertAllowedEncoders(['-x264-params', 'crf=20'])).not.toThrow()
    expect(() => assertAllowedEncoders(['-c:v', 'h264_videotoolbox', '-c:a', 'aac'])).not.toThrow()
  })
  it('only lists OS/hardware encoders as candidates', () => {
    for (const enc of Object.values(HARDWARE_CANDIDATES).flat()) {
      expect(ALLOWED_VIDEO_ENCODERS).toContain(enc)
    }
  })
})
