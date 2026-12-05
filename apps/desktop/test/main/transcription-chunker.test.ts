import { describe, expect, it } from 'vitest'
import { ChunkPlanner, mergeRanges } from '../../src/main/transcription/chunker'
import { defaultThreads, SampleWindow } from '../../src/main/transcription/sherpa-engine'

const opts = { maxChunk: 30, maxGap: 2, pad: 1 }

describe('ChunkPlanner', () => {
  it('merges close segments up to the chunk limit', () => {
    const p = new ChunkPlanner(opts)
    expect(p.push({ start: 10, end: 15 })).toBeNull()
    expect(p.push({ start: 16, end: 25 })).toBeNull()
    expect(p.push({ start: 26, end: 38 })).toBeNull() // 38 - 10 = 28 ≤ 30
    const c = p.push({ start: 41, end: 45 }) // would make 35
    // End padding stops halfway through the pause; the next chunk's start padding too.
    expect(c).toEqual({ start: 9, end: 39 })
    expect(p.finish(100)).toEqual({ start: 40, end: 46 })
  })

  it('splits at long pauses', () => {
    const p = new ChunkPlanner(opts)
    p.push({ start: 0, end: 5 })
    expect(p.push({ start: 20, end: 22 })).toEqual({ start: 0, end: 6 })
    expect(p.finish(22)).toEqual({ start: 19, end: 22 })
  })

  it('pads without overlapping neighbours', () => {
    const p = new ChunkPlanner({ maxChunk: 10, maxGap: 0, pad: 5 })
    p.push({ start: 10, end: 20 })
    const a = p.push({ start: 21, end: 30 })!
    const b = p.finish(30)!
    expect(a.end).toBeLessThanOrEqual(b.start)
    expect(a).toEqual({ start: 5, end: 20 })
    expect(b).toEqual({ start: 20, end: 30 })
  })

  it('keeps a single segment longer than the limit whole', () => {
    const p = new ChunkPlanner(opts)
    p.push({ start: 0, end: 50 })
    expect(p.finish(60)).toEqual({ start: 0, end: 51 })
  })

  it('reports the first sample a pending chunk still needs', () => {
    const p = new ChunkPlanner(opts)
    expect(p.pendingStart()).toBeNull()
    p.push({ start: 10, end: 15 })
    expect(p.pendingStart()).toBe(9)
  })

  it('ignores empty segments', () => {
    const p = new ChunkPlanner(opts)
    expect(p.push({ start: 5, end: 5 })).toBeNull()
    expect(p.finish(10)).toBeNull()
  })
})

describe('mergeRanges', () => {
  it('joins touching and overlapping ranges', () => {
    expect(
      mergeRanges([
        [0, 1],
        [1, 2],
        [3, 4],
        [3.5, 5],
      ]),
    ).toEqual([
      [0, 2],
      [3, 5],
    ])
  })
})

describe('SampleWindow', () => {
  it('addresses samples by absolute index and forgets old ones', () => {
    const w = new SampleWindow()
    const a = Float32Array.from({ length: 100 }, (_, i) => i)
    w.append(a)
    w.append(Float32Array.from({ length: 100 }, (_, i) => 100 + i))
    expect(Array.from(w.slice(98, 102))).toEqual([98, 99, 100, 101])
    w.dropBefore(150)
    expect(w.start).toBe(150)
    expect(w.end).toBe(200)
    expect(Array.from(w.slice(140, 152))).toEqual([150, 151])
  })

  it('grows past its initial capacity', () => {
    const w = new SampleWindow()
    const big = new Float32Array(16000 * 90).fill(0.5)
    w.append(big)
    expect(w.end).toBe(big.length)
    expect(w.slice(big.length - 2, big.length)[1]).toBe(0.5)
  })
})

describe('defaultThreads', () => {
  it('uses about the physical cores, between 1 and 4', () => {
    expect(defaultThreads(1)).toBe(1)
    expect(defaultThreads(4)).toBe(2)
    expect(defaultThreads(8)).toBe(4)
    expect(defaultThreads(32)).toBe(4)
  })
})
