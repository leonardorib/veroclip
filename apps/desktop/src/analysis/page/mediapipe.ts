/**
 * MediaPipe Face Landmarker in the analysis page, for Speaker clips (D-026): whole frames
 * tracked in VIDEO mode with blendshapes on (`jawOpen`, D-014), plus small-face discovery
 * on tiles and a tracked crop around each small face (see small-faces.ts).
 */
import { FaceLandmarker } from '@mediapipe/tasks-vision'
import wasmLoaderUrl from '@mediapipe/tasks-vision/vision_wasm_internal.js?url'
import wasmBinaryUrl from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url'
import type { Face } from '@veroclip/core'
import modelUrl from '../../../resources/mediapipe/face_landmarker.task?url'
import { faceFromLandmarks } from './faces'
import type { FrameAnalyzer } from './frame-analyzer'
import { jobClockOffset } from './sampling'
import {
  addUnique,
  CropSlots,
  emptyRunsLimit,
  facesToTrack,
  type Rect,
  roiAround,
  SMALL_FACE,
  shouldDiscover,
  tileGrid,
  toFrame,
} from './small-faces'

/** Small-face discovery repeats this often within a shot (s). */
const DISCOVERY_EVERY = 2
/** Most small faces tracked at once (wide shots of podcasts rarely have more). */
const SLOTS = 3

type Delegate = 'GPU' | 'CPU'
interface Landmarkers {
  /** Whole frames, with tracking between frames. */
  video: FaceLandmarker
  /** Discovery tiles for small faces (no tracking: each tile stands alone). */
  image: FaceLandmarker
  /** One per tracked small face: a fixed crop around it, tracked frame to frame. */
  slots: FaceLandmarker[]
  delegate: Delegate
  maxFaces: number
  /**
   * The last timestamp (ms) sent to the VIDEO-mode landmarkers. MediaPipe needs strictly
   * increasing timestamps for a landmarker's whole life, and the landmarkers serve every
   * job, in any order of source time: going backwards breaks the graph for good
   * (2026-11-08: 17 of 20 clips of a long video got no faces).
   */
  clock: number
}
let landmarkers: Landmarkers | null = null

/** Drops the landmarkers (after a failed job: MediaPipe's graph errors stick). */
export function closeLandmarkers(): void {
  landmarkers?.video.close()
  landmarkers?.image.close()
  for (const l of landmarkers?.slots ?? []) l.close()
  landmarkers = null
}

async function createLandmarker(
  mode: 'VIDEO' | 'IMAGE',
  numFaces: number,
  delegate: Delegate,
  confidence = 0.4,
) {
  const fileset = { wasmLoaderPath: wasmLoaderUrl, wasmBinaryPath: wasmBinaryUrl }
  return FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: modelUrl, delegate },
    runningMode: mode,
    numFaces,
    outputFaceBlendshapes: true,
    minFaceDetectionConfidence: confidence,
    minFacePresenceConfidence: confidence,
    minTrackingConfidence: confidence,
  })
}

async function getLandmarkers(maxFaces: number, gpu: boolean): Promise<Landmarkers> {
  if (landmarkers && landmarkers.maxFaces === maxFaces) return landmarkers
  closeLandmarkers()
  const delegates: Delegate[] = gpu ? ['GPU', 'CPU'] : ['CPU']
  let lastError: unknown = null
  for (const delegate of delegates) {
    try {
      const video = await createLandmarker('VIDEO', maxFaces, delegate)
      const image = await createLandmarker('IMAGE', 2, delegate, 0.3)
      const slots: FaceLandmarker[] = []
      for (let i = 0; i < SLOTS; i++) slots.push(await createLandmarker('VIDEO', 1, delegate, 0.3))
      landmarkers = { video, image, slots, delegate, maxFaces, clock: 0 }
      return landmarkers
    } catch (err) {
      lastError = err
    }
  }
  throw lastError ?? new Error('could not start the face landmarker')
}

type LandmarkerResult = ReturnType<FaceLandmarker['detect']>

function facesOf(r: LandmarkerResult): Face[] {
  const out: Face[] = []
  for (let i = 0; i < r.faceLandmarks.length; i++) {
    const f = faceFromLandmarks(r.faceLandmarks[i]!, r.faceBlendshapes[i]?.categories)
    if (f) out.push(f)
  }
  return out
}

const cropCanvas = new OffscreenCanvas(2, 2)
const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: false })!

function crop(frame: VideoFrame, r: Rect): OffscreenCanvas {
  if (cropCanvas.width !== r.w) cropCanvas.width = r.w
  if (cropCanvas.height !== r.h) cropCanvas.height = r.h
  cropCtx.drawImage(frame, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h)
  return cropCanvas
}

export interface MediaPipeJob {
  fps: number
  maxFaces: number
  gpu: boolean
  /** Camera cuts (source seconds): small-face discovery restarts on each shot. */
  cuts: number[]
  smallFaces: boolean
}

/** A MediaPipe analyzer for one job whose first range starts at `firstSourceSec`. */
export async function mediaPipeAnalyzer(
  job: MediaPipeJob,
  firstSourceSec: number,
): Promise<FrameAnalyzer> {
  const lm = await getLandmarkers(job.maxFaces, job.gpu)
  // This job's frames go on the landmarker clock at their source time shifted to start
  // after the last job's: the real spacing between frames stays (landmark smoothing uses
  // it), and the clock never goes backwards.
  const offset = jobClockOffset(lm.clock, firstSourceSec)
  const spent = { mainMs: 0, tileMs: 0, roiMs: 0 }
  let tileRuns = 0
  let roiRuns = 0
  const small = { shot: -1, lastDiscovery: -1, slots: new CropSlots(lm.slots.length) }
  const emptyLimit = emptyRunsLimit(job.fps)
  const shotOf = (t: number) => job.cuts.filter((c) => c <= t).length

  /** Runs a landmarker on a crop and maps its faces to the frame. */
  const detectIn = (
    frame: VideoFrame,
    r: Rect,
    bucket: 'tileMs' | 'roiMs',
    run: (img: OffscreenCanvas) => LandmarkerResult,
  ): Face[] => {
    const img = crop(frame, r)
    const a = performance.now()
    const res = run(img)
    spent[bucket] += performance.now() - a
    return facesOf(res).map((f) => toFrame(f, r, frame.displayWidth, frame.displayHeight))
  }

  const smallFaces = (frame: VideoFrame, t: number, ts: number, faces: Face[]) => {
    const W = frame.displayWidth
    const H = frame.displayHeight
    const shot = shotOf(t)
    const newShot = shot !== small.shot
    if (newShot) {
      small.shot = shot
      small.slots.clear()
    }
    const discover = shouldDiscover({
      newShot,
      sinceLast: t - small.lastDiscovery,
      every: DISCOVERY_EVERY,
      onFullFrame: faces,
      tracking: small.slots.count,
    })
    if (discover) {
      small.lastDiscovery = t
      const found: Face[] = []
      for (const tile of tileGrid(W, H)) {
        tileRuns++
        addUnique(
          found,
          detectIn(frame, tile, 'tileMs', (img) => lm.image.detect(img)),
        )
      }
      // Keep a slot's crop while its face stays well inside it; add crops for new faces.
      for (const f of facesToTrack(found, faces)) {
        if (!small.slots.covers(f, W, H)) small.slots.add(roiAround(f, W, H))
      }
      addUnique(
        faces,
        found.filter((x) => x.h < SMALL_FACE),
      )
    }
    for (const { index, roi } of small.slots.active()) {
      roiRuns++
      const slot = lm.slots[index]!
      const got = detectIn(frame, roi, 'roiMs', (img) => slot.detectForVideo(img, ts))
      small.slots.record(index, got.length > 0, emptyLimit)
      addUnique(faces, got)
    }
  }

  return {
    analyze(frame, t) {
      // VIDEO mode needs strictly increasing timestamps (ms).
      const ts = Math.max(lm.clock + 1, Math.round(t * 1000) + offset)
      lm.clock = ts
      const a = performance.now()
      const faces = facesOf(lm.video.detectForVideo(frame, ts))
      spent.mainMs += performance.now() - a
      if (job.smallFaces) smallFaces(frame, t, ts, faces)
      return faces
    },
    stats: () => ({
      detector: 'mediapipe',
      delegate: lm.delegate,
      detectMs: Math.round(spent.mainMs + spent.tileMs + spent.roiMs),
      readMs: 0,
      mainMs: Math.round(spent.mainMs),
      tileMs: Math.round(spent.tileMs),
      roiMs: Math.round(spent.roiMs),
      tileRuns,
      roiRuns,
    }),
  }
}
