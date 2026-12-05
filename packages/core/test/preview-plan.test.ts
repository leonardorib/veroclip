import { describe, expect, it } from 'vitest'
import { OUTPUT_SIZES, resolveCrop } from '../src/crop'
import { previewDrawOps, previewFps } from '../src/preview-plan'

const HD = { width: 1920, height: 1080 }
const OUT = OUTPUT_SIZES['9:16']

describe('previewDrawOps', () => {
  it('single: the exact crop the export uses, drawn over the whole output', () => {
    const ops = previewDrawOps(HD, OUT, { layout: 'single', crops: [{ cx: 0.68, cy: 0.5 }] })
    expect(ops).toEqual([
      {
        src: resolveCrop(HD, 1080 / 1920, { cx: 0.68, cy: 0.5 }),
        dst: { x: 0, y: 0, w: 1080, h: 1920 },
      },
    ])
  })
  it('split: two crops stacked, each with half-height aspect', () => {
    const ops = previewDrawOps(HD, OUT, {
      layout: 'split',
      crops: [
        { cx: 0.3, cy: 0.5 },
        { cx: 0.7, cy: 0.5 },
      ],
    })
    expect(ops.map((o) => o.dst)).toEqual([
      { x: 0, y: 0, w: 1080, h: 960 },
      { x: 0, y: 960, w: 1080, h: 960 },
    ])
    expect(ops[0]!.src.w / ops[0]!.src.h).toBeCloseTo(1080 / 960, 2)
  })
  it('fit: a blurred cover background, then the whole frame scaled to the width', () => {
    const ops = previewDrawOps(HD, OUT, { layout: 'fit', crops: [] })
    expect(ops[0]!.blur).toBeGreaterThan(0)
    expect(ops[1]).toEqual({
      src: { x: 0, y: 0, w: 1920, h: 1080 },
      dst: { x: 0, y: 656, w: 1080, h: 608 },
    })
  })
})

describe('previewFps', () => {
  it("keeps the source's rate up to 30 fps, rounded", () => {
    expect(previewFps(60)).toBe(30)
    expect(previewFps(29.97)).toBe(30)
    expect(previewFps(23.976)).toBe(24)
    expect(previewFps(0.2)).toBe(1)
  })
})
