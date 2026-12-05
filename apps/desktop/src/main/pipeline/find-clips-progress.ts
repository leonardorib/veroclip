/**
 * Clip-finding progress that moves during a model call, not only between calls.
 *
 * The clip finder reports once per transcript window. A local model on a modest laptop
 * takes minutes per window, so the bar would sit still and look stuck. Between reports
 * this creeps through the current call's share of the bar, timed by the windows so far:
 * linearly to 95% of the share at their average time, then it waits. Before any window
 * has finished there's no average yet, so it creeps toward the share's end more and more
 * slowly. It never passes a share's end before the finder reports it, and never goes
 * back.
 *
 * Windows fill 0–90% of the bar and the ranking pass 90–100%.
 */
import type { FindProgress } from '@veroclip/clip-finder'

const WINDOWS_SHARE = 0.9
/** How far into its share a call may creep before the finder confirms it. */
const HOLD = 0.95
/** Before any timing is known: about 63% of the share after a minute, 86% after two. */
const FIRST_CALL_TAU_MS = 60_000

export interface ClipFindingProgress {
  /** Every progress event from the clip finder. */
  update(event: FindProgress): void
  /** Where the bar is now, 0–1. */
  fraction(): number
}

export function createClipFindingProgress(now: () => number = Date.now): ClipFindingProgress {
  let stage: FindProgress['stage'] = 'candidates'
  let done = 0
  let total = 1
  let callStart = now()
  let finishedWindows = 0
  let windowTime = 0
  let last = 0

  const share = (start: number, end: number): number => {
    const elapsed = now() - callStart
    const average = finishedWindows > 0 ? windowTime / finishedWindows : 0
    const part =
      average > 0
        ? Math.min(HOLD, elapsed / average)
        : HOLD * (1 - Math.exp(-elapsed / FIRST_CALL_TAU_MS))
    return start + (end - start) * part
  }

  return {
    update(event) {
      const t = now()
      if (event.stage === 'candidates' && stage === 'candidates' && event.done > done) {
        finishedWindows += event.done - done
        windowTime += t - callStart
      }
      stage = event.stage
      done = event.done
      total = Math.max(1, event.total)
      callStart = t
    },
    fraction() {
      let f: number
      if (stage === 'ranking') {
        f = done >= total ? 1 : share(WINDOWS_SHARE, 1)
      } else if (done >= total) {
        f = WINDOWS_SHARE
      } else {
        const width = WINDOWS_SHARE / total
        f = share(done * width, (done + 1) * width)
      }
      last = Math.max(last, f)
      return last
    },
  }
}
