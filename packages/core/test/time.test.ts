import { describe, expect, it } from 'vitest'
import {
  addSpan,
  clipBounds,
  cutPoints,
  formatTimestamp,
  mapSpanToOutput,
  normalizeRanges,
  outputDuration,
  outputToSource,
  type Range,
  rangeIndexAtOutput,
  removeSpan,
  sourceToOutput,
  sourceToOutputClamped,
} from '../src/time'

const R: Range[] = [
  [10, 20],
  [30, 35],
  [50, 60],
]

describe('normalizeRanges', () => {
  it('sorts, merges overlaps and touching ranges, drops empties', () => {
    expect(
      normalizeRanges([
        [30, 35],
        [10, 20],
        [19, 22],
        [22, 25],
        [40, 40],
        [-5, 1],
      ]),
    ).toEqual([
      [0, 1],
      [10, 25],
      [30, 35],
    ])
  })
  it('drops non-finite values', () => {
    expect(
      normalizeRanges([
        [Number.NaN, 3],
        [1, 2],
      ]),
    ).toEqual([[1, 2]])
  })
})

describe('mapping', () => {
  it('computes the output duration and bounds', () => {
    expect(outputDuration(R)).toBe(25)
    expect(clipBounds(R)).toEqual([10, 60])
    expect(clipBounds([])).toBeNull()
  })
  it('maps source to output, with null inside cuts', () => {
    expect(sourceToOutput(R, 10)).toBe(0)
    expect(sourceToOutput(R, 15)).toBe(5)
    expect(sourceToOutput(R, 25)).toBeNull()
    expect(sourceToOutput(R, 30)).toBe(10)
    expect(sourceToOutput(R, 55)).toBe(20)
    expect(sourceToOutput(R, 60)).toBe(25)
    expect(sourceToOutput(R, 5)).toBeNull()
    expect(sourceToOutput(R, 61)).toBeNull()
  })
  it('clamps source times in cuts to the next kept range', () => {
    expect(sourceToOutputClamped(R, 25)).toBe(10)
    expect(sourceToOutputClamped(R, 0)).toBe(0)
    expect(sourceToOutputClamped(R, 99)).toBe(25)
  })
  it('maps output to source and round-trips', () => {
    expect(outputToSource(R, 0)).toBe(10)
    expect(outputToSource(R, 9.5)).toBe(19.5)
    expect(outputToSource(R, 10)).toBe(30)
    expect(outputToSource(R, 24)).toBe(59)
    expect(outputToSource(R, 99)).toBe(60)
    expect(outputToSource(R, -1)).toBe(10)
    for (const t of [0, 3.3, 10, 14.9, 15, 22.2]) {
      expect(sourceToOutput(R, outputToSource(R, t))).toBeCloseTo(t, 9)
    }
  })
  it('finds the range index at an output time', () => {
    expect(rangeIndexAtOutput(R, 0)).toBe(0)
    expect(rangeIndexAtOutput(R, 10)).toBe(1)
    expect(rangeIndexAtOutput(R, 16)).toBe(2)
    expect(rangeIndexAtOutput(R, 100)).toBe(2)
  })
  it('splits spans across cuts', () => {
    expect(mapSpanToOutput(R, 18, 32)).toEqual([
      { srcStart: 18, srcEnd: 20, outStart: 8, outEnd: 10 },
      { srcStart: 30, srcEnd: 32, outStart: 10, outEnd: 12 },
    ])
    expect(mapSpanToOutput(R, 21, 29)).toEqual([])
  })
  it('lists cut points', () => {
    expect(cutPoints(R)).toEqual([10, 15])
    expect(cutPoints([[0, 5]])).toEqual([])
  })
})

describe('editing ranges', () => {
  it('removes a span from the middle of a range, creating a cut', () => {
    expect(removeSpan([[0, 30]], 10, 12)).toEqual([
      [0, 10],
      [12, 30],
    ])
  })
  it('removes spans that cover whole ranges', () => {
    expect(removeSpan(R, 29, 36)).toEqual([
      [10, 20],
      [50, 60],
    ])
  })
  it('adds spans back and merges', () => {
    expect(addSpan(R, 20, 30)).toEqual([
      [10, 35],
      [50, 60],
    ])
    expect(addSpan(R, 0, 5)).toEqual([[0, 5], ...R])
  })
})

describe('formatTimestamp', () => {
  it('formats minutes and hours', () => {
    expect(formatTimestamp(751.4)).toBe('12:31.4')
    expect(formatTimestamp(5.04)).toBe('0:05.0')
    expect(formatTimestamp(3725.25)).toBe('1:02:05.3')
    expect(formatTimestamp(59.96)).toBe('1:00.0')
    expect(formatTimestamp(65, 0)).toBe('1:05')
  })
})
