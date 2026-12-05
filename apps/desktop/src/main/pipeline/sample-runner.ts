/**
 * DEVELOPMENT AND TESTS ONLY: a clip-finder runner that calls no AI. It picks evenly
 * spaced stretches of the transcript so the whole pipeline (and the UI end-to-end test)
 * can run offline without API keys. Never offered in the app's settings.
 */
import type { ClipFinderRunner, FindRequest, FindResult, LineClip } from '@veroclip/clip-finder'

export const SAMPLE_PROVIDER = 'offline-sample'

export function createSampleRunner(): ClipFinderRunner {
  return {
    info: { provider: SAMPLE_PROVIDER, model: 'evenly-spaced', promptVersion: 'none' },
    async find(request: FindRequest): Promise<FindResult> {
      const { lines } = request
      const clips: LineClip[] = []
      const target = Math.min(request.maxClips ?? 5, 8)
      const minLen = request.minDuration ?? 15
      const maxLen = Math.min(request.maxDuration ?? 90, 45)
      if (lines.length) {
        const step = Math.max(1, Math.floor(lines.length / (target + 1)))
        for (let k = 1; k <= target; k++) {
          const startIdx = Math.min(lines.length - 1, k * step)
          const first = lines[startIdx]!
          let endIdx = startIdx
          while (endIdx + 1 < lines.length && lines[endIdx + 1]!.end - first.start <= maxLen)
            endIdx++
          if (lines[endIdx]!.end - first.start < minLen) continue
          const words = first.text.split(/\s+/).slice(0, 8).join(' ')
          clips.push({
            startLine: first.index,
            endLine: lines[endIdx]!.index,
            score: Math.max(40, 92 - k * 7),
            title: words || `Clip ${k}`,
            hook: first.text.slice(0, 120),
            reason: 'Offline sample (no AI): evenly spaced for testing.',
            keywords: [],
          })
        }
      }
      return {
        clips,
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          cachedInputTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
        },
        calls: 0,
        chunks: 1,
        ranked: false,
        promptVersion: 'none',
      }
    },
  }
}
