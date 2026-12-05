/**
 * Small faces (wide podcast shots) are too small for the landmarker's short-range face
 * detector when it sees the whole 360p frame (a 30 px face becomes ~10 px at its 128 px
 * input). So, per shot, a discovery pass runs the landmarker on overlapping tiles; each
 * small face found becomes a region of interest that later frames crop around.
 * Pure geometry here (no DOM), unit-tested in Node.
 */
import type { Face } from '@veroclip/core'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** Discovery tiles: about `size` px squares with overlap, covering the frame. */
export function tileGrid(width: number, height: number, size = 200): Rect[] {
  const s = Math.min(size, width, height)
  const cols = Math.max(1, Math.ceil((width - s) / (s * 0.9)) + 1)
  const rows = Math.max(1, Math.ceil((height - s) / (s * 0.9)) + 1)
  const out: Rect[] = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = cols === 1 ? 0 : Math.round(((width - s) * c) / (cols - 1))
      const y = rows === 1 ? 0 : Math.round(((height - s) * r) / (rows - 1))
      out.push({ x: x & ~1, y: y & ~1, w: s, h: s })
    }
  }
  return out
}

/** A square crop around a (normalized) face, so the face fills about a quarter of it. */
export function roiAround(face: Face, width: number, height: number): Rect {
  const fw = face.w * width
  const fh = face.h * height
  const side = Math.min(width, height, Math.max(96, Math.round(Math.max(fw, fh) * 4)))
  const cx = (face.x + face.w / 2) * width
  const cy = (face.y + face.h / 2) * height
  const x = Math.min(width - side, Math.max(0, Math.round(cx - side / 2)))
  const y = Math.min(height - side, Math.max(0, Math.round(cy - side / 2)))
  return { x: x & ~1, y: y & ~1, w: side & ~1, h: side & ~1 }
}

/** Maps a face normalized to a crop back to the full frame. */
export function toFrame(face: Face, roi: Rect, width: number, height: number): Face {
  const r4 = (n: number) => Math.round(n * 10000) / 10000
  return {
    ...face,
    x: r4((roi.x + face.x * roi.w) / width),
    y: r4((roi.y + face.y * roi.h) / height),
    w: r4((face.w * roi.w) / width),
    h: r4((face.h * roi.h) / height),
  }
}

/** True when two faces are the same one (the center of either lies inside the other). */
export function sameFace(a: Face, b: Face): boolean {
  const inside = (p: Face, q: Face) => {
    const cx = p.x + p.w / 2
    const cy = p.y + p.h / 2
    return cx >= q.x && cx <= q.x + q.w && cy >= q.y && cy <= q.y + q.h
  }
  return inside(a, b) || inside(b, a)
}

/** Adds faces not already in `into` (by {@link sameFace}). Returns `into`. */
export function addUnique(into: Face[], faces: readonly Face[]): Face[] {
  for (const f of faces) if (!into.some((g) => sameFace(f, g))) into.push(f)
  return into
}

/** Faces this small (normalized height) are tracked with crops; bigger ones the full frame finds. */
export const SMALL_FACE = 0.2

/**
 * Faces shorter than this get no crop: the planner ignores them (`minFaceHeight`), so
 * tracking them only costs time and takes a slot from a real person.
 */
export const MIN_TRACKED_FACE = 0.06

/** True when the face's center sits well inside the crop (away from its edges). */
export function insideRect(f: Face, r: Rect, width: number, height: number): boolean {
  const cx = (f.x + f.w / 2) * width
  const cy = (f.y + f.h / 2) * height
  const mx = r.w * 0.2
  const my = r.h * 0.2
  return cx >= r.x + mx && cx <= r.x + r.w - mx && cy >= r.y + my && cy <= r.y + r.h - my
}

/**
 * The faces from a discovery pass that deserve a crop: small enough that the full frame
 * misses them, tall enough for the planner, and not already found on the full frame.
 * 2026-11-11: crops ran on 75% of frames although 91% had a close-up face, and on a wide
 * shot faces on a studio TV took every slot, so the guest went untracked.
 */
export function facesToTrack(found: readonly Face[], onFullFrame: readonly Face[]): Face[] {
  return found.filter(
    (f) => f.h < SMALL_FACE && f.h >= MIN_TRACKED_FACE && !onFullFrame.some((g) => sameFace(f, g)),
  )
}

/**
 * Whether to run discovery on this frame: always on a shot's first frame, then every
 * `every` seconds, but only while the shot looks wide (no close-up face on the full
 * frame, or small faces being tracked). Close-up shots get one pass.
 */
export function shouldDiscover(o: {
  newShot: boolean
  sinceLast: number
  every: number
  onFullFrame: readonly Face[]
  tracking: number
}): boolean {
  if (o.newShot) return true
  if (o.sinceLast < o.every) return false
  return o.tracking > 0 || !o.onFullFrame.some((f) => f.h >= SMALL_FACE)
}

/** Empty runs in a row after which a crop gives its slot back: about 1.5 s, at least 3 runs. */
export function emptyRunsLimit(fps: number): number {
  return Math.max(3, Math.round(1.5 * fps))
}

/**
 * Fixed crops for the small-face landmarkers, one per slot. A slot keeps its index for
 * its whole life (each landmarker tracks frame to frame inside its own crop), and frees
 * itself after `limit` empty runs in a row, so a face that left (or a false find) stops
 * costing a landmarker run on every frame.
 */
export class CropSlots {
  private readonly slots: ({ roi: Rect; empty: number } | null)[]

  constructor(size: number) {
    this.slots = Array.from({ length: size }, () => null)
  }

  clear(): void {
    this.slots.fill(null)
  }

  get count(): number {
    return this.slots.filter(Boolean).length
  }

  /** True when a slot's crop already holds this face. */
  covers(f: Face, width: number, height: number): boolean {
    return this.slots.some((s) => s !== null && insideRect(f, s.roi, width, height))
  }

  /** Puts a crop in the first free slot. Returns false when every slot is taken. */
  add(roi: Rect): boolean {
    const i = this.slots.indexOf(null)
    if (i < 0) return false
    this.slots[i] = { roi, empty: 0 }
    return true
  }

  /** The busy slots, with their index (= which landmarker runs them). */
  active(): { index: number; roi: Rect }[] {
    const out: { index: number; roi: Rect }[] = []
    this.slots.forEach((s, index) => {
      if (s) out.push({ index, roi: s.roi })
    })
    return out
  }

  /** Records one run of a slot; frees it after `limit` empty runs in a row. */
  record(index: number, found: boolean, limit: number): void {
    const s = this.slots[index]
    if (!s) return
    s.empty = found ? 0 : s.empty + 1
    if (s.empty >= limit) this.slots[index] = null
  }
}
