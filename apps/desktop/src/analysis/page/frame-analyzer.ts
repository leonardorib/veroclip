/** What the analysis page's job loop needs from a face detector (D-026). */
import type { Face } from '@veroclip/core'
import type { FaceJobStats } from '../messages'

export type DetectorStats = Pick<
  FaceJobStats,
  | 'detector'
  | 'delegate'
  | 'detectMs'
  | 'readMs'
  | 'mainMs'
  | 'tileMs'
  | 'roiMs'
  | 'tileRuns'
  | 'roiRuns'
>

export interface FrameAnalyzer {
  /**
   * The faces in one sampled frame (source time `t`, seconds). Called in source order,
   * one frame at a time; the caller closes the frame afterwards.
   */
  analyze(frame: VideoFrame, t: number): Face[] | Promise<Face[]>
  /** This job's detector numbers so far. */
  stats(): DetectorStats
}
