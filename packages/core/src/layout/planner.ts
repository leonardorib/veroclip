/**
 * The layout planner (PLAN.md §5, D-014). Vertical cropping as editing decisions, not
 * continuous tracking: each clip is split into segments at camera cuts (and, with
 * focus = speaker, at clear speaker turns); each segment gets one layout and one still
 * crop position (the median face position), the way a human editor would choose.
 *
 * Per shot:
 * - no faces → fit;
 * - one face → crop on it;
 * - one clearly dominant face (others small, at the edge or in profile) → crop on it;
 * - faces that fit in one window → one crop containing them;
 * - faces far apart → the active speaker when the signal is clear (focus = speaker),
 *   otherwise split screen (two people) or fit (three or more).
 *
 * Pure and platform-neutral. All times are source seconds; coordinates are 0–1.
 */
import { OUTPUT_SIZES } from '../crop'
import type { ClipLayout, FaceFrame, LayoutKind, LayoutSegment } from '../models'
import { normalizeRanges, type Range } from '../time'
import { findSeats, median, type Seat } from './seats'
import { detectSpeakers, type SeatTurn, type SpeakerDetection } from './speaker'
import { DEFAULT_PLANNER_OPTIONS, type PlannerInput, type PlannerOptions } from './types'

type Crop = { cx: number; cy: number; zoom?: number }

/** What the planner decided for one shot (for review tools and tests). */
export type ShotDecision =
  | 'no-faces'
  | 'one-face'
  | 'dominant'
  | 'together'
  | 'apart'
  | 'apart-speaker'
  | 'group'

export interface PlannedShot {
  start: number
  end: number
  shot: number
  decision: ShotDecision
  seats: Pick<Seat, 'cx' | 'cy' | 'w' | 'h' | 'presence' | 'absYaw' | 'sizeSpread'>[]
  speaker?: Pick<SpeakerDetection, 'turns' | 'baselines' | 'clearShare'>
}

export interface LayoutPlan {
  layout: ClipLayout
  shots: PlannedShot[]
}

interface Ctx {
  o: PlannerOptions
  input: PlannerInput
  /** Normalized width of a single crop window at zoom 1. */
  windowW: number
  /** Normalized height of a split panel window at zoom 1. */
  panelH: number
  speech: Range[] | undefined
}

const r4 = (n: number) => Math.round(n * 10000) / 10000
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

/** Normalized window size (fraction of source width and height) for a target aspect. */
export function windowSize(
  source: { width: number; height: number },
  targetAspect: number,
): { w: number; h: number } {
  const srcAspect = source.width / source.height
  return srcAspect >= targetAspect
    ? { w: targetAspect / srcAspect, h: 1 }
    : { w: 1, h: srcAspect / targetAspect }
}

export function planLayout(input: PlannerInput): ClipLayout {
  return planLayoutDetailed(input).layout
}

export function planLayoutDetailed(input: PlannerInput): LayoutPlan {
  const o: PlannerOptions = { ...DEFAULT_PLANNER_OPTIONS, ...input.options }
  const out = OUTPUT_SIZES[input.aspect]
  const ctx: Ctx = {
    o,
    input,
    windowW: windowSize(input.source, out.width / out.height).w,
    panelH: windowSize(input.source, out.width / (out.height / 2)).h,
    speech: input.speech ? normalizeRanges(input.speech) : undefined,
  }
  const cuts = [...input.cuts].sort((a, b) => a - b)
  const frames = [...input.faces].sort((a, b) => a.t - b.t)
  const segments: LayoutSegment[] = []
  const shots: PlannedShot[] = []

  for (const [a, b] of normalizeRanges(input.ranges)) {
    const bounds = [a]
    for (const c of cuts) if (c > a + o.minShot && c < b - o.minShot) bounds.push(c)
    bounds.push(b)
    for (let i = 0; i + 1 < bounds.length; i++) {
      const s = bounds[i]!
      const e = bounds[i + 1]!
      const shot = cuts.filter((c) => c <= s + 1e-6).length
      let inShot = framesIn(frames, s + o.cutGuard, e - o.cutGuard)
      if (inShot.length === 0) inShot = framesIn(frames, s, e)
      const planned = planShot(ctx, s, e, shot, inShot)
      shots.push(planned.info)
      segments.push(...planned.segments)
    }
  }

  return {
    layout: {
      aspect: input.aspect,
      focus: input.focus,
      allowed: [...input.allowed],
      segments: mergeEqual(segments),
    },
    shots,
  }
}

function framesIn(frames: readonly FaceFrame[], s: number, e: number): FaceFrame[] {
  return frames.filter((f) => f.t >= s && f.t < e)
}

function planShot(
  ctx: Ctx,
  s: number,
  e: number,
  shot: number,
  frames: FaceFrame[],
): { segments: LayoutSegment[]; info: PlannedShot } {
  const { o } = ctx
  // Re-index after dropping rare seats: speaker turns refer to positions in `people`.
  const people = dropOverlays(
    o,
    findSeats(frames, o.minFaceHeight).filter((x) => x.presence >= o.minPresence),
  ).map((x, i) => ({ ...x, index: i }))
  const info: PlannedShot = {
    start: s,
    end: e,
    shot,
    decision: 'no-faces',
    seats: people.map(({ cx, cy, w, h, presence, absYaw, sizeSpread }) => ({
      cx,
      cy,
      w,
      h,
      presence,
      absYaw,
      sizeSpread,
    })),
  }
  const done = (decision: ShotDecision, segments: LayoutSegment[]) => {
    info.decision = decision
    return { segments: segments.map((g) => allowedOrFallback(ctx, g, people)), info }
  }

  if (people.length === 0) return done('no-faces', [segment(s, e, shot, 'fit', [])])
  if (people.length === 1) return done('one-face', singleOnSeat(ctx, s, e, shot, people[0]!))
  const dominant = dominantSeat(ctx, people)
  if (dominant) return done('dominant', singleOnSeat(ctx, s, e, shot, dominant))
  const together = fitTogether(ctx, people)
  if (together) return done('together', [segment(s, e, shot, 'single', [together])])

  const safe = safeSegment(ctx, s, e, shot, people)
  // Speaker cuts only between exactly two people seen through most of the shot: with
  // more faces, or a face that comes and goes (a screen in the background showing ads),
  // the signal is too easy to misread.
  if (
    ctx.input.focus !== 'speaker' ||
    people.length !== 2 ||
    people.some((p) => p.presence < o.minSpeakerPresence)
  ) {
    return done(people.length > 2 ? 'group' : 'apart', [safe])
  }

  let turns: SeatTurn[]
  if (ctx.input.turns) {
    turns = turnsFromInput(ctx, people, s, e)
  } else {
    const grid = frames.map((f) => f.t)
    const det = detectSpeakers(people, grid, ctx.speech, o)
    info.speaker = { turns: det.turns, baselines: det.baselines, clearShare: det.clearShare }
    turns = det.turns
  }
  if (turns.length === 0) return done(people.length > 2 ? 'group' : 'apart', [safe])
  return done('apart-speaker', speakerTimeline(ctx, s, e, shot, people, turns))
}

// ─── Shot classification ──────────────────────────────────────────────────────

/**
 * Faces that aren't people at the table: low in the frame while others sit higher (ads,
 * lower thirds), or changing size all the time (a screen or poster in the background).
 */
function dropOverlays(o: PlannerOptions, seats: Seat[]): Seat[] {
  let out = seats
  if (out.some((x) => x.cy < o.overlayZone - 0.1)) out = out.filter((x) => x.cy <= o.overlayZone)
  // Faces whose size keeps changing are pictures on a screen or poster, not people,
  // when there is a steady face (someone actually sitting there) in the shot.
  const steady = (x: Seat) => x.obs.length < 10 || x.sizeSpread <= o.maxSizeSpread
  if (out.some(steady)) out = out.filter(steady)
  return out
}

/** Head yaw from landmarks is only meaningful on faces big enough to read. */
function inProfile(o: PlannerOptions, x: Seat): boolean {
  return x.h >= o.minYawFaceHeight && x.absYaw >= o.profileYaw
}

/** One face clearly dominates when every other one is much smaller, at the edge or in profile. */
function dominantSeat(ctx: Ctx, people: readonly Seat[]): Seat | null {
  const { o } = ctx
  const area = (x: Seat) => x.w * x.h
  const minor = (x: Seat, main: Seat) =>
    area(main) >= o.dominantArea * area(x) ||
    x.cx < o.edgeMargin ||
    x.cx > 1 - o.edgeMargin ||
    (inProfile(o, x) && !inProfile(o, main))
  const candidates = [...people].sort((a, b) => area(b) - area(a))
  for (const main of candidates) {
    // A dominant face is there most of the time (not a picture flashing on a screen).
    if (main.presence < 0.5 || inProfile(o, main)) continue
    if (main.cx < o.edgeMargin || main.cx > 1 - o.edgeMargin) continue
    if (people.every((x) => x === main || minor(x, main))) return main
  }
  return null
}

/** One crop containing every face, when they fit in one window (with some margin). */
function fitTogether(ctx: Ctx, people: readonly Seat[]): Crop | null {
  const left = Math.min(...people.map((p) => p.cx - p.w / 2 - ctx.o.fitMargin * p.w))
  const right = Math.max(...people.map((p) => p.cx + p.w / 2 + ctx.o.fitMargin * p.w))
  if (right - left > ctx.windowW) return null
  const cy = median(people.map((p) => p.cy))
  return { cx: (left + right) / 2, cy: cy + 0.08 }
}

// ─── Segments ─────────────────────────────────────────────────────────────────

function segment(
  start: number,
  end: number,
  shot: number,
  layout: LayoutKind,
  crops: Crop[],
): LayoutSegment {
  return {
    start: r4(start),
    end: r4(end),
    layout,
    crops: crops.map((c) => {
      const out: Crop = { cx: r4(clamp(c.cx, 0, 1)), cy: r4(clamp(c.cy, 0, 1)) }
      if (c.zoom !== undefined && c.zoom > 1.0001) out.zoom = r4(clamp(c.zoom, 1, 4))
      return out
    }),
    source: 'auto',
    shot,
  }
}

function seatCrop(seat: Seat, s: number, e: number): Crop {
  const obs = seat.obs.filter((x) => x.t >= s && x.t < e)
  const use = obs.length ? obs : seat.obs
  return { cx: median(use.map((x) => x.cx)), cy: median(use.map((x) => x.cy)) + 0.08 }
}

/**
 * Single crops on one seat, still within the segment. When the face leaves the central
 * dead zone for a sustained second (the person leaned or moved), the crop re-frames
 * there; a new position within the dead zone of the previous one reuses it.
 */
function singleOnSeat(ctx: Ctx, s: number, e: number, shot: number, seat: Seat): LayoutSegment[] {
  const dz = ctx.o.deadZone * ctx.windowW
  const obs = seat.obs.filter((x) => x.t >= s && x.t < e)
  const bounds = [s]
  if (obs.length > 0) {
    let anchor = median(obs.filter((x) => x.t < obs[0]!.t + 1).map((x) => x.cx))
    let outsideSince: number | null = null
    for (const x of obs) {
      if (Math.abs(x.cx - anchor) <= dz) {
        outsideSince = null
        continue
      }
      outsideSince ??= x.t
      const pieceStart = bounds[bounds.length - 1]!
      if (
        x.t - outsideSince >= 1 &&
        outsideSince - pieceStart >= ctx.o.minTurn &&
        e - outsideSince >= ctx.o.minTurn
      ) {
        bounds.push(outsideSince)
        const since = outsideSince
        anchor = median(obs.filter((y) => y.t >= since && y.t < since + 1).map((y) => y.cx))
        outsideSince = null
      }
    }
  }
  bounds.push(e)
  const out: LayoutSegment[] = []
  let prev: Crop | null = null
  for (let i = 0; i + 1 < bounds.length; i++) {
    let crop = seatCrop(seat, bounds[i]!, bounds[i + 1]!)
    if (prev && Math.abs(crop.cx - prev.cx) <= dz) crop = prev
    prev = crop
    out.push(segment(bounds[i]!, bounds[i + 1]!, shot, 'single', [crop]))
  }
  return out
}

function panelCrop(ctx: Ctx, seat: Seat, s: number, e: number): Crop {
  const base = seatCrop(seat, s, e)
  const obs = seat.obs.filter((x) => x.t >= s && x.t < e)
  const h = obs.length ? median(obs.map((x) => x.h)) : seat.h
  const zoom = clamp(
    (ctx.o.splitFaceHeight * ctx.panelH) / Math.max(h, 1e-3),
    1,
    ctx.o.maxSplitZoom,
  )
  return { cx: base.cx, cy: base.cy - 0.08 + 0.08 / zoom, zoom }
}

/** The safe layout for faces far apart: split screen for two, fit for a group. */
function safeSegment(
  ctx: Ctx,
  s: number,
  e: number,
  shot: number,
  people: readonly Seat[],
): LayoutSegment {
  if (people.length > 2 && ctx.input.allowed.includes('fit')) return segment(s, e, shot, 'fit', [])
  const two = [...people]
    .sort((a, b) => b.w * b.h - a.w * a.h)
    .slice(0, 2)
    .sort((a, b) => a.cx - b.cx)
  return segment(
    s,
    e,
    shot,
    'split',
    two.map((p) => panelCrop(ctx, p, s, e)),
  )
}

/** Maps turns from another source (diarization) to this shot's seats by position. */
function turnsFromInput(ctx: Ctx, people: readonly Seat[], s: number, e: number): SeatTurn[] {
  const out: SeatTurn[] = []
  for (const t of ctx.input.turns ?? []) {
    const start = Math.max(s, t.start)
    const end = Math.min(e, t.end)
    if (end - start < ctx.o.minTurn) continue
    let best: Seat | null = null
    for (const p of people) {
      if (Math.abs(p.cx - t.cx) > ctx.windowW / 2) continue
      if (!best || Math.abs(p.cx - t.cx) < Math.abs(best.cx - t.cx)) best = p
    }
    if (best) out.push({ start, end, seat: best.index })
  }
  return out.sort((a, b) => a.start - b.start)
}

/** Where a speaker cut lands: the speech start nearest the turn start, a bit before it. */
function snapToSpeech(ctx: Ctx, t: number, lo: number, hi: number): number {
  let best = t
  if (ctx.speech) {
    let bestD = ctx.o.speechSnap
    for (const [rs] of ctx.speech) {
      const d = Math.abs(rs - t)
      if (d <= bestD) {
        bestD = d
        best = rs - 0.1
      }
    }
  }
  return clamp(best, lo, hi)
}

/**
 * Builds a shot's timeline from clear speaker turns: speaker crops during turns, the
 * safe layout in between. Short unclear gaps between turns are bridged (the cut lands
 * where the next speaker starts); a segment never gets shorter than `minTurn` except
 * at a camera cut.
 */
function speakerTimeline(
  ctx: Ctx,
  s: number,
  e: number,
  shot: number,
  people: readonly Seat[],
  rawTurns: readonly SeatTurn[],
): LayoutSegment[] {
  const { o } = ctx
  const turns: SeatTurn[] = []
  for (const t of rawTurns) {
    const last = turns[turns.length - 1]
    if (last && last.seat === t.seat && t.start - last.end <= 2 * o.bridgeGap) {
      last.end = Math.max(last.end, t.end)
    } else {
      turns.push({ ...t })
    }
  }
  for (let i = 0; i + 1 < turns.length; i++) {
    const a = turns[i]!
    const b = turns[i + 1]!
    if (b.start - a.end <= o.bridgeGap) {
      const cut = snapToSpeech(ctx, b.start, a.start + o.minTurn / 2, b.end - o.minTurn / 2)
      a.end = cut
      b.start = cut
    }
  }
  const first = turns[0]!
  const last = turns[turns.length - 1]!
  if (first.start - s < o.minTurn) first.start = s
  if (e - last.end < o.minTurn) last.end = e

  // Speaker pieces and the gaps between them, as [start, end, seat | null].
  const pieces: [number, number, number | null][] = []
  let cursor = s
  for (const t of turns) {
    if (t.start > cursor) pieces.push([cursor, t.start, null])
    pieces.push([t.start, t.end, t.seat])
    cursor = t.end
  }
  if (cursor < e) pieces.push([cursor, e, null])

  // An unclear gap too short to stand alone joins its neighbors: the same speaker on
  // both sides keeps the floor; otherwise the earlier speaker holds until the next one.
  const merged: [number, number, number | null][] = []
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i]!
    const prev = merged[merged.length - 1]
    const next = pieces[i + 1]
    if (p[2] === null && p[1] - p[0] < o.minTurn) {
      if (prev) {
        prev[1] = p[1]
        if (next && next[2] === prev[2]) {
          prev[1] = next[1]
          i++
        }
        continue
      }
      if (next) {
        next[0] = p[0]
        continue
      }
    }
    if (prev && prev[2] === p[2]) prev[1] = p[1]
    else merged.push([...p])
  }

  const bySeat = new Map(people.map((p) => [p.index, p]))
  return merged.map(([a, b, seat]) => {
    const p = seat === null ? undefined : bySeat.get(seat)
    if (!p) return safeSegment(ctx, a, b, shot, people)
    return segment(a, b, shot, 'single', [seatCrop(p, a, b)])
  })
}

/** Makes a segment use only allowed layouts. */
function allowedOrFallback(ctx: Ctx, g: LayoutSegment, people: readonly Seat[]): LayoutSegment {
  const allowed = ctx.input.allowed
  if (allowed.includes(g.layout)) return g
  const byArea = [...people].sort((a, b) => b.w * b.h - a.w * a.h)
  const main = byArea.find((p) => !inProfile(ctx.o, p)) ?? byArea[0]
  const single = (): LayoutSegment =>
    segment(g.start, g.end, g.shot ?? 0, 'single', [
      main ? seatCrop(main, g.start, g.end) : { cx: 0.5, cy: 0.5 },
    ])
  if (g.layout === 'split') {
    if (allowed.includes('single')) return single()
    return segment(g.start, g.end, g.shot ?? 0, 'fit', [])
  }
  if (g.layout === 'single') {
    if (people.length >= 2 && allowed.includes('split')) {
      return safeSegment(ctx, g.start, g.end, g.shot ?? 0, people.slice(0, 2))
    }
    if (allowed.includes('fit')) return segment(g.start, g.end, g.shot ?? 0, 'fit', [])
    // Only split allowed and fewer than two faces: the face on top, the frame center below.
    const top = main ? panelCrop(ctx, main, g.start, g.end) : { cx: 0.5, cy: 0.5 }
    return segment(g.start, g.end, g.shot ?? 0, 'split', [top, { cx: 0.5, cy: 0.5 }])
  }
  // fit not allowed
  if (allowed.includes('single')) return single()
  if (people.length >= 2) return safeSegment(ctx, g.start, g.end, g.shot ?? 0, people)
  return segment(g.start, g.end, g.shot ?? 0, 'split', [
    { cx: 0.25, cy: 0.5 },
    { cx: 0.75, cy: 0.5 },
  ])
}

/** Joins neighbors in the same shot with the same layout and crops. */
function mergeEqual(segments: readonly LayoutSegment[]): LayoutSegment[] {
  const out: LayoutSegment[] = []
  for (const g of segments) {
    const prev = out[out.length - 1]
    if (
      prev &&
      prev.shot === g.shot &&
      Math.abs(prev.end - g.start) < 1e-3 &&
      prev.layout === g.layout &&
      JSON.stringify(prev.crops) === JSON.stringify(g.crops)
    ) {
      prev.end = g.end
    } else {
      out.push({ ...g, crops: g.crops.map((c) => ({ ...c })) })
    }
  }
  return out
}
