import {
  type LayoutSegment,
  layoutPieces,
  OUTPUT_SIZES,
  previewDrawOps,
  resolveCrop,
} from '@veroclip/core'
import { describe, expect, it } from 'vitest'
import {
  boundaryHandles,
  canvasDraws,
  canvasSizeFor,
  fitAspect,
  formatClock,
  layoutAt,
  lumaDimMatrix,
  playbackStep,
  rulerStep,
  segmentBlocks,
  sentenceIndexAt,
  waveformBuckets,
} from '../../src/renderer/src/editor/preview-math'

const segments: LayoutSegment[] = [
  { start: 10, end: 15, layout: 'single', crops: [{ cx: 0.3, cy: 0.5 }], source: 'auto' },
  {
    start: 15,
    end: 22,
    layout: 'split',
    crops: [
      { cx: 0.25, cy: 0.5 },
      { cx: 0.75, cy: 0.5 },
    ],
    source: 'auto',
  },
  { start: 22, end: 30, layout: 'fit', crops: [], source: 'user' },
]
const ranges: [number, number][] = [
  [10, 18],
  [20, 30],
]

describe('layoutAt', () => {
  const pieces = layoutPieces(ranges, segments)
  it('uses the render pieces inside kept ranges', () => {
    expect(layoutAt(ranges, segments, pieces, 12).layout).toBe('single')
    expect(layoutAt(ranges, segments, pieces, 16).layout).toBe('split')
    expect(layoutAt(ranges, segments, pieces, 21).layout).toBe('split')
    expect(layoutAt(ranges, segments, pieces, 25).layout).toBe('fit')
  })
  it('falls back to the segment under a time that is cut', () => {
    expect(layoutAt(ranges, segments, pieces, 19).layout).toBe('split')
    expect(layoutAt(ranges, segments, pieces, 5).layout).toBe('single')
  })
  it('works without segments', () => {
    expect(layoutAt(ranges, [], layoutPieces(ranges, []), 12).layout).toBe('single')
  })
})

describe('playbackStep', () => {
  const frame = 1 / 30
  it('plays inside a range', () => {
    expect(playbackStep(ranges, 12, frame)).toEqual({ kind: 'play' })
  })
  it('jumps over a cut at the end of a range', () => {
    expect(playbackStep(ranges, 17.99, frame)).toEqual({ kind: 'jump', to: 20 })
    expect(playbackStep(ranges, 19, frame)).toEqual({ kind: 'jump', to: 20 })
  })
  it('jumps to the clip start from before it', () => {
    expect(playbackStep(ranges, 3, frame)).toEqual({ kind: 'jump', to: 10 })
  })
  it('ends at the last range end', () => {
    expect(playbackStep(ranges, 29.99, frame)).toEqual({ kind: 'end', at: 30 })
    expect(playbackStep(ranges, 31, frame)).toEqual({ kind: 'end', at: 30 })
  })
  it('takes the preview frame shown at a range start as the start, so it never seeks again', () => {
    // A 30 fps preview copy: after a seek to 10.0, or to 20.0 over the cut, the frame
    // shown began up to 1/30 s earlier.
    const lead = 1 / 30
    expect(playbackStep(ranges, 9.97, frame, lead)).toEqual({ kind: 'play' })
    expect(playbackStep(ranges, 19.97, frame, lead)).toEqual({ kind: 'play' })
    // Further back is still before the clip, or in the cut.
    expect(playbackStep(ranges, 9.9, frame, lead)).toEqual({ kind: 'jump', to: 10 })
    expect(playbackStep(ranges, 19.9, frame, lead)).toEqual({ kind: 'jump', to: 20 })
  })
})

describe('canvasDraws', () => {
  const source = { width: 1920, height: 1080 }
  const video = { width: 640, height: 360 }
  const out = OUTPUT_SIZES['9:16']
  it('scales a single crop to the preview copy and the canvas', () => {
    const ops = previewDrawOps(source, out, segments[0]!)
    const [d] = canvasDraws(ops, source, video, out, { width: 540, height: 960 })
    const crop = resolveCrop(source, 9 / 16, { cx: 0.3, cy: 0.5 })
    expect(d!.sx).toBeCloseTo(crop.x / 3)
    expect(d!.sw).toBeCloseTo(crop.w / 3)
    expect(d!.sh).toBeCloseTo(360)
    expect([d!.dx, d!.dy, d!.dw, d!.dh]).toEqual([0, 0, 540, 960])
  })
  it('stacks the two crops of a split', () => {
    const ops = previewDrawOps(source, out, segments[1]!)
    const draws = canvasDraws(ops, source, video, out, { width: 540, height: 960 })
    expect(draws).toHaveLength(2)
    expect(draws[0]!.dy).toBe(0)
    expect(draws[1]!.dy).toBeCloseTo(480)
    expect(draws[0]!.dh + draws[1]!.dh).toBeCloseTo(960)
  })
  it('blurs the fit background like the export (quarter size, same sigma)', () => {
    const ops = previewDrawOps(source, out, segments[2]!)
    const [bg, fg] = canvasDraws(ops, source, video, out, { width: 540, height: 960 })
    expect(bg!.blur).toEqual({ small: { width: 270, height: 480 }, sigma: 8.1, brightness: 0.7 })
    expect(fg!.blur).toBeUndefined()
    expect(fg!.sw).toBe(640)
  })
})

describe('lumaDimMatrix', () => {
  const apply = (m: number[], [r, g, b]: number[]) =>
    [0, 1, 2].map((i) => m[i * 5]! * r! + m[i * 5 + 1]! * g! + m[i * 5 + 2]! * b!)
  it('scales luma by k and keeps chroma (like lutyuv on Y)', () => {
    const m = lumaDimMatrix(0.7)
    const luma = ([r, g, b]: number[]) => 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
    const blue = [0, 0, 1]
    const out = apply(m, blue)
    expect(luma(out)).toBeCloseTo(0.7 * luma(blue))
    // Chroma (B − Y) is unchanged, so blue stays almost fully saturated.
    expect(out[2]! - luma(out)).toBeCloseTo(1 - luma(blue))
    expect(apply(m, [0.5, 0.5, 0.5]).map((v) => Math.round(v * 1000) / 1000)).toEqual([
      0.35, 0.35, 0.35,
    ])
    expect(m.slice(15)).toEqual([0, 0, 0, 1, 0])
  })
})

describe('sizes and formatting', () => {
  it('fits the canvas in the panel without exceeding the output', () => {
    expect(canvasSizeFor({ width: 405, height: 720 }, OUTPUT_SIZES['9:16'], 2)).toEqual({
      width: 810,
      height: 1440,
    })
    expect(canvasSizeFor({ width: 1000, height: 2000 }, OUTPUT_SIZES['9:16'], 2)).toEqual({
      width: 1080,
      height: 1920,
    })
  })
  it('fits an aspect in a box', () => {
    expect(fitAspect({ width: 1000, height: 640 }, 9 / 16)).toEqual({ width: 360, height: 640 })
    expect(fitAspect({ width: 300, height: 640 }, 1)).toEqual({ width: 300, height: 300 })
  })
  it('formats clock times', () => {
    expect(formatClock(0)).toBe('0:00')
    expect(formatClock(62.9)).toBe('1:02')
    expect(formatClock(3725)).toBe('1:02:05')
  })
  it('picks readable ruler steps', () => {
    expect(rulerStep(200)).toBe(0.5)
    expect(rulerStep(20)).toBe(5)
    expect(rulerStep(1)).toBe(120)
  })
})

describe('timeline blocks', () => {
  it('maps segments onto the output, merging pieces that touch across a cut', () => {
    expect(segmentBlocks(segments, ranges)).toEqual([
      { index: 0, layout: 'single', outStart: 0, outEnd: 5 },
      { index: 1, layout: 'split', outStart: 5, outEnd: 10 },
      { index: 2, layout: 'fit', outStart: 10, outEnd: 18 },
    ])
  })
  it('shows only the boundaries inside kept ranges', () => {
    expect(boundaryHandles(segments, ranges)).toEqual([
      { index: 0, out: 5 },
      { index: 1, out: 10 },
    ])
    expect(boundaryHandles(segments, [[10, 14]])).toEqual([])
  })
  it('finds the sentence under the playhead', () => {
    const s = [{ start: 1 }, { start: 5 }, { start: 9 }]
    expect(sentenceIndexAt(s, 0)).toBe(-1)
    expect(sentenceIndexAt(s, 1)).toBe(0)
    expect(sentenceIndexAt(s, 8.5)).toBe(1)
    // Just before a sentence starts (a clip start in the pause before it): that sentence.
    expect(sentenceIndexAt(s, 8.9)).toBe(2)
    expect(sentenceIndexAt(s, 8.9, 0)).toBe(1)
    expect(sentenceIndexAt(s, 100)).toBe(2)
  })
  it('splits waveform buckets by range length', () => {
    expect(waveformBuckets(ranges, 10)).toEqual([80, 100])
  })
})
