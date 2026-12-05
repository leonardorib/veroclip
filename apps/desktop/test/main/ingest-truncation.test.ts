import { describe, expect, it } from 'vitest'
import { isTruncated, wavSeconds } from '../../src/main/media/ingest'

describe('wavSeconds', () => {
  it('reads the length of a 16 kHz mono 16-bit WAV from its size', () => {
    expect(wavSeconds(44 + 32000 * 10)).toBe(10)
    expect(wavSeconds(0)).toBe(0)
    expect(wavSeconds(44)).toBe(0)
  })
})

describe('isTruncated', () => {
  it('flags a file that ends halfway (header says 40 s, 20 s decode)', () => {
    expect(isTruncated(20.07, 40)).toBe(true)
  })
  it('flags a 3-hour recording cut after 2 hours', () => {
    expect(isTruncated(7200, 10800)).toBe(true)
  })
  it('accepts the gaps real files have (video longer than audio, rounding, padding)', () => {
    expect(isTruncated(57.11, 57.43)).toBe(false)
    expect(isTruncated(40, 41.3)).toBe(false)
    expect(isTruncated(39.9, 40)).toBe(false)
  })
  it('does not flag long files by a small percentage (5 % of 3 hours is 9 minutes)', () => {
    expect(isTruncated(10800 - 400, 10800)).toBe(false)
    expect(isTruncated(10800 - 600, 10800)).toBe(true)
  })
  it('does not flag short files by seconds alone', () => {
    expect(isTruncated(2.5, 5)).toBe(false)
    expect(isTruncated(10, 20)).toBe(true)
  })
  it('never flags a file that decoded longer than declared', () => {
    expect(isTruncated(61, 60)).toBe(false)
  })
})
