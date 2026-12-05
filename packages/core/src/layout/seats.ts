/**
 * Simple face identity within one camera shot: "seats". Podcast guests sit still, so a
 * face's horizontal position identifies it within a shot (research/diarization.md).
 * Face centers are clustered by x; each frame's faces are then assigned to the nearest
 * seat.
 */
import type { Face, FaceFrame } from '../models'

export interface SeatObservation {
  t: number
  cx: number
  cy: number
  w: number
  h: number
  jawOpen?: number
  yaw?: number
}

export interface Seat {
  /** Index within the shot, left to right. */
  index: number
  /** Medians over the shot. */
  cx: number
  cy: number
  w: number
  h: number
  /** Median |yaw| in degrees (0 when unknown). */
  absYaw: number
  /** Share of the shot's frames where this seat has a face (0–1). */
  presence: number
  /**
   * How much the face's size varies (median absolute deviation of the height ÷ the
   * median height). Seated people stay steady (≤ 0.08 measured); faces on a screen or
   * poster behind them change as the pictures change (0.12–0.44).
   */
  sizeSpread: number
  /** One observation per frame at most, sorted by time. */
  obs: SeatObservation[]
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2
}

export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return Number.NaN
  const s = [...values].sort((a, b) => a - b)
  const pos = Math.min(s.length - 1, Math.max(0, q * (s.length - 1)))
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo)
}

function observe(t: number, f: Face): SeatObservation {
  const o: SeatObservation = { t, cx: f.x + f.w / 2, cy: f.y + f.h / 2, w: f.w, h: f.h }
  if (f.jawOpen !== undefined) o.jawOpen = f.jawOpen
  if (f.yaw !== undefined) o.yaw = f.yaw
  return o
}

/**
 * Neighboring clusters that (almost) never appear in the same frame are one person who
 * moved, not two people: merges them in place.
 */
function mergeNeverTogether(clusters: SeatObservation[][]): void {
  for (let i = 0; i + 1 < clusters.length; ) {
    const a = new Set(clusters[i]!.map((o) => o.t))
    const b = new Set(clusters[i + 1]!.map((o) => o.t))
    let both = 0
    for (const t of a) if (b.has(t)) both++
    if (both <= 0.05 * Math.min(a.size, b.size)) {
      clusters.splice(i, 2, [...clusters[i]!, ...clusters[i + 1]!])
    } else {
      i++
    }
  }
}

/**
 * Finds the seats in a shot's frames. Faces shorter than `minFaceHeight` are ignored.
 * Seats are sorted left to right; `presence` lets the caller drop rare ones (noise).
 */
export function findSeats(frames: readonly FaceFrame[], minFaceHeight: number): Seat[] {
  const points: SeatObservation[] = []
  for (const fr of frames) {
    for (const f of fr.faces) if (f.h >= minFaceHeight) points.push(observe(fr.t, f))
  }
  if (points.length === 0 || frames.length === 0) return []
  points.sort((a, b) => a.cx - b.cx)

  // Single-linkage on x with a gap relative to face size: two different people sit at
  // least about a face width apart; one person's jitter is a fraction of that.
  const clusters: SeatObservation[][] = []
  let current: SeatObservation[] = []
  let currentW = 0
  for (const p of points) {
    const last = current[current.length - 1]
    if (last && p.cx - last.cx > 0.5 * Math.max(currentW, p.w)) {
      clusters.push(current)
      current = []
    }
    current.push(p)
    currentW = current.length === 1 ? p.w : currentW + (p.w - currentW) / current.length
  }
  if (current.length) clusters.push(current)
  mergeNeverTogether(clusters)

  const centers = clusters.map((c) => median(c.map((o) => o.cx)))
  // One observation per seat per frame: the face closest to the seat's center.
  const perSeat: Map<number, SeatObservation>[] = clusters.map(() => new Map())
  for (const fr of frames) {
    for (const f of fr.faces) {
      if (f.h < minFaceHeight) continue
      const o = observe(fr.t, f)
      let best = 0
      for (let i = 1; i < centers.length; i++) {
        if (Math.abs(centers[i]! - o.cx) < Math.abs(centers[best]! - o.cx)) best = i
      }
      const prev = perSeat[best]!.get(fr.t)
      if (!prev || Math.abs(o.cx - centers[best]!) < Math.abs(prev.cx - centers[best]!)) {
        perSeat[best]!.set(fr.t, o)
      }
    }
  }

  return perSeat
    .map((m, i) => {
      const obs = [...m.values()].sort((a, b) => a.t - b.t)
      const h = median(obs.map((o) => o.h))
      return {
        index: i,
        cx: median(obs.map((o) => o.cx)),
        cy: median(obs.map((o) => o.cy)),
        w: median(obs.map((o) => o.w)),
        h,
        sizeSpread: h > 0 ? median(obs.map((o) => Math.abs(o.h - h))) / h : 0,
        absYaw: median(obs.map((o) => Math.abs(o.yaw ?? 0))),
        presence: obs.length / frames.length,
        obs,
      }
    })
    .filter((s) => s.obs.length > 0)
    .sort((a, b) => a.cx - b.cx)
    .map((s, i) => ({ ...s, index: i }))
}
