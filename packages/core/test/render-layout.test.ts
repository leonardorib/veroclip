import { describe, expect, it } from 'vitest'
import { OUTPUT_SIZES, scaledOutputSize } from '../src/crop'
import type { LayoutSegment } from '../src/models'
import { cropAspects, DEFAULT_LAYOUT, layoutPieces, splitPanels } from '../src/render-layout'
import { outputDuration } from '../src/time'

function seg(
  start: number,
  end: number,
  layout: LayoutSegment['layout'] = 'single',
  cx = 0.5,
): LayoutSegment {
  const crops =
    layout === 'single'
      ? [{ cx, cy: 0.5 }]
      : layout === 'split'
        ? [
            { cx: 0.25, cy: 0.5 },
            { cx: 0.75, cy: 0.5 },
          ]
        : []
  return { start, end, layout, crops, source: 'auto' }
}

function covers(pieces: ReturnType<typeof layoutPieces>, total: number) {
  expect(pieces[0]!.outStart).toBe(0)
  for (let i = 1; i < pieces.length; i++)
    expect(pieces[i]!.outStart).toBeCloseTo(pieces[i - 1]!.outEnd, 9)
  expect(pieces[pieces.length - 1]!.outEnd).toBeCloseTo(total, 9)
}

describe('layoutPieces', () => {
  it('uses the fallback when there are no segments', () => {
    const p = layoutPieces([[10, 20]], [])
    expect(p).toHaveLength(1)
    expect(p[0]).toMatchObject({ srcStart: 10, srcEnd: 20, outStart: 0, outEnd: 10 })
    expect(p[0]!.layout).toBe(DEFAULT_LAYOUT.layout)
  })

  it('cuts a range at layout changes and maps to output time', () => {
    const p = layoutPieces([[10, 20]], [seg(0, 14, 'single', 0.3), seg(14, 30, 'split')])
    expect(p.map((x) => [x.srcStart, x.srcEnd, x.layout])).toEqual([
      [10, 14, 'single'],
      [14, 20, 'split'],
    ])
    covers(p, 10)
  })

  it('splits a segment that spans a cut into one piece per kept range', () => {
    const ranges: [number, number][] = [
      [10, 12],
      [15, 18],
    ]
    const p = layoutPieces(ranges, [seg(0, 100, 'fit')])
    expect(p.map((x) => [x.rangeIndex, x.srcStart, x.srcEnd, x.outStart, x.outEnd])).toEqual([
      [0, 10, 12, 0, 2],
      [1, 15, 18, 2, 5],
    ])
    covers(p, outputDuration(ranges))
  })

  it('fills gaps with the previous segment, or the next one before the first', () => {
    const p = layoutPieces([[0, 10]], [seg(2, 4, 'single', 0.2), seg(6, 8, 'single', 0.8)])
    expect(p.map((x) => [x.srcStart, x.srcEnd, x.crops[0]!.cx])).toEqual([
      [0, 6, 0.2],
      [6, 10, 0.8],
    ])
  })

  it('merges equal neighbours and slivers shorter than the minimum', () => {
    const p = layoutPieces(
      [[0, 10]],
      [seg(0, 5, 'single', 0.3), seg(5, 5.04, 'split'), seg(5.04, 10, 'single', 0.3)],
    )
    expect(p).toHaveLength(1)
    expect(p[0]).toMatchObject({ srcStart: 0, srcEnd: 10, layout: 'single' })
    const q = layoutPieces([[0, 10]], [seg(0, 0.05, 'fit'), seg(0.05, 10, 'single')])
    expect(q).toHaveLength(1)
    expect(q[0]).toMatchObject({ srcStart: 0, srcEnd: 10, layout: 'single' })
  })

  it('normalizes ranges first (unsorted, overlapping)', () => {
    const p = layoutPieces(
      [
        [20, 25],
        [10, 15],
        [14, 16],
      ],
      [],
    )
    expect(p.map((x) => [x.srcStart, x.srcEnd])).toEqual([
      [10, 16],
      [20, 25],
    ])
    covers(p, 11)
  })

  it('does not share crop objects with the input segments', () => {
    const s = seg(0, 10)
    const p = layoutPieces([[0, 5]], [s])
    p[0]!.crops[0]!.cx = 0.9
    expect(s.crops[0]!.cx).toBe(0.5)
  })
})

describe('splitPanels and cropAspects', () => {
  it('splits into two even panels that add up to the frame', () => {
    for (const aspect of ['9:16', '1:1', '4:5'] as const) {
      for (const scale of [1, 2 / 3]) {
        const out = scaledOutputSize(aspect, scale)
        const [top, bottom] = splitPanels(out)
        expect(top.height % 2).toBe(0)
        expect(bottom.height % 2).toBe(0)
        expect(top.height + bottom.height).toBe(out.height)
        expect(top.width).toBe(out.width)
      }
    }
    expect(splitPanels(OUTPUT_SIZES['4:5']).map((p) => p.height)).toEqual([674, 676])
  })
  it('gives one aspect per crop', () => {
    const out = OUTPUT_SIZES['9:16']
    expect(cropAspects('single', out)).toEqual([1080 / 1920])
    expect(cropAspects('split', out)).toEqual([1080 / 960, 1080 / 960])
    expect(cropAspects('fit', out)).toEqual([])
  })
})
