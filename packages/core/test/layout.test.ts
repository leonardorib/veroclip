import { describe, expect, it } from 'vitest'
import {
  type ClipLayout,
  ClipLayoutSchema,
  DEFAULT_PLANNER_OPTIONS,
  detectSpeakers,
  type Face,
  type FaceFrame,
  findSeats,
  inRanges,
  type LayoutKind,
  type LayoutSegment,
  leaderRuns,
  mergeLayouts,
  missingRanges,
  type PlannerInput,
  paddedRanges,
  parseRangesArg,
  planLayout,
  planLayoutDetailed,
  segmentAt,
  windowSize,
} from '../src'

const HD = { width: 1920, height: 1080 }
const ALL: LayoutKind[] = ['single', 'split', 'fit']

/** A face centered at (cx, cy) with height h (16:9 frame, so width ≈ h × 9/16 × 1.2). */
function face(cx: number, h: number, extra: Partial<Face> = {}): Face {
  const w = h * 0.6
  return { x: cx - w / 2, y: 0.3 - h / 2, w, h, score: 1, ...extra }
}

/** Frames at 10 fps over [s, e), faces from a function of time. */
function frames(s: number, e: number, fn: (t: number, i: number) => Face[]): FaceFrame[] {
  const out: FaceFrame[] = []
  let i = 0
  for (let t = s; t < e - 1e-9; t = Math.round((t + 0.1) * 1000) / 1000) {
    out.push({ t, faces: fn(t, i++) })
  }
  return out
}

/** jawOpen that moves like speech (when talking) or sits still (when not). */
function jaw(talking: boolean, i: number): number {
  if (!talking) return 0.02 + (i % 2) * 0.005
  return [0.05, 0.35, 0.15, 0.45, 0.1, 0.3][i % 6]!
}

function input(over: Partial<PlannerInput>): PlannerInput {
  return {
    ranges: [[0, 20]],
    cuts: [],
    faces: [],
    source: HD,
    aspect: '9:16',
    focus: 'everyone',
    allowed: ALL,
    ...over,
  }
}

/** Every segment validates, segments are sorted and cover each range without gaps. */
function expectWellFormed(layout: ClipLayout, ranges: [number, number][]) {
  expect(() => ClipLayoutSchema.parse(layout)).not.toThrow()
  const segs = layout.segments
  for (const [s, e] of ranges) {
    const inside = segs.filter((g) => g.start >= s - 1e-6 && g.end <= e + 1e-6)
    expect(inside[0]?.start).toBeCloseTo(s, 3)
    expect(inside[inside.length - 1]?.end).toBeCloseTo(e, 3)
    for (let i = 1; i < inside.length; i++) {
      expect(inside[i]!.start).toBeCloseTo(inside[i - 1]!.end, 3)
    }
  }
  for (const g of segs) expect(g.source).toBe('auto')
}

const layouts = (l: ClipLayout) => l.segments.map((g) => g.layout)

describe('windowSize', () => {
  it('is full height and 9/16 of the height wide on 16:9', () => {
    const w = windowSize(HD, 9 / 16)
    expect(w.h).toBe(1)
    expect(w.w).toBeCloseTo(0.3164, 3)
  })
  it('is full width on sources narrower than the target', () => {
    expect(windowSize({ width: 1080, height: 1920 }, 1)).toEqual({ w: 1, h: 9 / 16 })
  })
})

describe('findSeats', () => {
  it('clusters two seated people by position and keeps one face per frame each', () => {
    const fr = frames(0, 5, (t) => [face(0.25 + 0.005 * Math.sin(t * 7), 0.1), face(0.75, 0.1)])
    const seats = findSeats(fr, 0.04)
    expect(seats).toHaveLength(2)
    expect(seats[0]!.cx).toBeCloseTo(0.25, 2)
    expect(seats[1]!.cx).toBeCloseTo(0.75, 2)
    expect(seats[0]!.presence).toBe(1)
    expect(seats.map((s) => s.index)).toEqual([0, 1])
  })
  it('counts presence when a face is missed in some frames', () => {
    const fr = frames(0, 5, (_t, i) =>
      i % 2 ? [face(0.3, 0.12)] : [face(0.3, 0.12), face(0.7, 0.12)],
    )
    const seats = findSeats(fr, 0.04)
    expect(seats[0]!.presence).toBe(1)
    expect(seats[1]!.presence).toBeCloseTo(0.5, 1)
  })
  it('keeps one person who moved as one seat (never seen twice in a frame)', () => {
    const fr = frames(0, 10, (t) => [face(t < 5 ? 0.3 : 0.6, 0.3)])
    expect(findSeats(fr, 0.04)).toHaveLength(1)
  })
  it('ignores faces below the minimum size', () => {
    expect(
      findSeats(
        frames(0, 1, () => [face(0.5, 0.02)]),
        0.04,
      ),
    ).toEqual([])
  })
})

describe('planLayout: safe layouts', () => {
  it('fits the frame when there are no faces', () => {
    const l = planLayout(input({ faces: frames(0, 20, () => []) }))
    expect(layouts(l)).toEqual(['fit'])
    expectWellFormed(l, [[0, 20]])
  })

  it('crops on a single face, at its median position (a still frame)', () => {
    const fr = frames(0, 20, (t) => [face(0.6 + 0.01 * Math.sin(t * 5), 0.4)])
    const l = planLayout(input({ faces: fr }))
    expect(l.segments).toHaveLength(1)
    expect(l.segments[0]!.layout).toBe('single')
    expect(l.segments[0]!.crops[0]!.cx).toBeCloseTo(0.6, 2)
  })

  it('splits segments at camera cuts and records the shot index', () => {
    const fr = frames(0, 20, (t) => [face(t < 8 ? 0.3 : 0.7, 0.4)])
    const l = planLayout(input({ faces: fr, cuts: [8] }))
    expect(l.segments.map((g) => [g.start, g.end, g.shot])).toEqual([
      [0, 8, 0],
      [8, 20, 1],
    ])
    expect(l.segments[0]!.crops[0]!.cx).toBeCloseTo(0.3, 2)
    expect(l.segments[1]!.crops[0]!.cx).toBeCloseTo(0.7, 2)
  })

  it('ignores cuts outside the clip or right at its edges', () => {
    const fr = frames(0, 20, () => [face(0.5, 0.4)])
    const l = planLayout(input({ faces: fr, cuts: [-3, 0.1, 19.9, 30] }))
    expect(l.segments).toHaveLength(1)
  })

  it('puts two faces that fit in one window in a single crop', () => {
    const fr = frames(0, 10, () => [face(0.44, 0.15), face(0.56, 0.15)])
    const l = planLayout(input({ faces: fr }))
    expect(layouts(l)).toEqual(['single'])
    expect(l.segments[0]!.crops[0]!.cx).toBeCloseTo(0.5, 2)
  })

  it('splits the screen for two faces far apart (left on top) with focus = everyone', () => {
    const fr = frames(0, 10, () => [face(0.75, 0.1), face(0.25, 0.1)])
    const l = planLayout(input({ faces: fr }))
    expect(layouts(l)).toEqual(['split'])
    const [top, bottom] = l.segments[0]!.crops
    expect(top!.cx).toBeCloseTo(0.25, 2)
    expect(bottom!.cx).toBeCloseTo(0.75, 2)
    expect(top!.zoom).toBeGreaterThan(1)
  })

  it('shows a group of three far apart with fit', () => {
    const fr = frames(0, 10, () => [face(0.15, 0.1), face(0.5, 0.1), face(0.85, 0.1)])
    expect(layouts(planLayout(input({ faces: fr })))).toEqual(['fit'])
  })

  it('crops on a clearly dominant face when the other is small', () => {
    const fr = frames(0, 10, () => [face(0.3, 0.45), face(0.85, 0.08)])
    const l = planLayout(input({ faces: fr }))
    expect(layouts(l)).toEqual(['single'])
    expect(l.segments[0]!.crops[0]!.cx).toBeCloseTo(0.3, 2)
  })

  it('crops on the frontal face when the other is in profile (over-the-shoulder)', () => {
    const fr = frames(0, 10, () => [face(0.2, 0.3, { yaw: 80 }), face(0.7, 0.3, { yaw: 5 })])
    const l = planLayout(input({ faces: fr }))
    expect(layouts(l)).toEqual(['single'])
    expect(l.segments[0]!.crops[0]!.cx).toBeCloseTo(0.7, 2)
  })

  it('does not trust yaw on tiny faces (no false "dominant" on wide shots)', () => {
    const fr = frames(0, 10, () => [
      face(0.25, 0.1, { yaw: 90 }),
      face(0.55, 0.1, { yaw: 0 }),
      face(0.8, 0.1, { yaw: -90 }),
    ])
    expect(planLayoutDetailed(input({ faces: fr })).shots[0]!.decision).toBe('group')
  })

  it('ignores faces in the lower-third overlay zone when people sit higher', () => {
    const ad = (cx: number): Face => ({ x: cx - 0.04, y: 0.76, w: 0.08, h: 0.12, score: 1 })
    const fr = frames(0, 10, () => [face(0.27, 0.1), ad(0.57), face(0.73, 0.09)])
    const plan = planLayoutDetailed(input({ faces: fr }))
    expect(plan.shots[0]!.seats).toHaveLength(2)
    expect(layouts(plan.layout)).toEqual(['split'])
  })

  it('ignores faces on a background screen (their size keeps changing)', () => {
    const fr = frames(0, 10, (t) => [
      face(0.25, 0.1),
      face(0.55, [0.08, 0.13, 0.1, 0.16][Math.floor(t / 2.5)]!),
      face(0.85, 0.1),
    ])
    const plan = planLayoutDetailed(input({ faces: fr }))
    expect(plan.shots[0]!.seats.map((x) => Math.round(x.cx * 100))).toEqual([25, 85])
    expect(layouts(plan.layout)).toEqual(['split'])
  })

  it('never makes a big face that comes and goes dominant (a picture on a screen)', () => {
    const fr = frames(0, 10, (_t, i) => [
      face(0.15, 0.12),
      ...(i % 5 === 0 ? [face(0.45, 0.35)] : []),
      face(0.85, 0.12),
    ])
    expect(planLayoutDetailed(input({ faces: fr })).shots[0]!.decision).not.toBe('dominant')
  })

  it('keeps a lone low face (a webcam in the corner)', () => {
    const fr = frames(0, 10, () => [{ x: 0.8, y: 0.75, w: 0.1, h: 0.15, score: 1 }])
    expect(layouts(planLayout(input({ faces: fr })))).toEqual(['single'])
  })

  it('drops faces seen in only a few frames (noise)', () => {
    const fr = frames(0, 10, (_t, i) =>
      i % 10 === 0 ? [face(0.5, 0.3), face(0.9, 0.3)] : [face(0.5, 0.3)],
    )
    expect(planLayoutDetailed(input({ faces: fr })).shots[0]!.decision).toBe('one-face')
  })

  it('re-frames when the face leaves the dead zone for a sustained time', () => {
    const fr = frames(0, 20, (t) => [face(t < 10 ? 0.3 : 0.6, 0.4)])
    const l = planLayout(input({ faces: fr }))
    expect(l.segments).toHaveLength(2)
    expect(l.segments[0]!.end).toBeCloseTo(10, 0)
  })

  it('keeps one crop when the face only wobbles inside the dead zone', () => {
    const fr = frames(0, 20, (t) => [face(t < 10 ? 0.5 : 0.55, 0.4)])
    expect(planLayout(input({ faces: fr })).segments).toHaveLength(1)
  })
})

describe('planLayout: allowed layouts', () => {
  it('uses a single crop on the main face when split is not allowed', () => {
    const fr = frames(0, 10, () => [face(0.25, 0.12), face(0.75, 0.1)])
    const l = planLayout(input({ faces: fr, allowed: ['single', 'fit'] }))
    expect(layouts(l)).toEqual(['single'])
    expect(l.segments[0]!.crops[0]!.cx).toBeCloseTo(0.25, 2)
  })
  it('uses a centered single crop when fit is not allowed and there are no faces', () => {
    const l = planLayout(input({ faces: [], allowed: ['single'] }))
    expect(l.segments[0]).toMatchObject({ layout: 'single', crops: [{ cx: 0.5, cy: 0.5 }] })
  })
  it('uses fit when only fit is allowed', () => {
    const fr = frames(0, 10, () => [face(0.5, 0.4)])
    expect(layouts(planLayout(input({ faces: fr, allowed: ['fit'] })))).toEqual(['fit'])
  })
  it('never outputs a layout that is not allowed', () => {
    for (const allowed of [['single'], ['split'], ['fit'], ['single', 'split']] as LayoutKind[][]) {
      for (const fr of [
        frames(0, 10, () => []),
        frames(0, 10, () => [face(0.5, 0.4)]),
        frames(0, 10, () => [face(0.2, 0.1), face(0.8, 0.1)]),
      ]) {
        const l = planLayout(input({ faces: fr, allowed, ranges: [[0, 10]] }))
        for (const g of l.segments) expect(allowed).toContain(g.layout)
        expectWellFormed(l, [[0, 10]])
      }
    }
  })
})

describe('planLayout: active speaker (focus = speaker)', () => {
  // Left talks 0–8 s, right talks 8–16 s.
  const talking = (t: number) => (t < 8 ? 0 : 1)
  const twoTalkers = frames(0, 16, (t, i) => [
    face(0.25, 0.12, { jawOpen: jaw(talking(t) === 0, i) }),
    face(0.75, 0.12, { jawOpen: jaw(talking(t) === 1, i) }),
  ])

  it('cuts to whoever clearly talks, with one switch near the turn', () => {
    const l = planLayout(input({ ranges: [[0, 16]], faces: twoTalkers, focus: 'speaker' }))
    expect(layouts(l)).toEqual(['single', 'single'])
    expect(l.segments[0]!.crops[0]!.cx).toBeCloseTo(0.25, 2)
    expect(l.segments[1]!.crops[0]!.cx).toBeCloseTo(0.75, 2)
    expect(Math.abs(l.segments[0]!.end - 8)).toBeLessThan(1)
    expectWellFormed(l, [[0, 16]])
  })

  it('snaps the switch to the start of speech when it is close', () => {
    const speech: [number, number][] = [
      [0, 7.6],
      [8.3, 16],
    ]
    const l = planLayout(input({ ranges: [[0, 16]], faces: twoTalkers, focus: 'speaker', speech }))
    expect(l.segments[0]!.end).toBeCloseTo(8.2, 1)
  })

  it('uses the safe split screen with focus = everyone, whatever the mouths do', () => {
    const l = planLayout(input({ ranges: [[0, 16]], faces: twoTalkers, focus: 'everyone' }))
    expect(layouts(l)).toEqual(['split'])
  })

  it('stays on the safe layout when both mouths move the same (unclear)', () => {
    const fr = frames(0, 16, (_t, i) => [
      face(0.25, 0.12, { jawOpen: jaw(true, i) }),
      face(0.75, 0.12, { jawOpen: jaw(true, i + 1) }),
    ])
    expect(layouts(planLayout(input({ ranges: [[0, 16]], faces: fr, focus: 'speaker' })))).toEqual([
      'split',
    ])
  })

  it('stays on split screen for rapid back-and-forth (turns under the minimum)', () => {
    const fr = frames(0, 16, (t, i) => {
      const left = Math.floor(t) % 2 === 0
      return [
        face(0.25, 0.12, { jawOpen: jaw(left, i) }),
        face(0.75, 0.12, { jawOpen: jaw(!left, i) }),
      ]
    })
    expect(layouts(planLayout(input({ ranges: [[0, 16]], faces: fr, focus: 'speaker' })))).toEqual([
      'split',
    ])
  })

  it('ignores mouth movement outside speech (laughing, chewing)', () => {
    const l = planLayout(
      input({ ranges: [[0, 16]], faces: twoTalkers, focus: 'speaker', speech: [] }),
    )
    expect(layouts(l)).toEqual(['split'])
  })

  it('gives no signal for faces too small to read', () => {
    const fr = frames(0, 16, (t, i) => [
      face(0.25, 0.07, { jawOpen: jaw(t < 8, i) }),
      face(0.75, 0.07, { jawOpen: jaw(t >= 8, i) }),
    ])
    expect(layouts(planLayout(input({ ranges: [[0, 16]], faces: fr, focus: 'speaker' })))).toEqual([
      'split',
    ])
  })

  it('does not cut to a speaker when the other face cannot be read', () => {
    const fr = frames(0, 16, (_t, i) => [
      face(0.25, 0.12, { jawOpen: jaw(true, i) }),
      face(0.75, 0.12),
    ])
    expect(layouts(planLayout(input({ ranges: [[0, 16]], faces: fr, focus: 'speaker' })))).toEqual([
      'split',
    ])
  })

  it('makes no speaker cuts with three or more faces (keeps the group in view)', () => {
    const fr = frames(0, 16, (t, i) => [
      face(0.15, 0.12, { jawOpen: jaw(t < 8, i) }),
      face(0.5, 0.12, { jawOpen: 0.02 }),
      face(0.85, 0.12, { jawOpen: jaw(t >= 8, i) }),
    ])
    expect(layouts(planLayout(input({ ranges: [[0, 16]], faces: fr, focus: 'speaker' })))).toEqual([
      'fit',
    ])
  })

  it('accepts speaker turns from another source (diarization later)', () => {
    const fr = frames(0, 16, () => [face(0.25, 0.12), face(0.75, 0.12)])
    const l = planLayout(
      input({
        ranges: [[0, 16]],
        faces: fr,
        focus: 'speaker',
        turns: [
          { start: 0, end: 9, cx: 0.74 },
          { start: 9, end: 16, cx: 0.26 },
        ],
      }),
    )
    expect(l.segments.map((g) => [g.layout, g.crops[0]?.cx, g.start, g.end])).toEqual([
      ['single', 0.75, 0, 9],
      ['single', 0.25, 9, 16],
    ])
  })

  it('reports how much of the speech had a clear leader', () => {
    const plan = planLayoutDetailed(
      input({ ranges: [[0, 16]], faces: twoTalkers, focus: 'speaker' }),
    )
    expect(plan.shots[0]!.decision).toBe('apart-speaker')
    expect(plan.shots[0]!.speaker!.clearShare).toBeGreaterThan(0.7)
  })
})

describe('planLayout: kept ranges', () => {
  it('plans each kept range and never crosses a cut gap', () => {
    const fr = frames(0, 40, () => [face(0.5, 0.4)])
    const ranges: [number, number][] = [
      [2, 10],
      [15, 30],
    ]
    const l = planLayout(input({ faces: fr, ranges }))
    expectWellFormed(l, ranges)
    expect(l.segments.every((g) => g.end <= 10 || g.start >= 15)).toBe(true)
  })
})

describe('detectSpeakers and leaderRuns', () => {
  it('drops runs shorter than the minimum turn and bridges short holes', () => {
    const mk = (t: number, leader: number | null) => ({ t, leader })
    const samples = [
      ...Array.from({ length: 10 }, (_, i) => mk(i * 0.1, 0)),
      mk(1.0, null),
      mk(1.1, null),
      ...Array.from({ length: 15 }, (_, i) => mk(1.2 + i * 0.1, 0)),
      ...Array.from({ length: 5 }, (_, i) => mk(2.7 + i * 0.1, 1)),
    ]
    const runs = leaderRuns(samples, 0.1, { minTurn: 2 })
    expect(runs).toHaveLength(1)
    expect(runs[0]!.seat).toBe(0)
    expect(runs[0]!.end).toBeCloseTo(2.7, 5)
  })

  it('uses each face’s quiet baseline', () => {
    const fr = frames(0, 10, (_t, i) => [
      face(0.25, 0.12, { jawOpen: jaw(true, i) }),
      face(0.75, 0.12, { jawOpen: 0.3 }),
    ])
    const seats = findSeats(fr, 0.04)
    const det = detectSpeakers(
      seats,
      fr.map((f) => f.t),
      undefined,
      DEFAULT_PLANNER_OPTIONS,
    )
    expect(det.baselines[1]).toBe(DEFAULT_PLANNER_OPTIONS.baselineFloor)
    expect(det.turns.map((t) => t.seat)).toEqual([0])
  })

  it('inRanges finds times in sorted ranges', () => {
    const r: [number, number][] = [
      [0, 1],
      [2, 3],
    ]
    expect([0, 0.5, 1, 1.5, 2, 2.9, 3].map((t) => inRanges(r, t))).toEqual([
      true,
      true,
      false,
      false,
      true,
      true,
      false,
    ])
    expect(inRanges(undefined, 5)).toBe(true)
  })
})

describe('mergeLayouts', () => {
  const seg = (start: number, end: number, source: 'auto' | 'user', cx = 0.5): LayoutSegment => ({
    start,
    end,
    layout: 'single',
    crops: [{ cx, cy: 0.5 }],
    source,
  })
  const layout = (segments: LayoutSegment[]): ClipLayout => ({
    aspect: '9:16',
    focus: 'speaker',
    allowed: ALL,
    segments,
  })

  it('returns the automatic layout when there is nothing before', () => {
    const auto = layout([seg(0, 10, 'auto')])
    expect(mergeLayouts(undefined, auto)).toEqual(auto)
  })

  it('keeps user segments exactly and fills the rest with the new automatic pass', () => {
    const prev = layout([seg(0, 4, 'auto', 0.1), seg(4, 6, 'user', 0.9), seg(6, 10, 'auto', 0.1)])
    const auto = layout([seg(0, 5, 'auto', 0.3), seg(5, 10, 'auto', 0.6)])
    const merged = mergeLayouts(prev, auto)
    expect(merged.segments.map((g) => [g.start, g.end, g.source, g.crops[0]!.cx])).toEqual([
      [0, 4, 'auto', 0.3],
      [4, 6, 'user', 0.9],
      [6, 10, 'auto', 0.6],
    ])
    expect(() => ClipLayoutSchema.parse(merged)).not.toThrow()
  })

  it('drops user segments that no longer overlap the kept ranges', () => {
    const prev = layout([seg(20, 25, 'user')])
    const merged = mergeLayouts(prev, layout([seg(0, 10, 'auto')]), [[0, 10]])
    expect(merged.segments).toHaveLength(1)
    expect(merged.segments[0]!.source).toBe('auto')
  })

  it('takes the settings from the new pass', () => {
    const prev = { ...layout([seg(0, 2, 'user')]), focus: 'everyone' as const }
    expect(mergeLayouts(prev, layout([seg(0, 10, 'auto')])).focus).toBe('speaker')
  })

  it('segmentAt prefers the user segment', () => {
    const l = layout([seg(0, 10, 'auto', 0.1), seg(2, 4, 'user', 0.9)])
    expect(segmentAt(l, 3)?.source).toBe('user')
    expect(segmentAt(l, 5)?.source).toBe('auto')
    expect(segmentAt(l, 11)).toBeNull()
  })
})

describe('analysis ranges', () => {
  it('pads clip ranges, clamps to the video and merges overlaps', () => {
    expect(
      paddedRanges(
        [
          [1, 10],
          [12, 20],
        ],
        2,
        21,
      ),
    ).toEqual([[0, 21]])
    expect(
      paddedRanges(
        [
          [10, 20],
          [40, 50],
        ],
        2,
      ),
    ).toEqual([
      [8, 22],
      [38, 52],
    ])
  })
  it('finds what is missing from a cached analysis', () => {
    expect(
      missingRanges(
        [[0, 10]],
        [
          [2, 4],
          [6, 8],
        ],
      ),
    ).toEqual([
      [0, 2],
      [4, 6],
      [8, 10],
    ])
    expect(missingRanges([[0, 10]], [[0, 10]])).toEqual([])
    expect(missingRanges([[0, 10]], [])).toEqual([[0, 10]])
  })
  it('parses CLI ranges in seconds and m:ss', () => {
    expect(parseRangesArg('600-660,1:05:00-1:06:30.5')).toEqual([
      [600, 660],
      [3900, 3990.5],
    ])
    expect(() => parseRangesArg('10-5')).toThrow()
    expect(() => parseRangesArg('a-b')).toThrow()
  })
})
