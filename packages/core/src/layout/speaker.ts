/**
 * Cautious, video-only active-speaker detection (D-014): mouth movement (the standard
 * deviation of MediaPipe's `jawOpen` over a short window) during speech, compared with
 * each face's own quiet baseline. A face "leads" only when it moves clearly more than
 * every other face, both normalized and raw; a stretch becomes a speaker turn only
 * when the lead holds for `minTurn` seconds. Anything else is "unclear", and the
 * planner uses a safe layout there.
 */
import type { Range } from '../time'
import { quantile, type Seat } from './seats'
import type { PlannerOptions } from './types'

export interface SeatTurn {
  start: number
  end: number
  seat: number
}

export interface ActivitySample {
  t: number
  /** Raw jawOpen std per seat (null = no signal at this time). */
  act: (number | null)[]
  /** The clear leader at this time, if any. */
  leader: number | null
  speech: boolean
}

export interface SpeakerDetection {
  turns: SeatTurn[]
  /** Each seat's quiet baseline (raw jawOpen std). */
  baselines: number[]
  /** Share of speech samples with a clear leader (0–1). */
  clearShare: number
  samples: ActivitySample[]
}

/** True when `t` falls inside one of the (sorted) ranges. Missing ranges = always. */
export function inRanges(ranges: readonly Range[] | undefined, t: number): boolean {
  if (!ranges) return true
  let lo = 0
  let hi = ranges.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const r = ranges[mid]!
    if (t < r[0]) hi = mid - 1
    else if (t >= r[1]) lo = mid + 1
    else return true
  }
  return false
}

function std(values: readonly number[]): number {
  const n = values.length
  if (n === 0) return 0
  let m = 0
  for (const v of values) m += v
  m /= n
  let s = 0
  for (const v of values) s += (v - m) * (v - m)
  return Math.sqrt(s / n)
}

/** Median spacing of sorted times (the sampling period). */
function period(times: readonly number[]): number {
  const d: number[] = []
  for (let i = 1; i < times.length; i++) d.push(times[i]! - times[i - 1]!)
  if (d.length === 0) return 0.1
  d.sort((a, b) => a - b)
  return Math.max(1e-3, d[d.length >> 1]!)
}

/**
 * Windowed jawOpen std for one seat at each grid time. Two pointers over the sorted
 * observations keep it linear.
 */
function seatActivity(
  seat: Seat,
  grid: readonly number[],
  window: number,
  minCount: number,
): (number | null)[] {
  const obs = seat.obs.filter((o) => o.jawOpen !== undefined)
  const out: (number | null)[] = []
  let lo = 0
  let hi = 0
  for (const t of grid) {
    while (lo < obs.length && obs[lo]!.t < t - window / 2) lo++
    if (hi < lo) hi = lo
    while (hi < obs.length && obs[hi]!.t <= t + window / 2) hi++
    if (hi - lo < minCount) {
      out.push(null)
      continue
    }
    out.push(std(obs.slice(lo, hi).map((o) => o.jawOpen!)))
  }
  return out
}

export function detectSpeakers(
  seats: readonly Seat[],
  grid: readonly number[],
  speech: readonly Range[] | undefined,
  o: PlannerOptions,
): SpeakerDetection {
  const dt = period(grid)
  const minCount = Math.max(3, Math.floor((o.activityWindow / dt) * 0.5))
  const acts = seats.map((s) =>
    s.h >= o.minSpeakerFaceHeight
      ? seatActivity(s, grid, o.activityWindow, minCount)
      : grid.map(() => null),
  )
  const isSpeech = grid.map((t) => inRanges(speech, t))
  // A face's quiet level: a low quantile of its own activity. Capped below the talking
  // threshold, because a face that talks through the whole shot has no quiet moments.
  const baselines = acts.map((a) => {
    const vals = a.filter((v, i): v is number => v !== null && isSpeech[i]!)
    const q = vals.length ? quantile(vals, 0.1) : o.baselineFloor
    return Math.min(0.75 * o.minActivity, Math.max(o.baselineFloor, q))
  })

  const samples: ActivitySample[] = grid.map((t, i) => {
    const act = acts.map((a) => a[i] ?? null)
    let leader: number | null = null
    if (isSpeech[i]) {
      // Rank by activity relative to each face's own baseline.
      const ranked = act
        .map((v, s) => ({ s, v, n: v === null ? -1 : v / baselines[s]! }))
        .sort((a, b) => b.n - a.n)
      const first = ranked[0]
      const second = ranked[1]
      if (first && first.v !== null && first.v >= o.minActivity) {
        // Every other face must have a signal too: a face we can't read could be talking.
        const othersKnown = ranked.slice(1).every((r) => r.v !== null)
        const nLead = !second || first.n >= o.leadRatio * Math.max(second.n, 1)
        const rawLead = !second || second.v === null || first.v >= 1.5 * second.v
        if (othersKnown && nLead && rawLead) leader = first.s
      }
    }
    return { t, act, leader, speech: isSpeech[i]! }
  })

  const speechSamples = samples.filter((s) => s.speech)
  const clearShare = speechSamples.length
    ? speechSamples.filter((s) => s.leader !== null).length / speechSamples.length
    : 0

  return { turns: leaderRuns(samples, dt, o), baselines, clearShare, samples }
}

/**
 * Groups samples into runs of one leader. Holes up to half a second (silences between
 * words, a missed frame) don't break a run; runs shorter than `minTurn` are dropped.
 */
export function leaderRuns(
  samples: readonly Pick<ActivitySample, 't' | 'leader'>[],
  dt: number,
  o: Pick<PlannerOptions, 'minTurn'>,
): SeatTurn[] {
  const hole = 0.5
  const runs: SeatTurn[] = []
  let cur: SeatTurn | null = null
  for (const s of samples) {
    if (s.leader === null) {
      if (cur && s.t - cur.end > hole) {
        runs.push(cur)
        cur = null
      }
      continue
    }
    if (cur && cur.seat === s.leader && s.t - cur.end <= hole + dt) {
      cur.end = s.t + dt
      continue
    }
    if (cur) runs.push(cur)
    cur = { start: s.t, end: s.t + dt, seat: s.leader }
  }
  if (cur) runs.push(cur)
  return runs.filter((r) => r.end - r.start >= o.minTurn)
}
