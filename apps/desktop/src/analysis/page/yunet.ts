/**
 * YuNet in the analysis page, for the Everyone focus (D-026): one pass per sampled frame
 * with onnxruntime-web (WebAssembly, one thread: the page isn't cross-origin isolated, so
 * there's no SharedArrayBuffer). The runtime and the model are bundled next to the page.
 * Pixels and tensors live in buffers reused frame to frame: allocating them per frame
 * doubled the page's memory (research/reframing.md, 2026-11-11).
 */
import type { Face } from '@veroclip/core'
import ortMjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url'
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import * as ort from 'onnxruntime-web/wasm'
import modelUrl from '../../../resources/yunet/face_detection_yunet_2026may.onnx?url'
import type { FrameAnalyzer } from './frame-analyzer'
import { decodeYuNet, fillInput, inputGeometry } from './yunet-core'

let session: Promise<ort.InferenceSession> | null = null

function yunetSession(): Promise<ort.InferenceSession> {
  if (!session) {
    ort.env.wasm.numThreads = 1
    ort.env.wasm.proxy = false
    ort.env.wasm.wasmPaths = { mjs: ortMjsUrl, wasm: ortWasmUrl }
    const created = ort.InferenceSession.create(modelUrl, {
      executionProviders: ['wasm'],
      // No arena or memory pattern: they hold the largest intermediate tensors for good.
      enableCpuMemArena: false,
      enableMemPattern: false,
    })
    session = created
    created.catch(() => {
      if (session === created) session = null
    })
  }
  return session
}

interface Pixels {
  data: Uint8Array | Uint8ClampedArray
  width: number
  height: number
}

let rgba: Uint8Array | null = null
let input: Float32Array | null = null
/** Set once `copyTo` can't convert to RGBA here: a canvas reads the pixels instead. */
let useCanvas = false
let canvas: OffscreenCanvas | null = null

async function readPixels(frame: VideoFrame): Promise<Pixels> {
  const width = frame.displayWidth
  const height = frame.displayHeight
  if (!useCanvas && frame.visibleRect?.width === width && frame.visibleRect.height === height) {
    try {
      if (rgba?.length !== width * height * 4) rgba = new Uint8Array(width * height * 4)
      await frame.copyTo(rgba, { format: 'RGBA' })
      return { data: rgba, width, height }
    } catch {
      useCanvas = true
    }
  }
  canvas ??= new OffscreenCanvas(width, height)
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(frame, 0, 0, width, height)
  return { data: ctx.getImageData(0, 0, width, height).data, width, height }
}

export async function yunetAnalyzer(): Promise<FrameAnalyzer> {
  const s = await yunetSession()
  const inputName = s.inputNames[0]!
  const ms = { read: 0, detect: 0 }
  return {
    async analyze(frame): Promise<Face[]> {
      const a = performance.now()
      const px = await readPixels(frame)
      const g = inputGeometry(px.width, px.height)
      const size = 3 * g.padWidth * g.padHeight
      if (input?.length !== size) input = new Float32Array(size)
      fillInput(px.data, px.width, px.height, g, input)
      const b = performance.now()
      const result = await s.run({
        [inputName]: new ort.Tensor('float32', input, [1, 3, g.padHeight, g.padWidth]),
      })
      const outputs: Record<string, Float32Array> = {}
      for (const [name, tensor] of Object.entries(result)) {
        outputs[name] = tensor.data as Float32Array
      }
      const faces = decodeYuNet(outputs, g)
      ms.read += b - a
      ms.detect += performance.now() - b
      return faces
    },
    stats: () => ({
      detector: 'yunet',
      delegate: 'CPU',
      detectMs: Math.round(ms.detect),
      readMs: Math.round(ms.read),
      mainMs: Math.round(ms.detect),
      tileMs: 0,
      roiMs: 0,
      tileRuns: 0,
      roiRuns: 0,
    }),
  }
}
