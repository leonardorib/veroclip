import path from 'node:path'
import { type LayoutSegment, type MediaInfo, resolveCrop } from '@veroclip/core'
import { describe, expect, it } from 'vitest'
import { HARDWARE_CANDIDATES } from '../../src/main/media/encoders'
import { ffmpegArgs } from '../../src/main/media/ffmpeg'
import { contactSheetArgs } from '../../src/main/render/contact-sheet'
import { captionFontsDir } from '../../src/main/render/fonts'
import {
  buildRenderPlan,
  colorFilters,
  estimateOutputBytes,
  outputFps,
  type RenderInput,
  sec,
  videoBitrateKbps,
} from '../../src/main/render/plan'
import { partialName } from '../../src/main/render/run'

const info: MediaInfo = {
  durationSec: 9000,
  width: 1920,
  height: 1080,
  fps: 59.94,
  rotation: 0,
  videoCodec: 'av1',
  audioCodec: 'opus',
  audioChannels: 2,
  audioStreams: 1,
  variableFrameRate: false,
}

const WIN_SOURCE = 'C:\\Users\\João\\Área de Trabalho\\Vídeos\\podcast: ep 1.mp4'

function seg(start: number, end: number, layout: LayoutSegment['layout'], cx = 0.5): LayoutSegment {
  const crops =
    layout === 'single'
      ? [{ cx, cy: 0.5 }]
      : layout === 'split'
        ? [
            { cx: 0.2, cy: 0.5 },
            { cx: 0.8, cy: 0.5 },
          ]
        : []
  return { start, end, layout, crops, source: 'auto' }
}

function input(over: Partial<RenderInput> = {}): RenderInput {
  return {
    source: WIN_SOURCE,
    info,
    streams: { video: 0, audio: 1 },
    ranges: [[3600, 3630]],
    layout: { aspect: '9:16', segments: [seg(3600, 3630, 'single', 0.62)] },
    quality: 'high',
    encoder: 'h264_videotoolbox',
    output: 'C:\\out\\.clip.partial.mp4',
    ...over,
  }
}

function graphOf(args: string[]): string {
  const i = args.indexOf('-filter_complex')
  expect(i).toBeGreaterThan(-1)
  return args[i + 1]!
}

/** Every number in crop=/scale=/overlay=/vstack inputs that sets a pixel size or position. */
function pixelValues(graph: string): number[] {
  const values: number[] = []
  for (const m of graph.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g))
    values.push(...m.slice(1).map(Number))
  for (const m of graph.matchAll(/scale=(\d+):(\d+)/g)) values.push(Number(m[1]), Number(m[2]))
  for (const m of graph.matchAll(/overlay=(\d+):(\d+)/g)) values.push(Number(m[1]), Number(m[2]))
  return values
}

describe('buildRenderPlan: seeking and timing', () => {
  it('seeks every kept range at the input level, never decoding from the start', () => {
    const plan = buildRenderPlan(
      input({
        ranges: [
          [7200.5, 7210],
          [7215.25, 7230],
        ],
      }),
    )
    const inputs: string[][] = []
    plan.args.forEach((a, i) => {
      if (a === '-i') inputs.push(plan.args.slice(i - 4, i + 2))
    })
    expect(inputs).toEqual([
      ['-ss', '7200.5', '-t', '9.5', '-i', WIN_SOURCE],
      ['-ss', '7215.25', '-t', '14.75', '-i', WIN_SOURCE],
    ])
    expect(plan.durationSec).toBeCloseTo(24.25, 9)
  })

  it('concatenates ranges with their audio and fades every boundary', () => {
    const plan = buildRenderPlan(
      input({
        ranges: [
          [10, 20],
          [30, 35],
        ],
        layout: { aspect: '9:16', segments: [] },
      }),
    )
    const g = graphOf(plan.args)
    expect(g).toContain('[r0v][r0a][r1v][r1a]concat=n=2:v=1:a=1[vcat][aout]')
    expect(g.match(/afade=t=in/g)).toHaveLength(2)
    expect(g).toContain('afade=t=out:st=9.994:d=0.006')
    expect(g).toContain('atrim=end=5,')
    expect(plan.args).toContain('[aout]')
  })

  it('cuts a range into pieces at layout changes (split + trim + concat)', () => {
    const plan = buildRenderPlan(
      input({
        ranges: [[100, 130]],
        layout: {
          aspect: '9:16',
          segments: [seg(90, 110, 'single', 0.3), seg(110, 120, 'split'), seg(120, 140, 'fit')],
        },
      }),
    )
    const g = graphOf(plan.args)
    expect(plan.pieces.map((p) => p.layout)).toEqual(['single', 'split', 'fit'])
    expect(g).toContain('[0:0]split=3[r0s0][r0s1][r0s2]')
    expect(g).toContain('[r0s0]trim=end=10,setpts=PTS-STARTPTS[r0p0in]')
    expect(g).toContain('[r0s1]trim=start=10:end=20,setpts=PTS-STARTPTS[r0p1in]')
    expect(g).toContain('[r0s2]trim=start=20:end=30,setpts=PTS-STARTPTS[r0p2in]')
    expect(g).toContain('[r0p0][r0p1][r0p2]concat=n=3:v=1:a=0[r0v]')
  })

  it('works without audio', () => {
    const plan = buildRenderPlan(input({ streams: { video: 0, audio: null } }))
    expect(plan.args).not.toContain('[aout]')
    expect(plan.args).not.toContain('-c:a')
    expect(graphOf(plan.args)).not.toContain('afade')
  })
})

describe('buildRenderPlan: layouts', () => {
  it('single: crops with core resolveCrop (preview parity), then scales', () => {
    const plan = buildRenderPlan(input())
    const r = resolveCrop(info, 1080 / 1920, { cx: 0.62, cy: 0.5 })
    const g = graphOf(plan.args)
    expect(g).toContain(`crop=${r.w}:${r.h}:${r.x}:${r.y},scale=1080:1920:`)
    expect(r.w).toBe(608)
  })

  it('split: two crops shaped like the panels, stacked', () => {
    const plan = buildRenderPlan(
      input({ layout: { aspect: '9:16', segments: [seg(3600, 3630, 'split')] } }),
    )
    const g = graphOf(plan.args)
    const top = resolveCrop(info, 1080 / 960, { cx: 0.2, cy: 0.5 })
    const bottom = resolveCrop(info, 1080 / 960, { cx: 0.8, cy: 0.5 })
    expect(g).toContain(`crop=${top.w}:${top.h}:${top.x}:${top.y},scale=1080:960`)
    expect(g).toContain(`crop=${bottom.w}:${bottom.h}:${bottom.x}:${bottom.y},scale=1080:960`)
    expect(g).toMatch(/vstack=inputs=2/)
  })

  it('split 4:5: uneven but even-sized panels (674 + 676)', () => {
    const plan = buildRenderPlan(
      input({ layout: { aspect: '4:5', segments: [seg(3600, 3630, 'split')] } }),
    )
    const g = graphOf(plan.args)
    expect(g).toContain('scale=1080:674')
    expect(g).toContain('scale=1080:676')
  })

  it('fit: the frame at output width over a gblur background (no GPL boxblur)', () => {
    const plan = buildRenderPlan(
      input({ layout: { aspect: '9:16', segments: [seg(3600, 3630, 'fit')] } }),
    )
    const g = graphOf(plan.args)
    expect(g).toContain('gblur=sigma=')
    expect(g).not.toContain('boxblur')
    expect(g).toContain('scale=1080:608')
    expect(g).toContain('overlay=0:656')
  })

  it('every pixel value is even, for every aspect, layout and quality', () => {
    for (const aspect of ['9:16', '1:1', '4:5'] as const) {
      for (const quality of ['high', 'standard'] as const) {
        for (const layout of ['single', 'split', 'fit'] as const) {
          for (const src of [
            { width: 1920, height: 1080 },
            { width: 1280, height: 720 },
            { width: 3840, height: 2160 },
            { width: 1080, height: 1920 },
            { width: 1918, height: 1078 },
          ]) {
            const plan = buildRenderPlan(
              input({
                info: { ...info, ...src },
                quality,
                layout: { aspect, segments: [seg(3600, 3630, layout, 0.37)] },
              }),
            )
            expect(plan.size.width % 2).toBe(0)
            expect(plan.size.height % 2).toBe(0)
            for (const v of pixelValues(graphOf(plan.args))) expect(v % 2).toBe(0)
          }
        }
      }
    }
  })

  it('standard quality is 720 wide', () => {
    expect(buildRenderPlan(input({ quality: 'standard' })).size).toEqual({
      width: 720,
      height: 1280,
    })
  })
})

describe('buildRenderPlan: captions (Windows rule)', () => {
  const fontsDir = 'C:\\Program Files\\VeroClip\\resources\\fonts'
  const plan = buildRenderPlan(
    input({ captions: { ass: '[Script Info]\n', fontsDir, fontFiles: ['Anton-Regular.ttf'] } }),
  )
  const g = graphOf(plan.args)

  it('burns captions after the concat with relative names only', () => {
    expect(g).toMatch(
      /\[vcat\]fps=60000\/1001,setsar=1,format=yuv420p,subtitles=captions\.ass:fontsdir=fonts\[vout\]$/,
    )
  })

  it('never puts an absolute path, a drive letter or the source in a filter string', () => {
    expect(g).not.toMatch(/[A-Za-z]:\\/)
    expect(g).not.toContain('\\')
    expect(g).not.toContain(WIN_SOURCE)
    expect(g).not.toContain('João')
    for (const m of g.matchAll(/(?:subtitles|ass)=([^:,;[]+)/g)) {
      expect(path.win32.isAbsolute(m[1]!)).toBe(false)
      expect(path.posix.isAbsolute(m[1]!)).toBe(false)
    }
  })

  it('lists the job files: the ASS text and the fonts to copy', () => {
    expect(plan.files[0]).toEqual({ path: 'captions.ass', content: '[Script Info]\n' })
    expect(plan.files[1]!.path).toBe('fonts/Anton-Regular.ttf')
  })
})

describe('buildRenderPlan: output', () => {
  it('passes the encoder allowlist for every hardware candidate', () => {
    for (const encoder of new Set(Object.values(HARDWARE_CANDIDATES).flat())) {
      const plan = buildRenderPlan(input({ encoder }))
      expect(() => ffmpegArgs(plan.args)).not.toThrow()
      expect(plan.args).toContain(encoder)
    }
  })

  it('writes H.264 + AAC 192k, faststart, BT.709 tags, to the temporary name last', () => {
    const plan = buildRenderPlan(input())
    const a = plan.args.join(' ')
    expect(a).toContain('-c:a aac -b:a 192k -ar 48000 -ac 2')
    expect(a).toContain('-movflags +faststart -f mp4')
    expect(a).toContain('-colorspace bt709')
    // In the H.264 stream too: h264_amf leaves its VUI empty otherwise.
    expect(a).toContain(
      '-bsf:v h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0',
    )
    expect(plan.args.at(-1)).toBe('C:\\out\\.clip.partial.mp4')
  })

  it('converts BT.2020 / 10-bit sources to 8-bit BT.709', () => {
    expect(colorFilters(undefined)).toEqual([])
    expect(colorFilters({ pixFmt: 'yuv420p', primaries: 'bt709', space: 'bt709' })).toEqual([])
    const hdr = colorFilters({
      pixFmt: 'yuv420p10le',
      primaries: 'bt2020',
      space: 'bt2020nc',
      transfer: 'smpte2084',
    })
    expect(hdr.join(',')).toBe(
      'format=yuv420p10,colorspace=all=bt709:iall=bt2020:itrc=bt2020-10:format=yuv420p',
    )
    const plan = buildRenderPlan(
      input({ color: { pixFmt: 'yuv420p10le', primaries: 'bt2020', space: 'bt2020nc' } }),
    )
    expect(graphOf(plan.args)).toContain('setpts=PTS-STARTPTS,format=yuv420p10,colorspace=')
  })

  it('snaps the frame rate and caps it at 60', () => {
    expect(outputFps(59.94)).toBe('60000/1001')
    expect(outputFps(60)).toBe('60')
    expect(outputFps(30.002)).toBe('30')
    expect(outputFps(29.97)).toBe('30000/1001')
    expect(outputFps(119.88)).toBe('60')
    expect(outputFps(12.5)).toBe('12.5')
    expect(outputFps(0)).toBe('30')
  })

  it('sizes the bitrate by output pixels', () => {
    expect(videoBitrateKbps({ width: 1080, height: 1920 }, 30)).toBe(9000)
    expect(videoBitrateKbps({ width: 720, height: 1280 }, 30)).toBe(4000)
    expect(videoBitrateKbps({ width: 1080, height: 1920 }, 60)).toBe(11300)
    expect(estimateOutputBytes({ durationSec: 60, videoBitrateKbps: 9000 })).toBeGreaterThan(
      (9000 * 1000 * 60) / 8,
    )
  })

  it('formats seconds without exponents or float noise', () => {
    expect(sec(0)).toBe('0')
    expect(sec(1e-7)).toBe('0')
    expect(sec(7215.25)).toBe('7215.25')
    expect(sec(0.1 + 0.2)).toBe('0.3')
    expect(sec(9999.123456789)).toBe('9999.123457')
  })
})

describe('render helpers', () => {
  it('names the partial file next to the output, hidden', () => {
    const dir = path.join('a', 'b')
    expect(partialName(path.join(dir, 'clip 1.mp4'))).toBe(path.join(dir, '.clip 1.partial.mp4'))
  })
  it('finds the caption fonts with Windows path rules', () => {
    expect(
      captionFontsDir({
        isPackaged: true,
        resourcesPath: 'C:\\Users\\João\\AppData\\Local\\Programs\\VeroClip\\resources',
        appPath: '',
        platform: 'win32',
      }),
    ).toBe('C:\\Users\\João\\AppData\\Local\\Programs\\VeroClip\\resources\\fonts')
    expect(
      captionFontsDir({
        isPackaged: false,
        resourcesPath: '',
        appPath: 'C:\\dev\\veroclip\\apps\\desktop',
        platform: 'win32',
      }),
    ).toBe('C:\\dev\\veroclip\\packages\\captions\\fonts\\ttf')
  })
  it('builds a contact sheet grid', () => {
    const a = contactSheetArgs('v.mp4', 30, 's.png', { every: 2, cols: 4, width: 271 })
    expect(a.join(' ')).toContain('fps=1/2,scale=272:-2:flags=bicubic,tile=4x4')
  })
})

describe('a picture that starts after the sound', () => {
  it('holds the first frame so the picture keeps its source timing', () => {
    const plan = buildRenderPlan(
      input({
        info: { ...info, fps: 30 },
        ranges: [[0.4, 18.4]],
        layout: { aspect: '9:16', segments: [seg(0.4, 18.4, 'single')] },
        videoStartSec: 1.3,
      }),
    )
    const g = graphOf(plan.args)
    // Padded by 1.3 - 0.4 = 0.9 s, after the range's clock is reset and before the trim.
    expect(g).toContain('[0:0]setpts=PTS-STARTPTS,tpad=start_duration=0.9:start_mode=clone[r0pad]')
    expect(g).toContain('[r0pad]trim=end=18')
  })
  it('pads each range on its own and leaves later ranges alone', () => {
    const g = graphOf(
      buildRenderPlan(
        input({
          info: { ...info, fps: 30 },
          ranges: [
            [0, 5],
            [20, 25],
          ],
          layout: { aspect: '9:16', segments: [seg(0, 25, 'single')] },
          videoStartSec: 2,
        }),
      ).args,
    )
    expect(g).toContain('tpad=start_duration=2:start_mode=clone[r0pad]')
    expect(g).not.toContain('[r1pad]')
  })
  it('does nothing for a normal source (picture starts with the file)', () => {
    for (const videoStartSec of [undefined, 0, 0.004]) {
      const g = graphOf(
        buildRenderPlan(input({ info: { ...info, fps: 30 }, ranges: [[0, 10]], videoStartSec }))
          .args,
      )
      expect(g).not.toContain('tpad')
    }
  })
  it('works with several layout pieces in the range', () => {
    const g = graphOf(
      buildRenderPlan(
        input({
          info: { ...info, fps: 30 },
          ranges: [[0, 10]],
          layout: { aspect: '9:16', segments: [seg(0, 5, 'single'), seg(5, 10, 'split')] },
          videoStartSec: 1,
        }),
      ).args,
    )
    expect(g).toContain('tpad=start_duration=1:start_mode=clone[r0pad]')
    expect(g).toContain('[r0pad]split=2')
  })
})
