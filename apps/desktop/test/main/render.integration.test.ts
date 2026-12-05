/**
 * Renders synthetic clips with the real ffmpeg (the LGPL build in resources/bin, or one
 * on PATH in development). Skipped when no ffmpeg is available or off macOS (the
 * synthetic source is encoded with VideoToolbox).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { generateAss, getTemplate } from '@veroclip/captions'
import type { Word } from '@veroclip/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { HARDWARE_CANDIDATES } from '../../src/main/media/encoders'
import { runFfmpeg } from '../../src/main/media/ffmpeg'
import { probeFile } from '../../src/main/media/probe'
import { locateFfmpeg } from '../../src/main/media/tools'
import { captionFontFiles } from '../../src/main/render/fonts'
import { probeColor, RenderFailedError, renderClip } from '../../src/main/render/run'

const binDir = path.resolve(
  import.meta.dirname,
  '../../resources/bin',
  `${process.platform}-${process.arch}`,
)
const fontsDir = path.resolve(import.meta.dirname, '../../../../packages/captions/fonts/ttf')
const tools = locateFfmpeg(binDir, false)
const encoder = HARDWARE_CANDIDATES[process.platform]?.[0]
let dir: string
let source: string

function words(from: number, to: number): Word[] {
  const text = 'Olá João, ação já! Você acha que não?'.split(' ')
  const out: Word[] = []
  for (let t = from, i = 0; t < to - 0.3; t += 0.4, i++)
    out.push({ text: text[i % text.length]!, start: t, end: t + 0.35 })
  return out
}

async function synth(file: string, extra: string[], seconds = 6): Promise<void> {
  await runFfmpeg(tools!.ffmpeg, [
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=1280x720:rate=30:duration=${seconds}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:sample_rate=48000:duration=${seconds}`,
    ...extra,
    '-c:a',
    'aac',
    '-shortest',
    file,
  ])
}

describe.skipIf(!tools || process.platform !== 'darwin')('render with real ffmpeg', () => {
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip rendér '))
    source = path.join(dir, 'Área de Trabalho', 'vídeo de teste.mov')
    fs.mkdirSync(path.dirname(source), { recursive: true })
    await synth(source, ['-c:v', 'h264_videotoolbox', '-b:v', '3000k'])
  }, 60_000)
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('renders two kept ranges with three layouts and burned-in captions', async () => {
    const probe = await probeFile(tools!.ffprobe, source)
    const ranges: [number, number][] = [
      [0.5, 2],
      [3, 4.5],
    ]
    const ass = generateAss({
      template: getTemplate('karaoke'),
      words: words(0, 5),
      ranges,
      output: { width: 720, height: 1280 },
    })
    const outFile = path.join(dir, 'Vídeos', 'clipe final.mp4')
    const jobDir = path.join(dir, 'jobs', 'render-1')
    const fractions: number[] = []
    const r = await renderClip({
      ffmpeg: tools!.ffmpeg,
      source,
      info: probe.info,
      streams: { video: probe.videoStream, audio: probe.audioStream },
      ranges,
      layout: {
        aspect: '9:16',
        segments: [
          { start: 0, end: 1.2, layout: 'single', crops: [{ cx: 0.3, cy: 0.5 }], source: 'auto' },
          {
            start: 1.2,
            end: 3.5,
            layout: 'split',
            crops: [
              { cx: 0.2, cy: 0.5 },
              { cx: 0.8, cy: 0.5 },
            ],
            source: 'auto',
          },
          { start: 3.5, end: 6, layout: 'fit', crops: [], source: 'auto' },
        ],
      },
      quality: 'standard',
      encoder: encoder!,
      captions: { ass, fontsDir, fontFiles: captionFontFiles() },
      outFile,
      jobDir,
      onProgress: (f) => fractions.push(f),
    })
    expect(r.plan.pieces.map((p) => p.layout)).toEqual(['single', 'split', 'split', 'fit'])

    const out = await probeFile(tools!.ffprobe, outFile)
    expect(out.info.videoCodec).toBe('h264')
    expect(out.info.audioCodec).toBe('aac')
    expect(out.info.width).toBe(720)
    expect(out.info.height).toBe(1280)
    expect(Math.abs(out.info.durationSec - 3)).toBeLessThan(1 / 30 + 0.03)
    expect(out.audioOffsetSec).toBe(0)
    expect(await probeColor(tools!.ffprobe, outFile, out.videoStream)).toMatchObject({
      pixFmt: 'yuv420p',
    })
    expect(fractions.at(-1)).toBe(1)
    expect(fs.existsSync(jobDir)).toBe(false)
    expect(fs.readdirSync(path.dirname(outFile))).toEqual(['clipe final.mp4'])
  }, 60_000)

  it('converts a 10-bit BT.2020 source to 8-bit BT.709', async () => {
    const hdr = path.join(dir, 'hdr.mov')
    try {
      await synth(
        hdr,
        [
          '-pix_fmt',
          'p010le',
          '-c:v',
          'hevc_videotoolbox',
          '-profile:v',
          'main10',
          '-b:v',
          '3000k',
          '-color_primaries',
          'bt2020',
          '-color_trc',
          'smpte2084',
          '-colorspace',
          'bt2020nc',
        ],
        2,
      )
    } catch {
      return // No 10-bit HEVC encoder on this machine.
    }
    const probe = await probeFile(tools!.ffprobe, hdr)
    const color = await probeColor(tools!.ffprobe, hdr, probe.videoStream)
    expect(color.space).toBe('bt2020nc')
    const outFile = path.join(dir, 'hdr-out.mp4')
    await renderClip({
      ffmpeg: tools!.ffmpeg,
      source: hdr,
      info: probe.info,
      streams: { video: probe.videoStream, audio: probe.audioStream },
      ranges: [[0, 1.5]],
      layout: { aspect: '1:1', segments: [] },
      quality: 'standard',
      encoder: encoder!,
      color,
      outFile,
      jobDir: path.join(dir, 'jobs', 'render-hdr'),
    })
    const out = await probeColor(tools!.ffprobe, outFile, 0)
    expect(out).toMatchObject({ pixFmt: 'yuv420p', primaries: 'bt709', space: 'bt709' })
  }, 60_000)

  it('leaves no file behind when cancelled', async () => {
    const probe = await probeFile(tools!.ffprobe, source)
    const outFile = path.join(dir, 'cancelled', 'clip.mp4')
    const controller = new AbortController()
    const p = renderClip({
      ffmpeg: tools!.ffmpeg,
      source,
      info: probe.info,
      streams: { video: probe.videoStream, audio: probe.audioStream },
      ranges: [[0, 6]],
      layout: { aspect: '9:16', segments: [] },
      quality: 'high',
      encoder: encoder!,
      outFile,
      jobDir: path.join(dir, 'jobs', 'render-cancel'),
      signal: controller.signal,
      onProgress: () => controller.abort(),
    })
    setTimeout(() => controller.abort(), 400)
    await expect(p).rejects.toThrow(/cancelled/)
    expect(fs.readdirSync(path.dirname(outFile))).toEqual([])
    expect(fs.existsSync(path.join(dir, 'jobs', 'render-cancel'))).toBe(false)
  }, 30_000)

  it('stops a render that makes no progress, as a failure the export retries, with no file left', async () => {
    const probe = await probeFile(tools!.ffprobe, source)
    const outFile = path.join(dir, 'stalled', 'clip.mp4')
    const p = renderClip({
      ffmpeg: tools!.ffmpeg,
      source,
      info: probe.info,
      streams: { video: probe.videoStream, audio: probe.audioStream },
      ranges: [[0, 6]],
      layout: { aspect: '9:16', segments: [] },
      quality: 'high',
      encoder: encoder!,
      outFile,
      jobDir: path.join(dir, 'jobs', 'render-stalled'),
      // Shorter than ffmpeg's first progress report, so the watchdog fires first.
      stallSec: 0.05,
    })
    await expect(p).rejects.toBeInstanceOf(RenderFailedError)
    await expect(p).rejects.toThrow(/no progress/)
    expect(fs.readdirSync(path.dirname(outFile))).toEqual([])
    expect(fs.existsSync(path.join(dir, 'jobs', 'render-stalled'))).toBe(false)
  }, 30_000)

  it('refuses to start when the disk is too full', async () => {
    const probe = await probeFile(tools!.ffprobe, source)
    await expect(
      renderClip({
        ffmpeg: tools!.ffmpeg,
        source,
        info: probe.info,
        streams: { video: probe.videoStream, audio: probe.audioStream },
        ranges: [[0, 6]],
        layout: { aspect: '9:16', segments: [] },
        quality: 'high',
        encoder: encoder!,
        outFile: path.join(dir, 'full', 'clip.mp4'),
        jobDir: path.join(dir, 'jobs', 'render-full'),
        freeBytes: async () => 1024,
      }),
    ).rejects.toMatchObject({ code: 'diskFull' })
    expect(fs.readdirSync(path.join(dir, 'full'))).toEqual([])
  })
})
