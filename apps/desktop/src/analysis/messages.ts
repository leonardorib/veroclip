/**
 * The contract between the main process and the hidden face-analysis page.
 * Main sends one job at a time; the page streams face frames back in batches.
 * Main validates every message with these schemas (D-019).
 */
import { FaceDetectorSchema, FaceFrameSchema, RangeSchema } from '@veroclip/core'
import { z } from 'zod'

export const ANALYSIS_CHANNEL = {
  /** page → main: the page has loaded and can take jobs. */
  ready: 'veroclip-analysis:ready',
  /** main → page: start a job. */
  job: 'veroclip-analysis:job',
  /** main → page: cancel the running job. */
  cancel: 'veroclip-analysis:cancel',
  /** page → main: a batch of analyzed frames. */
  frames: 'veroclip-analysis:frames',
  /** page → main: the job finished. */
  done: 'veroclip-analysis:done',
  /** page → main: the job failed. */
  error: 'veroclip-analysis:error',
} as const

export const FaceJobSchema = z.object({
  jobId: z.string().min(1),
  /** `veroclip-media://project/<id>/media/preview.mp4` */
  url: z.string().min(1),
  /** Source ranges to analyze, sorted and non-overlapping. */
  ranges: z.array(RangeSchema),
  /** Camera cuts (source seconds), so small-face discovery restarts on each shot. */
  cuts: z.array(z.number().nonnegative()).default([]),
  /** Look for small faces (wide shots) with tiles and crops around them. */
  smallFaces: z.boolean().default(true),
  /** Frames per second to sample. */
  fps: z.number().positive().max(30),
  /** Most faces to look for in one frame. */
  maxFaces: z.number().int().min(1).max(8).default(4),
  /** Try the GPU delegate first (falls back to CPU). MediaPipe only. */
  gpu: z.boolean().default(true),
  detector: FaceDetectorSchema.default('mediapipe'),
})
export type FaceJob = z.input<typeof FaceJobSchema>
/** A job as the page receives it (validated, defaults filled in). */
export type FaceJobSpec = z.output<typeof FaceJobSchema>

export const FramesMessageSchema = z.object({
  jobId: z.string(),
  frames: z.array(FaceFrameSchema),
  /** 0–1, over all ranges. */
  progress: z.number().min(0).max(1),
})
export type FramesMessage = z.infer<typeof FramesMessageSchema>

export const FaceJobStatsSchema = z.object({
  frameSize: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }),
  detector: FaceDetectorSchema.default('mediapipe'),
  /** Where the detector ran (YuNet: WebAssembly on the CPU). */
  delegate: z.enum(['GPU', 'CPU']),
  /** Frames run through the landmarker. */
  analyzedFrames: z.number().int().nonnegative(),
  /** Frames decoded (including the ones skipped between samples). */
  decodedFrames: z.number().int().nonnegative(),
  /** Wall time, and the part spent inside the detector. */
  wallMs: z.number().nonnegative(),
  detectMs: z.number().nonnegative(),
  /** Reading and preparing each frame's pixels (YuNet). */
  readMs: z.number().nonnegative().default(0),
  setupMs: z.number().nonnegative(),
  /** Extra landmarker runs for small faces: discovery tiles and crops around faces. */
  tileRuns: z.number().int().nonnegative().default(0),
  roiRuns: z.number().int().nonnegative().default(0),
  /** Detector time by caller: the full frame, then (MediaPipe) discovery tiles and crops. */
  mainMs: z.number().nonnegative().default(0),
  tileMs: z.number().nonnegative().default(0),
  roiMs: z.number().nonnegative().default(0),
  /** The GPU the page's WebGL runs on (the renderer string), when the browser tells. */
  gpu: z.string().max(200).optional(),
  /** How the preview copy was decoded: on the GPU, or by whatever the browser had (software). */
  videoDecode: z.enum(['hardware', 'any']).optional(),
  /** JS heap of the page at the end, when the browser reports it. */
  heapMB: z.number().nonnegative().optional(),
})
export type FaceJobStats = z.infer<typeof FaceJobStatsSchema>

export const DoneMessageSchema = z.object({ jobId: z.string(), stats: FaceJobStatsSchema })
export const ErrorMessageSchema = z.object({ jobId: z.string(), message: z.string() })

/**
 * The error message of a MediaPipe job on a page without WebGL. MediaPipe uploads every
 * frame through WebGL, even on its CPU delegate, and Chromium no longer falls back to
 * software WebGL by default: virtual machines, some remote desktop sessions and
 * blocklisted drivers have none. YuNet (Everyone) doesn't need it.
 */
export const NO_WEBGL_MESSAGE = 'no WebGL on this computer'
