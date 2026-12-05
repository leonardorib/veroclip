import { describe, expect, it } from 'vitest'
import { splitLongRange } from '../../src/main/transcription/chunker'

describe('splitLongRange', () => {
  const sr = 1000
  it('leaves short ranges alone', () => {
    expect(splitLongRange({ start: 100, end: 900 }, new Float32Array(800), 1000, sr)).toEqual([
      { start: 100, end: 900 },
    ])
  })
  it('splits long ranges into pieces no longer than the limit, at the quietest point', () => {
    // 70 s of "speech" (loud) with a quiet 400 ms dip at 22 s and another at 47 s.
    const n = 70 * sr
    const samples = new Float32Array(n).fill(0.5)
    for (const at of [22, 47]) samples.fill(0.001, at * sr, at * sr + 400)
    const pieces = splitLongRange({ start: 0, end: n }, samples, 30 * sr, sr)
    expect(pieces.length).toBe(3)
    for (const p of pieces) expect(p.end - p.start).toBeLessThanOrEqual(30 * sr)
    expect(pieces[0]!.end).toBeGreaterThanOrEqual(22 * sr)
    expect(pieces[0]!.end).toBeLessThanOrEqual(22 * sr + 400)
    expect(pieces.at(-1)!.end).toBe(n)
    for (let i = 1; i < pieces.length; i++) expect(pieces[i]!.start).toBe(pieces[i - 1]!.end)
  })
})
