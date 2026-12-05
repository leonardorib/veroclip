import fs from 'node:fs'
import path from 'node:path'
import * as ort from 'onnxruntime-web'
import { describe, expect, it } from 'vitest'
import {
  BOX_HEIGHT_RATIO,
  BOX_TOP_SHIFT,
  decodeYuNet,
  fillInput,
  inputGeometry,
  toLandmarkBox,
  YUNET_STRIDES,
  type YuNetOutputs,
  yawFromKeypoints,
} from '../../src/analysis/page/yunet-core'

const MODEL = path.join(
  import.meta.dirname,
  '../../resources/yunet/face_detection_yunet_2026may.onnx',
)

describe('YuNet input', () => {
  it('scales the 360p preview to 480 px on its long side, padded to multiples of 32', () => {
    expect(inputGeometry(640, 360)).toEqual({
      width: 480,
      height: 270,
      padWidth: 480,
      padHeight: 288,
    })
    expect(inputGeometry(360, 640)).toEqual({
      width: 270,
      height: 480,
      padWidth: 288,
      padHeight: 480,
    })
    // Never upscaled.
    expect(inputGeometry(320, 180)).toEqual({
      width: 320,
      height: 180,
      padWidth: 320,
      padHeight: 192,
    })
  })

  it('writes BGR planes and zero padding', () => {
    const rgba = new Uint8Array(4 * 4 * 4)
    for (let i = 0; i < 16; i++) rgba.set([10, 20, 30, 255], i * 4)
    const g = { width: 4, height: 4, padWidth: 32, padHeight: 32 }
    const out = new Float32Array(3 * 32 * 32).fill(7)
    fillInput(rgba, 4, 4, g, out)
    const plane = 32 * 32
    expect([out[0], out[plane], out[2 * plane]]).toEqual([30, 20, 10])
    expect(out[3 * 32 + 3]).toBe(30)
    expect(out[4]).toBe(0)
    expect(out[4 * 32]).toBe(0)
    expect(() => fillInput(rgba, 4, 4, g, new Float32Array(10))).toThrow()
  })

  it('scales bilinearly', () => {
    // A 4×1 ramp scaled to 2×1: each output pixel averages two neighbours.
    const rgba = new Uint8Array([0, 0, 0, 255, 100, 0, 0, 255, 200, 0, 0, 255, 255, 0, 0, 255])
    const g = { width: 2, height: 1, padWidth: 32, padHeight: 32 }
    const out = new Float32Array(3 * 32 * 32)
    fillInput(rgba, 4, 1, g, out)
    const red = 2 * 32 * 32
    expect(out[red]).toBeCloseTo(50, 5)
    expect(out[red + 1]).toBeCloseTo(227.5, 5)
  })
})

describe('YuNet faces', () => {
  it('reads yaw from the nose between the eyes', () => {
    expect(yawFromKeypoints([40, 50], [60, 50], [50, 60])).toBe(0)
    expect(yawFromKeypoints([40, 50], [60, 50], [65, 60])).toBe(90)
    expect(yawFromKeypoints([60, 50], [40, 50], [35, 60])).toBe(-90)
    expect(yawFromKeypoints([50, 50], [50, 50], [50, 60])).toBeUndefined()
  })

  it('converts its box to the landmark-box convention', () => {
    const f = toLandmarkBox({ x: 0.2, y: 0.3, w: 0.1, h: 0.112, score: 0.9 })
    expect(f.x).toBe(0.2)
    expect(f.w).toBe(0.1)
    expect(f.h).toBeCloseTo(0.112 / BOX_HEIGHT_RATIO, 4)
    expect(f.y).toBeCloseTo(0.3 + BOX_TOP_SHIFT * f.h, 4)
    // The chin stays where it was.
    expect(f.y + f.h).toBeCloseTo(0.3 + 0.112, 4)
  })

  /** Outputs with nothing found, then cells set by hand. */
  function emptyOutputs(g: { padWidth: number; padHeight: number }) {
    const out: Record<string, Float32Array> = {}
    for (const st of YUNET_STRIDES) {
      const cells = (g.padWidth / st) * (g.padHeight / st)
      out[`cls_${st}`] = new Float32Array(cells)
      out[`obj_${st}`] = new Float32Array(cells)
      out[`bbox_${st}`] = new Float32Array(cells * 4)
      out[`kps_${st}`] = new Float32Array(cells * 10)
    }
    return out
  }
  function setCell(
    out: Record<string, Float32Array>,
    g: { padWidth: number },
    st: number,
    col: number,
    row: number,
    score: number,
    sizePx: [number, number],
  ) {
    const i = row * (g.padWidth / st) + col
    out[`cls_${st}`]![i] = score
    out[`obj_${st}`]![i] = score
    out[`bbox_${st}`]!.set([0.5, 0.5, Math.log(sizePx[0] / st), Math.log(sizePx[1] / st)], i * 4)
    // Eyes either side of the center, the nose in between: a frontal face.
    out[`kps_${st}`]!.set([0.2, 0.3, 0.8, 0.3, 0.5, 0.6, 0.3, 0.8, 0.7, 0.8], i * 10)
  }

  it('decodes scored boxes, drops overlaps and low scores, and normalizes to the image', () => {
    const g = inputGeometry(640, 360)
    const out = emptyOutputs(g)
    // A 32×40 px face centered at (84, 52), found at stride 8 and again (weaker) at 16.
    setCell(out, g, 8, 10, 6, 0.9, [32, 40])
    setCell(out, g, 16, 5, 3, 0.8, [32, 40])
    // A second face on the right, and a cell under the score threshold.
    setCell(out, g, 16, 25, 5, 0.85, [40, 50])
    setCell(out, g, 8, 40, 20, 0.5, [30, 30])
    const faces = decodeYuNet(out as YuNetOutputs, g)
    expect(faces).toHaveLength(2)
    const [a, b] = faces
    expect(a!.x).toBeCloseTo((84 - 16) / 480, 3)
    expect(a!.w).toBeCloseTo(32 / 480, 3)
    expect(a!.h).toBeCloseTo(40 / 270 / BOX_HEIGHT_RATIO, 3)
    expect(a!.score).toBeCloseTo(0.9, 4)
    expect(a!.yaw).toBe(0)
    expect(b!.x).toBeGreaterThan(a!.x)
    expect(decodeYuNet(emptyOutputs(g) as YuNetOutputs, g)).toEqual([])
    expect(() => decodeYuNet({}, g)).toThrow(/stride 8/)
  })

  it("matches the bundled model's outputs (names and sizes) at the preview's size", async () => {
    ort.env.wasm.numThreads = 1
    const session = await ort.InferenceSession.create(fs.readFileSync(MODEL))
    const g = inputGeometry(640, 360)
    const input = new Float32Array(3 * g.padWidth * g.padHeight)
    const result = await session.run({
      [session.inputNames[0]!]: new ort.Tensor('float32', input, [1, 3, g.padHeight, g.padWidth]),
    })
    for (const st of YUNET_STRIDES) {
      const cells = (g.padWidth / st) * (g.padHeight / st)
      expect(result[`cls_${st}`]!.data.length).toBe(cells)
      expect(result[`bbox_${st}`]!.data.length).toBe(cells * 4)
      expect(result[`kps_${st}`]!.data.length).toBe(cells * 10)
    }
    const outputs = Object.fromEntries(
      Object.entries(result).map(([k, v]) => [k, v.data as Float32Array]),
    )
    expect(decodeYuNet(outputs, g)).toEqual([])
    await session.release()
  })
})
