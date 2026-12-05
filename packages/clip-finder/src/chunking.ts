/**
 * Long videos (PLAN.md §4 step 4): the transcript is cut into overlapping windows that
 * fit a token budget. Each window gets a candidate pass; the finalists then get one
 * ranking pass.
 *
 * Windows overlap by at least the longest allowed clip, so a clip that straddles a
 * boundary still fits entirely inside one window. Chunk sizes are balanced, so the last
 * window isn't a sliver.
 */
import { estimateTokens, formatLine, type TranscriptLine } from './lines'

export interface Chunk {
  /** Position of the first and last line (inclusive) in the transcript. */
  first: number
  last: number
}

export interface ChunkOptions {
  /** Transcript tokens allowed per window (estimated). */
  maxTokens: number
  /** Seconds of overlap between consecutive windows (default 100). */
  overlapSeconds?: number
  /** Digits used for line numbers (affects the token estimate slightly). */
  width?: number
}

function lineCosts(lines: readonly TranscriptLine[], width: number): number[] {
  return lines.map((l) => estimateTokens(formatLine(l, width)) + 1)
}

function greedy(
  lines: readonly TranscriptLine[],
  costs: readonly number[],
  budget: number,
  overlapSeconds: number,
): Chunk[] {
  const n = lines.length
  const chunks: Chunk[] = []
  let first = 0
  while (first < n) {
    let last = first
    let used = costs[first]!
    while (last + 1 < n && used + costs[last + 1]! <= budget) {
      last++
      used += costs[last]!
    }
    chunks.push({ first, last })
    if (last >= n - 1) break
    // Next window starts `overlapSeconds` before this one ends, but always moves forward
    // by at least half the window so tiny budgets still terminate quickly.
    const overlapFrom = lines[last]!.end - overlapSeconds
    let next = last + 1
    while (next - 1 > first && lines[next - 1]!.start >= overlapFrom) next--
    const minNext = first + Math.max(1, Math.ceil((last - first + 1) / 2))
    first = Math.max(next, minNext)
  }
  return chunks
}

/** Splits lines into overlapping windows that each fit `maxTokens`. */
export function chunkLines(lines: readonly TranscriptLine[], options: ChunkOptions): Chunk[] {
  if (lines.length === 0) return []
  const width = options.width ?? 4
  const overlap = options.overlapSeconds ?? 100
  const costs = lineCosts(lines, width)
  const maxTokens = Math.max(1, Math.floor(options.maxTokens))
  const base = greedy(lines, costs, maxTokens, overlap)
  if (base.length <= 1) return base
  // Balance: the smallest budget that still needs the same number of windows.
  let lo = Math.max(...costs)
  let hi = maxTokens
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (greedy(lines, costs, mid, overlap).length <= base.length) hi = mid
    else lo = mid + 1
  }
  return greedy(lines, costs, hi, overlap)
}

/** Estimated transcript tokens of all lines (to decide whether to chunk at all). */
export function estimateLinesTokens(lines: readonly TranscriptLine[], width = 4): number {
  return lineCosts(lines, width).reduce((a, b) => a + b, 0)
}
