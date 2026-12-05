import { describe, expect, it } from 'vitest'
import { createClipFindingProgress } from '../../src/main/pipeline/find-clips-progress'

function clock() {
  let t = 0
  return { now: () => t, advance: (ms: number) => (t += ms) }
}

describe('clip-finding progress', () => {
  it('creeps during the first window, more and more slowly, without reaching its end', () => {
    const c = clock()
    const p = createClipFindingProgress(c.now)
    p.update({ stage: 'candidates', done: 0, total: 4 })
    const slot = 0.9 / 4
    c.advance(10_000)
    const early = p.fraction()
    expect(early).toBeGreaterThan(0)
    c.advance(50_000)
    const minute = p.fraction()
    expect(minute).toBeGreaterThan(early)
    c.advance(30 * 60_000)
    expect(p.fraction()).toBeLessThan(slot)
    expect(p.fraction()).toBeGreaterThan(slot * 0.9)
  })

  it('times later windows by the average so far, holding at 95% of their share', () => {
    const c = clock()
    const p = createClipFindingProgress(c.now)
    p.update({ stage: 'candidates', done: 0, total: 4 })
    c.advance(120_000)
    p.update({ stage: 'candidates', done: 1, total: 4 })
    const slot = 0.9 / 4
    expect(p.fraction()).toBeCloseTo(slot)
    c.advance(60_000)
    expect(p.fraction()).toBeCloseTo(slot + slot * 0.5)
    c.advance(10 * 60_000)
    expect(p.fraction()).toBeCloseTo(slot + slot * 0.95)
  })

  it('never goes back, and gives the ranking pass the last 10%', () => {
    const c = clock()
    const p = createClipFindingProgress(c.now)
    const seen: number[] = []
    p.update({ stage: 'candidates', done: 0, total: 2 })
    for (const [ms, event] of [
      [5_000, { stage: 'candidates', done: 1, total: 2 }],
      [40_000, { stage: 'candidates', done: 2, total: 2 }],
      [0, { stage: 'ranking', done: 0, total: 1 }],
      [3_000, { stage: 'ranking', done: 1, total: 1 }],
    ] as const) {
      for (let i = 0; i < 4; i++) {
        c.advance(ms / 4)
        seen.push(p.fraction())
      }
      p.update(event)
      seen.push(p.fraction())
    }
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]!)
    expect(seen.at(-1)).toBe(1)
    expect(seen).toContain(0.9)
  })
})
