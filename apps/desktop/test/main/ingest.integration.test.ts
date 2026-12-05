/**
 * Runs the real ffmpeg (the LGPL build in resources/bin, or one on PATH in development)
 * on a synthetic clip. Skipped when no ffmpeg is available.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { HARDWARE_CANDIDATES } from '../../src/main/media/encoders'
import { runFfmpeg } from '../../src/main/media/ffmpeg'
import { sourceHash } from '../../src/main/media/hash'
import { extractAudio, makePreview, makeThumbnail } from '../../src/main/media/ingest'
import { probeFile } from '../../src/main/media/probe'
import { locateFfmpeg } from '../../src/main/media/tools'

const binDir = path.resolve(
  import.meta.dirname,
  '../../resources/bin',
  `${process.platform}-${process.arch}`,
)
const tools = locateFfmpeg(binDir, false)
const encoder = HARDWARE_CANDIDATES[process.platform]?.[0]
let dir: string
let source: string

describe.skipIf(!tools || process.platform !== 'darwin')('ingest with real ffmpeg', () => {
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip ingést '))
    source = path.join(dir, 'Área de Trabalho', 'vídeo de teste.mov')
    fs.mkdirSync(path.dirname(source), { recursive: true })
    // 3 s of test pattern with a tone, encoded with the OS encoder (no libx264).
    await runFfmpeg(tools!.ffmpeg, [
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=30:duration=3',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=3',
      '-c:v',
      'h264_videotoolbox',
      '-b:v',
      '2000k',
      '-c:a',
      'aac',
      '-shortest',
      source,
    ])
  }, 60_000)
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('probes, hashes, and makes the WAV, preview and thumbnail', async () => {
    const probe = await probeFile(tools!.ffprobe, source)
    expect(probe.info.width).toBe(1280)
    expect(probe.info.durationSec).toBeCloseTo(3, 0)
    expect(probe.audioStream).not.toBeNull()

    const h1 = await sourceHash(source)
    expect(h1.hash).toMatch(/^vch1-[0-9a-f]{32}$/)
    expect((await sourceHash(source)).hash).toBe(h1.hash)

    const wav = path.join(dir, 'media', 'audio.wav')
    await extractAudio(tools!.ffmpeg, source, probe.audioStream!, wav)
    const wavProbe = await probeFile(tools!.ffprobe, wav).catch(() => null)
    expect(wavProbe).toBeNull() // no video stream in a WAV
    expect(fs.statSync(wav).size).toBeGreaterThan(16000 * 2 * 2.5)

    const preview = path.join(dir, 'media', 'preview.mp4')
    const fractions: number[] = []
    await makePreview(
      tools!.ffmpeg,
      source,
      probe.info,
      { video: probe.videoStream, audio: probe.audioStream },
      encoder!,
      preview,
      {
        durationSec: probe.info.durationSec,
        onProgress: (f) => fractions.push(f),
      },
    )
    const p = await probeFile(tools!.ffprobe, preview)
    expect(p.info.height).toBe(360)
    expect(p.info.width).toBe(640)
    expect(p.info.videoCodec).toBe('h264')
    expect(fractions.at(-1)).toBe(1)

    const thumb = path.join(dir, 'media', 'thumb.jpg')
    await makeThumbnail(tools!.ffmpeg, source, probe.info, thumb)
    expect(fs.statSync(thumb).size).toBeGreaterThan(1000)
    expect(fs.readdirSync(path.join(dir, 'media')).filter((f) => f.includes('partial'))).toEqual([])
  }, 60_000)

  it('cancels a running encode', async () => {
    const controller = new AbortController()
    const p = runFfmpeg(
      tools!.ffmpeg,
      [
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=1920x1080:rate=30',
        '-t',
        '600',
        '-c:v',
        'h264_videotoolbox',
        path.join(dir, 'long.mp4'),
      ],
      {
        signal: controller.signal,
      },
    )
    setTimeout(() => controller.abort(), 300)
    await expect(p).rejects.toThrow(/cancelled/)
  }, 30_000)
})
