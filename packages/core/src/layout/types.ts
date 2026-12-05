/**
 * Inputs and tuning of the layout planner (PLAN.md §5). Everything is in source
 * seconds and normalized source coordinates (0–1).
 */
import type { AspectId, Size } from '../crop'
import type { FaceFrame, Focus, LayoutKind } from '../models'
import type { Range } from '../time'

/**
 * A stretch where one person is known to be speaking, and where their face is
 * (normalized x of the face center). The video-only detector produces these now;
 * diarization can produce them later (D-014).
 */
export interface SpeakerTurn {
  start: number
  end: number
  cx: number
}

export interface PlannerInput {
  /** The clip's kept source ranges (D-023). */
  ranges: readonly Range[]
  /** Camera cut times (shots.json). */
  cuts: readonly number[]
  /** Sampled face frames covering the ranges (faces.json). */
  faces: readonly FaceFrame[]
  /** Speech regions from voice detection. Missing = treat everything as speech. */
  speech?: readonly Range[]
  /** Speaker turns from another source. When given, the video-only detector isn't used. */
  turns?: readonly SpeakerTurn[]
  /** Source video size (any scale: only the aspect ratio matters). */
  source: Size
  aspect: AspectId
  focus: Focus
  allowed: readonly LayoutKind[]
  options?: Partial<PlannerOptions>
}

export interface PlannerOptions {
  /** Cuts closer than this to a range edge are ignored (s). */
  minShot: number
  /** Face frames this close to a cut are ignored (mixed frames, s). */
  cutGuard: number
  /** A seat must appear in at least this share of a shot's frames to count as a person. */
  minPresence: number
  /** Faces smaller than this (height, normalized) are ignored as background. */
  minFaceHeight: number
  /** Area ratio that makes one face clearly dominant over the others. */
  dominantArea: number
  /** |yaw| in degrees above which a face counts as in profile. */
  profileYaw: number
  /** Yaw is only trusted on faces at least this tall (normalized); tiny faces give noise. */
  minYawFaceHeight: number
  /** Faces centered below this height (0–1) are overlays when others sit higher. */
  overlayZone: number
  /** Faces whose size varies more than this (see `Seat.sizeSpread`) are pictures, not people. */
  maxSizeSpread: number
  /** Faces whose center is this close to the left/right edge count as "at the edge". */
  edgeMargin: number
  /** Extra space around faces when checking whether two fit in one window (× face width). */
  fitMargin: number
  /** Shortest speaker stretch that may become a speaker cut, and the shortest segment (s). */
  minTurn: number
  /** Window for the mouth-movement measure (s). */
  activityWindow: number
  /** Minimum raw jawOpen standard deviation for a face to count as talking. */
  minActivity: number
  /** Leader's baseline-normalized activity must be this many times the runner-up's. */
  leadRatio: number
  /** Floor of a face's own quiet baseline, so a still face doesn't divide by ~0. */
  baselineFloor: number
  /** Speaker cuts need both faces in at least this share of the shot's frames. */
  minSpeakerPresence: number
  /** Faces shorter than this (normalized height) give no active-speaker signal (too small). */
  minSpeakerFaceHeight: number
  /** Unclear gaps up to this long between two speaker stretches are bridged (s). */
  bridgeGap: number
  /** Speaker cuts snap to a speech start within this distance (s). */
  speechSnap: number
  /** The face may drift this far from the crop center (share of the crop width) before re-framing. */
  deadZone: number
  /** Most zoom used for split-screen panels. */
  maxSplitZoom: number
  /** Face height a split panel aims for (share of the panel height). */
  splitFaceHeight: number
}

export const DEFAULT_PLANNER_OPTIONS: PlannerOptions = {
  minShot: 0.25,
  cutGuard: 0.12,
  minPresence: 0.15,
  minFaceHeight: 0.06,
  dominantArea: 3,
  profileYaw: 55,
  minYawFaceHeight: 0.15,
  overlayZone: 0.7,
  maxSizeSpread: 0.1,
  edgeMargin: 0.06,
  fitMargin: 0.5,
  minTurn: 2,
  activityWindow: 1.5,
  minActivity: 0.035,
  leadRatio: 2,
  baselineFloor: 0.012,
  minSpeakerPresence: 0.6,
  minSpeakerFaceHeight: 0.08,
  bridgeGap: 1.5,
  speechSnap: 0.7,
  deadZone: 0.3,
  maxSplitZoom: 2,
  splitFaceHeight: 0.32,
}
