import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { type ClipLayout, DEFAULT_PLANNER_OPTIONS, LAYOUT_KINDS } from '@veroclip/core'
import { describe, expect, it } from 'vitest'
import { faceFromLandmarks, yawFromLandmarks } from '../../src/analysis/page/faces'
import {
  byteSpan,
  decodeSpan,
  FrameSampler,
  gopChunks,
  jobClockOffset,
  type SampleInfo,
  sortedRanges,
} from '../../src/analysis/page/sampling'
import {
  addUnique,
  CropSlots,
  emptyRunsLimit,
  facesToTrack,
  MIN_TRACKED_FACE,
  roiAround,
  SMALL_FACE,
  sameFace,
  shouldDiscover,
  tileGrid,
  toFrame,
} from '../../src/analysis/page/small-faces'
import { cropRects, sheetFrames, tileFilter } from '../../src/main/analysis/layout-sheet'
import { parseScdet, scdetArgs } from '../../src/main/analysis/shots'
import { parseSilences, speechFromSilences } from '../../src/main/analysis/speech'
import {
  adhocKey,
  analysisKey,
  FACE_SETUP,
  facesStamp,
  usableFaceRates,
} from '../../src/main/analysis/stages'
import { ffmpegArgs } from '../../src/main/media/ffmpeg'
import { stageKey } from '../../src/main/pipeline/stages'

/** 30 fps, keyframe every 15 samples, no B-frames. */
function samples(n: number): SampleInfo[] {
  return Array.from({ length: n }, (_, i) => ({
    cts: i * 1000,
    dts: i * 1000,
    timescale: 30000,
    is_sync: i % 15 === 0,
    offset: 100 + i * 50,
    size: 40,
  }))
}

describe('decodeSpan', () => {
  const s = samples(300) // 10 s
  it('starts at the keyframe at or before the range and ends at the keyframe after', () => {
    expect(decodeSpan(s, 1.0, 2.0)).toEqual({ first: 30, end: 60 })
    expect(decodeSpan(s, 1.1, 2.1)).toEqual({ first: 30, end: 75 })
  })
  it('handles ranges at the edges and outside the video', () => {
    expect(decodeSpan(s, 0, 0.2)).toEqual({ first: 0, end: 15 })
    expect(decodeSpan(s, 9.9, 20)).toEqual({ first: 285, end: 300 })
    expect(decodeSpan(s, 20, 30)).toEqual({ first: 285, end: 300 })
    expect(decodeSpan(s, 5, 5)).toBeNull()
    expect(decodeSpan([], 0, 1)).toBeNull()
  })
  it('computes byte spans and GOP-aligned chunks', () => {
    expect(byteSpan(s, { first: 30, end: 60 })).toEqual({ start: 1600, end: 3090 })
    const chunks = gopChunks(s, { first: 0, end: 90 }, 1000)
    expect(chunks.every((c) => s[c.first]!.is_sync)).toBe(true)
    expect(chunks[0]).toEqual({ first: 0, end: 30 })
    expect(chunks.at(-1)!.end).toBe(90)
  })
})

describe('FrameSampler', () => {
  it('takes about `fps` frames per second from a 30 fps stream inside the range', () => {
    const sampler = new FrameSampler(1, 3, 10, 1 / 30)
    const taken: number[] = []
    for (let i = 0; i < 120; i++) if (sampler.take(i / 30)) taken.push(i / 30)
    expect(taken).toHaveLength(20)
    expect(taken[0]).toBeCloseTo(1, 5)
    expect(taken.at(-1)!).toBeLessThan(3)
  })
  it('merges and sorts job ranges', () => {
    expect(
      sortedRanges([
        [5, 6],
        [1, 3],
        [2, 4],
        [7, 7],
      ]),
    ).toEqual([
      [1, 4],
      [5, 6],
    ])
  })
})

describe('faces from landmarks', () => {
  const lm = Array.from({ length: 478 }, (_, i) => ({
    x: 0.4 + (i % 10) * 0.01,
    y: 0.2 + (i % 7) * 0.02,
  }))
  it('builds a normalized box with jawOpen', () => {
    const f = faceFromLandmarks(lm, [
      { categoryName: 'mouthSmileLeft', score: 0.2 },
      { categoryName: 'jawOpen', score: 0.37 },
    ])!
    expect(f).toMatchObject({ x: 0.4, y: 0.2, w: 0.09, h: 0.12, score: 1, jawOpen: 0.37 })
  })
  it('derives yaw from the nose position between the cheeks', () => {
    const pts = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }))
    pts[234] = { x: 0.4, y: 0.5 }
    pts[454] = { x: 0.6, y: 0.5 }
    pts[1] = { x: 0.5, y: 0.5 }
    expect(yawFromLandmarks(pts)).toBe(0)
    pts[1] = { x: 0.6, y: 0.5 }
    expect(yawFromLandmarks(pts)).toBe(90)
  })
  it('returns null for empty landmarks', () => {
    expect(faceFromLandmarks([], undefined)).toBeNull()
  })
})

describe('small-face geometry', () => {
  it('covers the frame with overlapping even tiles', () => {
    const tiles = tileGrid(640, 360, 200)
    expect(tiles.length).toBe(8)
    expect(Math.max(...tiles.map((t) => t.x + t.w))).toBe(640)
    expect(Math.max(...tiles.map((t) => t.y + t.h))).toBe(360)
    expect(tiles.every((t) => t.x % 2 === 0 && t.y % 2 === 0)).toBe(true)
  })
  it('crops around a small face and maps results back to the frame', () => {
    const f = { x: 0.2, y: 0.2, w: 0.05, h: 0.08, score: 1 }
    const roi = roiAround(f, 640, 360)
    expect(roi.w).toBe(roi.h)
    expect(roi.x).toBeGreaterThanOrEqual(0)
    const inRoi = { x: 0.25, y: 0.25, w: 0.5, h: 0.5, score: 1 }
    const back = toFrame(inRoi, roi, 640, 360)
    expect(back.x).toBeCloseTo((roi.x + 0.25 * roi.w) / 640, 3)
    expect(back.w).toBeCloseTo((0.5 * roi.w) / 640, 3)
  })
  it('dedupes the same face found twice', () => {
    const a = { x: 0.2, y: 0.2, w: 0.1, h: 0.1, score: 1 }
    const b = { x: 0.21, y: 0.21, w: 0.1, h: 0.1, score: 1 }
    const c = { x: 0.6, y: 0.2, w: 0.1, h: 0.1, score: 1 }
    expect(sameFace(a, b)).toBe(true)
    expect(addUnique([a], [b, c])).toEqual([a, c])
  })
})

describe('small-face tracking', () => {
  const face = (x: number, h: number) => ({ x, y: 0.3, w: h * 0.6, h, score: 1 })

  it('gives crops only to faces the planner keeps and the full frame missed', () => {
    expect(MIN_TRACKED_FACE).toBe(DEFAULT_PLANNER_OPTIONS.minFaceHeight)
    const tiny = face(0.1, 0.03)
    const guest = face(0.85, 0.12)
    const seen = face(0.5, 0.15)
    const closeUp = face(0.3, 0.4)
    expect(facesToTrack([tiny, guest, seen, closeUp], [seen, closeUp])).toEqual([guest])
  })

  it('discovers on every new shot, and later only while the shot looks wide', () => {
    const closeUp = [face(0.4, 0.45)]
    const base = { newShot: false, sinceLast: 3, every: 2, tracking: 0 }
    expect(shouldDiscover({ ...base, newShot: true, sinceLast: 0, onFullFrame: closeUp })).toBe(
      true,
    )
    expect(shouldDiscover({ ...base, sinceLast: 1, onFullFrame: [] })).toBe(false)
    expect(shouldDiscover({ ...base, onFullFrame: [] })).toBe(true)
    expect(shouldDiscover({ ...base, onFullFrame: closeUp })).toBe(false)
    expect(shouldDiscover({ ...base, onFullFrame: closeUp, tracking: 1 })).toBe(true)
  })

  it('keeps slot indexes stable and frees a slot after empty runs', () => {
    const slots = new CropSlots(3)
    const roi = (x: number) => ({ x, y: 0, w: 100, h: 100 })
    expect(slots.add(roi(0))).toBe(true)
    expect(slots.add(roi(200))).toBe(true)
    expect(slots.add(roi(400))).toBe(true)
    expect(slots.add(roi(600))).toBe(false)
    const limit = emptyRunsLimit(3)
    expect(limit).toBe(5)
    expect(emptyRunsLimit(1)).toBe(3)
    for (let i = 0; i < limit - 1; i++) slots.record(1, false, limit)
    slots.record(1, true, limit)
    for (let i = 0; i < limit - 1; i++) slots.record(1, false, limit)
    expect(slots.count).toBe(3)
    slots.record(1, false, limit)
    expect(slots.active().map((s) => s.index)).toEqual([0, 2])
    expect(slots.add(roi(800))).toBe(true)
    expect(slots.active().map((s) => [s.index, s.roi.x])).toEqual([
      [0, 0],
      [1, 800],
      [2, 400],
    ])
    slots.clear()
    expect(slots.count).toBe(0)
  })

  it('knows when a slot already holds a face', () => {
    const slots = new CropSlots(2)
    slots.add({ x: 0, y: 0, w: 200, h: 200 })
    expect(slots.covers({ x: 0.1, y: 0.2, w: 0.05, h: 0.1, score: 1 }, 640, 360)).toBe(true)
    expect(slots.covers({ x: 0.8, y: 0.2, w: 0.05, h: 0.1, score: 1 }, 640, 360)).toBe(false)
    expect(SMALL_FACE).toBeGreaterThan(MIN_TRACKED_FACE)
  })
})

describe('shot detection', () => {
  it('parses scdet lines', () => {
    expect(
      parseScdet([
        '[Parsed_scdet_0 @ 0x1] lavfi.scd.score: 17.933, lavfi.scd.time: 2.433333',
        'frame=  100 fps=0.0',
        '[Parsed_scdet_0 @ 0x1] lavfi.scd.score: 25.034, lavfi.scd.time: 12.233333',
      ]),
    ).toEqual([
      { score: 17.933, t: 2.433333 },
      { score: 25.034, t: 12.233333 },
    ])
  })
  it('seeks per range and passes the encoder allowlist', () => {
    const args = scdetArgs('preview.mp4', 600, 60, 10)
    expect(args.slice(0, 4)).toEqual(['-ss', '600.000', '-t', '60.000'])
    expect(() => ffmpegArgs(args)).not.toThrow()
  })
})

describe('speech fallback', () => {
  it('turns silences into speech regions in source time', () => {
    const sil = parseSilences(
      [
        '[silencedetect @ 0x1] silence_start: 1.5',
        '[silencedetect @ 0x1] silence_end: 2.25 | silence_duration: 0.75',
        '[silencedetect @ 0x1] silence_start: 9',
      ],
      10,
    )
    expect(sil).toEqual([
      [1.5, 2.25],
      [9, 10],
    ])
    expect(speechFromSilences(100, 110, sil)).toEqual([
      [100, 101.5],
      [102.25, 109],
    ])
  })
})

describe('face sampling rates', () => {
  it('finds Everyone faces with YuNet, sparser; Speaker faces with MediaPipe (D-026)', () => {
    expect(FACE_SETUP.everyone).toEqual({ detector: 'yunet', fps: 3 })
    expect(FACE_SETUP.speaker).toEqual({ detector: 'mediapipe', fps: 10 })
  })
  it('lets a denser cache serve a sparser request, never the other way', () => {
    expect(usableFaceRates(3)).toEqual([10, 3])
    expect(usableFaceRates(10)).toEqual([10])
    expect(usableFaceRates(30)).toEqual([])
  })
  it("keeps MediaPipe's stamps as before D-026, and never shares a cache across detectors", () => {
    expect(facesStamp('h', 10, 'mediapipe')).toBe(stageKey({ hash: 'h', v: 3, fps: 10 }))
    expect(facesStamp('h', 3, 'yunet')).not.toBe(facesStamp('h', 3, 'mediapipe'))
    expect(facesStamp('h', 3, 'yunet')).not.toBe(facesStamp('h2', 3, 'yunet'))
  })
})

describe('analysis keys', () => {
  it('accepts clip ids and builds ad-hoc keys', () => {
    expect(analysisKey('clip-01')).toBe('clip-01')
    expect(adhocKey([[600, 660]])).toBe('adhoc-600.0-660.0')
    expect(
      adhocKey([
        [600, 610],
        [620, 660],
      ]),
    ).toBe('adhoc-600.0-660.0-2r')
  })
  it.each(['../x', 'a/b', 'a\\b', '.hidden', '', 'x'.repeat(81)])('rejects %j', (k) => {
    expect(() => analysisKey(k)).toThrow()
  })
})

describe('layout sheet', () => {
  const layout: ClipLayout = {
    aspect: '9:16',
    focus: 'speaker',
    allowed: [...LAYOUT_KINDS],
    segments: [
      {
        start: 0,
        end: 5,
        layout: 'single',
        crops: [{ cx: 0.3, cy: 0.5 }],
        source: 'auto',
        shot: 0,
      },
      {
        start: 5,
        end: 9,
        layout: 'split',
        crops: [
          { cx: 0.25, cy: 0.5, zoom: 2 },
          { cx: 0.75, cy: 0.5, zoom: 2 },
        ],
        source: 'auto',
        shot: 1,
      },
      { start: 9, end: 9.5, layout: 'fit', crops: [], source: 'auto', shot: 2 },
    ],
  }
  it('samples start, middle and end of each segment', () => {
    const frames = sheetFrames(layout)
    expect(frames.filter((f) => f.segment === 0).map((f) => f.t)).toEqual([0.5, 2.5, 4.5])
    expect(frames.filter((f) => f.segment === 2)).toHaveLength(1)
  })
  it('draws the same pixel crops the export uses (even values)', () => {
    const rects = cropRects(layout, 1, { width: 640, height: 360 })
    expect(rects).toHaveLength(2)
    for (const r of rects) expect([r.x, r.y, r.w, r.h].every((v) => v % 2 === 0)).toBe(true)
  })
  it('builds a filter graph for every layout kind', () => {
    for (const f of sheetFrames(layout)) {
      const g = tileFilter(layout, f, { width: 640, height: 360 }, null, 'Font.ttf')
      expect(g).toContain('hstack[out]')
    }
  })
})

describe('bundled face model', () => {
  it('is the pinned face_landmarker.task (float16, v1)', () => {
    const file = path.join(import.meta.dirname, '../../resources/mediapipe/face_landmarker.task')
    const sha = createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    // https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task
    expect(sha).toBe('64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff')
  })
  it('is the pinned YuNet (2026may, dynamic input size) with its license', () => {
    const dir = path.join(import.meta.dirname, '../../resources/yunet')
    const file = path.join(dir, 'face_detection_yunet_2026may.onnx')
    const sha = createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    // https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2026may.onnx
    expect(sha).toBe('ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0')
    expect(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8')).toMatch(/^MIT License/)
  })
})

describe('jobClockOffset (MediaPipe VIDEO mode needs increasing timestamps)', () => {
  it('starts a job after the last timestamp, whatever its source time', () => {
    // First job: source time as is (with room for the gap).
    expect(jobClockOffset(0, 1596.9)).toBe(0)
    // A later job earlier in the source (the 2026-11-08 bug): shifted past the clock.
    const offset = jobClockOffset(7_531_028, 176.886)
    expect(176_886 + offset).toBe(7_532_028)
    // A job later in the source: no shift needed.
    expect(jobClockOffset(10_000, 600)).toBe(0)
  })
})
