import { describe, expect, it } from 'vitest'
import { chunkLines, estimateLinesTokens } from '../src/chunking'
import { estimateTokens, formatLine } from '../src/lines'
import { makeLines } from './helpers'

describe('chunkLines', () => {
  // 400 lines of about 4 s each: about 27 minutes.
  const lines = makeLines(400)
  const total = estimateLinesTokens(lines)

  it('keeps a transcript that fits in one window', () => {
    expect(chunkLines(lines, { maxTokens: total + 10 })).toEqual([{ first: 0, last: 399 }])
  })

  it('returns nothing for no lines', () => {
    expect(chunkLines([], { maxTokens: 1000 })).toEqual([])
  })

  it('splits long transcripts into windows within the budget that cover everything', () => {
    const maxTokens = Math.ceil(total / 4)
    const chunks = chunkLines(lines, { maxTokens, overlapSeconds: 100 })
    expect(chunks.length).toBeGreaterThanOrEqual(4)
    expect(chunks[0]!.first).toBe(0)
    expect(chunks[chunks.length - 1]!.last).toBe(399)
    for (const c of chunks) {
      const cost = lines
        .slice(c.first, c.last + 1)
        .reduce((a, l) => a + estimateTokens(formatLine(l)) + 1, 0)
      expect(cost).toBeLessThanOrEqual(maxTokens)
    }
    for (let i = 1; i < chunks.length; i++) {
      const prev = chunks[i - 1]!
      const cur = chunks[i]!
      expect(cur.first).toBeGreaterThan(prev.first)
      // Overlap of at least 100 s, so a 90 s clip at a boundary fits in one window.
      expect(lines[prev.last]!.end - lines[cur.first]!.start).toBeGreaterThanOrEqual(100 - 5)
    }
  })

  it('balances window sizes so the last one is not a sliver', () => {
    const maxTokens = Math.ceil(total / 2.2)
    const chunks = chunkLines(lines, { maxTokens, overlapSeconds: 60 })
    const sizes = chunks.map((c) => c.last - c.first + 1)
    expect(Math.min(...sizes) / Math.max(...sizes)).toBeGreaterThan(0.7)
  })

  it('terminates with tiny budgets', () => {
    const chunks = chunkLines(lines, { maxTokens: 5, overlapSeconds: 100 })
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks[chunks.length - 1]!.last).toBe(399)
  })
})
