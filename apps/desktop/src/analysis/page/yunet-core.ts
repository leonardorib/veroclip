/**
 * YuNet face detection, the pure parts (D-026): the input tensor from RGBA pixels and
 * the faces from the model's outputs. No DOM and no runtime here, so it's unit-tested in
 * Node; `yunet.ts` runs the model in the analysis page.
 *
 * The model (OpenCV Model Zoo, `face_detection_yunet_2026may.onnx`) takes BGR planes,
 * 0–255, with any height and width that are multiples of 32. For each stride (8, 16, 32)
 * it returns, per grid cell: `cls_*` and `obj_*` (the score is their geometric mean),
 * `bbox_*` (center offset in cells, log width and height) and `kps_*` (5 points: right
 * eye, left eye, nose tip, right and left mouth corners).
 */
import type { Face } from '@veroclip/core'

/**
 * Long side of the image YuNet sees (px). On the hardest wide minutes (a host side-on
 * behind a mic; faces 30–45 px tall in the 360p copy) 480 found the same people as 640,
 * in 6.8 ms instead of 11.7 per frame (research/reframing.md, 2026-11-11).
 */
export const YUNET_LONG_SIDE = 480
/** OpenCV's FaceDetectorYN defaults are 0.9 and 0.3; 0.6 keeps faces in profile. */
export const YUNET_SCORE = 0.6
export const YUNET_NMS = 0.3
export const YUNET_STRIDES = [8, 16, 32] as const

/**
 * YuNet's box against the landmark box the layout planner was tuned on: same width and
 * center, 1.12× taller, starting 0.12 face-heights higher (it includes the forehead; the
 * chins line up, so the conversion keeps YuNet's chin). Measured on 3,470 faces both detectors found (2026-11-11). Without the
 * conversion, faces cross the planner's size thresholds sooner (`minYawFaceHeight`).
 */
export const BOX_HEIGHT_RATIO = 1.12
export const BOX_TOP_SHIFT = 0.12

export interface InputGeometry {
  /** The scaled image YuNet sees. */
  width: number
  height: number
  /** The tensor: the image padded to multiples of 32 (zeros right and below). */
  padWidth: number
  padHeight: number
}

/** The scaled image and tensor size for a frame (never upscaled). */
export function inputGeometry(
  frameWidth: number,
  frameHeight: number,
  longSide = YUNET_LONG_SIDE,
): InputGeometry {
  const scale = Math.min(1, longSide / Math.max(frameWidth, frameHeight))
  const width = Math.max(1, Math.round(frameWidth * scale))
  const height = Math.max(1, Math.round(frameHeight * scale))
  return {
    width,
    height,
    padWidth: Math.ceil(width / 32) * 32,
    padHeight: Math.ceil(height / 32) * 32,
  }
}

/**
 * Fills the input tensor (`3 × padHeight × padWidth`, BGR planes) from RGBA pixels of
 * the frame, scaled bilinearly to `g.width × g.height`. Padding is zero.
 */
export function fillInput(
  rgba: ArrayLike<number>,
  frameWidth: number,
  frameHeight: number,
  g: InputGeometry,
  out: Float32Array,
): void {
  const plane = g.padWidth * g.padHeight
  if (out.length !== 3 * plane) throw new Error('input tensor has the wrong size')
  out.fill(0)
  const sx = frameWidth / g.width
  const sy = frameHeight / g.height
  // Per column: the two source columns and the weight of the second.
  const x0 = new Int32Array(g.width)
  const x1 = new Int32Array(g.width)
  const fx = new Float32Array(g.width)
  for (let x = 0; x < g.width; x++) {
    const s = Math.min(frameWidth - 1, Math.max(0, (x + 0.5) * sx - 0.5))
    x0[x] = Math.floor(s)
    x1[x] = Math.min(frameWidth - 1, x0[x]! + 1)
    fx[x] = s - x0[x]!
  }
  for (let y = 0; y < g.height; y++) {
    const s = Math.min(frameHeight - 1, Math.max(0, (y + 0.5) * sy - 0.5))
    const y0 = Math.floor(s)
    const y1 = Math.min(frameHeight - 1, y0 + 1)
    const fy = s - y0
    const row0 = y0 * frameWidth
    const row1 = y1 * frameWidth
    const o = y * g.padWidth
    for (let x = 0; x < g.width; x++) {
      const a = (row0 + x0[x]!) * 4
      const b = (row0 + x1[x]!) * 4
      const c = (row1 + x0[x]!) * 4
      const d = (row1 + x1[x]!) * 4
      const wx = fx[x]!
      const w00 = (1 - wx) * (1 - fy)
      const w01 = wx * (1 - fy)
      const w10 = (1 - wx) * fy
      const w11 = wx * fy
      const q = o + x
      // BGR planes from RGBA.
      for (let ch = 0; ch < 3; ch++) {
        const k = 2 - ch
        out[ch * plane + q] =
          rgba[a + k]! * w00 + rgba[b + k]! * w01 + rgba[c + k]! * w10 + rgba[d + k]! * w11
      }
    }
  }
}

type Point = readonly [number, number]

/**
 * Head yaw in degrees from where the nose tip sits between the eyes: 0 = facing the
 * camera, ±90 = profile (the nose beyond an eye). Positive = nose toward image right,
 * like the landmark-based yaw.
 */
export function yawFromKeypoints(eyeA: Point, eyeB: Point, nose: Point): number | undefined {
  const left = Math.min(eyeA[0], eyeB[0])
  const right = Math.max(eyeA[0], eyeB[0])
  const width = right - left
  if (width <= 1e-6) return undefined
  const s = Math.max(-1, Math.min(1, ((nose[0] - left) / width - 0.5) * 2))
  // `|| 0`: a tiny negative rounds to -0.
  return Math.round((Math.asin(s) * 180) / Math.PI) || 0
}

/** Converts a YuNet box to the landmark-box convention (see {@link BOX_HEIGHT_RATIO}). */
export function toLandmarkBox(f: Face): Face {
  const h = f.h / BOX_HEIGHT_RATIO
  return { ...f, y: round4(f.y + BOX_TOP_SHIFT * h), h: round4(h) }
}

interface Detection {
  x: number
  y: number
  w: number
  h: number
  score: number
  points: Point[]
}

function iou(a: Detection, b: Detection): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  const inter = ix * iy
  return inter / (a.w * a.h + b.w * b.h - inter)
}

/** Output tensors by name (`cls_8`, `obj_8`, `bbox_8`, `kps_8`, … for each stride). */
export type YuNetOutputs = Record<string, ArrayLike<number> | undefined>

/**
 * The faces in YuNet's outputs: scored, overlaps removed, normalized to the image
 * (0–1), in the landmark-box convention, with yaw. Sorted left to right.
 */
export function decodeYuNet(
  out: YuNetOutputs,
  g: InputGeometry,
  o: { score?: number; nms?: number } = {},
): Face[] {
  const minScore = o.score ?? YUNET_SCORE
  const dets: Detection[] = []
  for (const st of YUNET_STRIDES) {
    const cls = out[`cls_${st}`]
    const obj = out[`obj_${st}`]
    const bbox = out[`bbox_${st}`]
    const kps = out[`kps_${st}`]
    if (!cls || !obj || !bbox || !kps) throw new Error(`YuNet output for stride ${st} is missing`)
    const cols = g.padWidth / st
    const cells = cols * (g.padHeight / st)
    for (let i = 0; i < cells; i++) {
      const score = Math.sqrt(clamp01(cls[i]!) * clamp01(obj[i]!))
      if (score < minScore) continue
      const col = i % cols
      const row = Math.floor(i / cols)
      const cx = (col + bbox[i * 4]!) * st
      const cy = (row + bbox[i * 4 + 1]!) * st
      const w = Math.exp(bbox[i * 4 + 2]!) * st
      const h = Math.exp(bbox[i * 4 + 3]!) * st
      const points: Point[] = []
      for (let k = 0; k < 5; k++) {
        points.push([(kps[i * 10 + 2 * k]! + col) * st, (kps[i * 10 + 2 * k + 1]! + row) * st])
      }
      dets.push({ x: cx - w / 2, y: cy - h / 2, w, h, score, points })
    }
  }
  dets.sort((a, b) => b.score - a.score)
  const keep: Detection[] = []
  const maxIou = o.nms ?? YUNET_NMS
  for (const d of dets) if (keep.every((k) => iou(d, k) < maxIou)) keep.push(d)

  const faces: Face[] = []
  for (const d of keep) {
    const x0 = clamp01(d.x / g.width)
    const y0 = clamp01(d.y / g.height)
    const x1 = clamp01((d.x + d.w) / g.width)
    const y1 = clamp01((d.y + d.h) / g.height)
    if (x1 - x0 <= 0 || y1 - y0 <= 0) continue
    const face: Face = {
      x: round4(x0),
      y: round4(y0),
      w: round4(x1 - x0),
      h: round4(y1 - y0),
      score: round4(d.score),
    }
    const yaw = yawFromKeypoints(d.points[0]!, d.points[1]!, d.points[2]!)
    if (yaw !== undefined) face.yaw = yaw
    faces.push(toLandmarkBox(face))
  }
  return faces.sort((a, b) => a.x - b.x)
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n))
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000
}
