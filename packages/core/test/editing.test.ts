import { describe, expect, it } from 'vitest'
import {
  applyToShot,
  defaultLayout,
  fitSegmentsToRanges,
  layoutProblems,
  mergeSegment,
  moveBoundary,
  resetSegment,
  segmentIndexAt,
  setSegmentCrop,
  setSegmentLayout,
  snapTime,
  splitSegmentAt,
} from '../src/editing'
import type { ClipLayout } from '../src/models'
import type { Range } from '../src/time'

const RANGES: Range[] = [
  [100, 110],
  [115, 130],
]

function base(): ClipLayout {
  return defaultLayout(RANGES)
}

describe('layout editing', () => {
  it('starts with one centered single segment covering the clip', () => {
    const l = base()
    expect(l.segments).toHaveLength(1)
    expect(l.segments[0]).toMatchObject({ start: 100, end: 130, layout: 'single', source: 'auto' })
    expect(layoutProblems(l, RANGES)).toEqual([])
  })

  it('splits at the playhead and marks both halves as user edits', () => {
    const l = splitSegmentAt(base(), 112)
    expect(l.segments.map((s) => [s.start, s.end, s.source])).toEqual([
      [100, 112, 'user'],
      [112, 130, 'user'],
    ])
    expect(segmentIndexAt(l, 111.9)).toBe(0)
    expect(segmentIndexAt(l, 112)).toBe(1)
    expect(layoutProblems(l, RANGES)).toEqual([])
    // Too close to an edge: no-op.
    expect(splitSegmentAt(l, 112.05)).toBe(l)
  })

  it('moves boundaries with snapping and a minimum length', () => {
    const l = splitSegmentAt(base(), 112)
    expect(moveBoundary(l, 0, 114.95, [115], 0.15).segments[0]!.end).toBe(115)
    expect(moveBoundary(l, 0, 99, []).segments[0]!.end).toBeCloseTo(100.2)
    expect(moveBoundary(l, 0, 200, []).segments[1]!.start).toBeCloseTo(129.8)
    expect(snapTime(10, [9.9, 10.3], 0.15)).toBe(9.9)
    expect(snapTime(10, [10.5], 0.15)).toBe(10)
  })

  it('changes layouts with the right crop count, keeping the existing crop', () => {
    let l = setSegmentCrop(base(), 0, 0, { cx: 0.7, cy: 0.4 })
    l = setSegmentLayout(l, 0, 'split')
    expect(l.segments[0]!.crops).toEqual([
      { cx: 0.7, cy: 0.4 },
      { cx: 0.7, cy: 0.5 },
    ])
    l = setSegmentLayout(l, 0, 'fit')
    expect(l.segments[0]!.crops).toEqual([])
    expect(layoutProblems(l, RANGES)).toEqual([])
  })

  it('merges segments and applies a fix to the whole shot', () => {
    let l: ClipLayout = {
      ...base(),
      segments: [
        {
          start: 100,
          end: 105,
          layout: 'single',
          crops: [{ cx: 0.2, cy: 0.5 }],
          source: 'auto',
          shot: 0,
        },
        {
          start: 105,
          end: 120,
          layout: 'single',
          crops: [{ cx: 0.8, cy: 0.5 }],
          source: 'auto',
          shot: 0,
        },
        { start: 120, end: 130, layout: 'fit', crops: [], source: 'auto', shot: 1 },
      ],
    }
    l = applyToShot(l, 0)
    expect(l.segments[1]!.crops).toEqual([{ cx: 0.2, cy: 0.5 }])
    expect(l.segments[2]!.layout).toBe('fit')
    const merged = mergeSegment(l, 1)
    expect(merged.segments.map((s) => [s.start, s.end])).toEqual([
      [100, 120],
      [120, 130],
    ])
  })

  it('resets a user segment to the automatic plan for its span', () => {
    const auto: ClipLayout = {
      ...base(),
      segments: [
        { start: 100, end: 108, layout: 'single', crops: [{ cx: 0.3, cy: 0.5 }], source: 'auto' },
        {
          start: 108,
          end: 130,
          layout: 'split',
          crops: [
            { cx: 0.3, cy: 0.5 },
            { cx: 0.7, cy: 0.5 },
          ],
          source: 'auto',
        },
      ],
    }
    let l = splitSegmentAt(base(), 112)
    l = resetSegment(l, 0, auto)
    expect(l.segments.map((s) => [s.start, s.end, s.layout, s.source])).toEqual([
      [100, 108, 'single', 'auto'],
      [108, 112, 'split', 'auto'],
      [112, 130, 'single', 'user'],
    ])
    expect(layoutProblems(l, RANGES)).toEqual([])
  })

  it('follows the clip when trimming changes its bounds', () => {
    const l = splitSegmentAt(base(), 112)
    const longer = fitSegmentsToRanges(l, [
      [90, 110],
      [115, 140],
    ])
    expect(longer.segments.map((s) => [s.start, s.end])).toEqual([
      [90, 112],
      [112, 140],
    ])
    const shorter = fitSegmentsToRanges(l, [[113, 125]])
    expect(shorter.segments.map((s) => [s.start, s.end])).toEqual([[113, 125]])
  })
})
