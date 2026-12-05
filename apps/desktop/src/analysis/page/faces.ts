/**
 * Turns MediaPipe Face Landmarker output into our `Face` records (pure, no DOM).
 * Boxes come from the landmark extremes, normalized to the frame (0–1).
 */
import type { Face } from '@veroclip/core'

export interface Landmark {
  x: number
  y: number
  z?: number
}

export interface BlendshapeCategory {
  categoryName: string
  score: number
}

/** Face mesh indices: nose tip and the two cheek edges (left/right of the image). */
const NOSE_TIP = 1
const CHEEK_A = 234
const CHEEK_B = 454

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

/**
 * Approximate head yaw in degrees from where the nose tip sits between the cheek
 * edges: 0 = facing the camera, ±90 = full profile. Positive = nose toward image right.
 */
export function yawFromLandmarks(lm: readonly Landmark[]): number | undefined {
  const nose = lm[NOSE_TIP]
  const a = lm[CHEEK_A]
  const b = lm[CHEEK_B]
  if (!nose || !a || !b) return undefined
  const left = Math.min(a.x, b.x)
  const right = Math.max(a.x, b.x)
  const width = right - left
  if (width <= 1e-6) return undefined
  const ratio = (nose.x - left) / width
  const s = Math.max(-1, Math.min(1, (ratio - 0.5) * 2))
  return Math.round((Math.asin(s) * 180) / Math.PI)
}

export function faceFromLandmarks(
  lm: readonly Landmark[],
  blendshapes: readonly BlendshapeCategory[] | undefined,
): Face | null {
  if (lm.length === 0) return null
  let x0 = Number.POSITIVE_INFINITY
  let y0 = Number.POSITIVE_INFINITY
  let x1 = Number.NEGATIVE_INFINITY
  let y1 = Number.NEGATIVE_INFINITY
  for (const p of lm) {
    if (p.x < x0) x0 = p.x
    if (p.y < y0) y0 = p.y
    if (p.x > x1) x1 = p.x
    if (p.y > y1) y1 = p.y
  }
  x0 = clamp01(x0)
  y0 = clamp01(y0)
  x1 = clamp01(x1)
  y1 = clamp01(y1)
  if (x1 - x0 <= 0 || y1 - y0 <= 0) return null
  const jaw = blendshapes?.find((c) => c.categoryName === 'jawOpen')?.score
  const face: Face = {
    x: round4(x0),
    y: round4(y0),
    w: round4(x1 - x0),
    h: round4(y1 - y0),
    // The landmarker only returns faces above its presence threshold and reports no
    // per-face score, so every returned face counts as confident.
    score: 1,
  }
  if (jaw !== undefined) face.jawOpen = round4(clamp01(jaw))
  const yaw = yawFromLandmarks(lm)
  if (yaw !== undefined) face.yaw = yaw
  return face
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000
}
