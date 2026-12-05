/**
 * Domain models, as zod schemas. Every pipeline file in a project folder is validated
 * with these when it's read (D-019). All times are source-video seconds (D-023).
 */
import { z } from 'zod'
import { ASPECT_IDS } from './crop'

export const SCHEMA_VERSION = 1 as const

/** `[start, end)` in source seconds, with end > start. */
export const RangeSchema = z
  .tuple([z.number().nonnegative(), z.number().nonnegative()])
  .refine(([s, e]) => e > s, { message: 'range end must be after its start' })

// ─── Transcript ────────────────────────────────────────────────────────────────

export const WordSchema = z.object({
  text: z.string(),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  /** Optional speaker label (D-014). Empty in v1; diarization fills it later. */
  speaker: z.string().optional(),
  confidence: z.number().min(0).max(1).optional(),
})
export type Word = z.infer<typeof WordSchema>

export const TranscriptSchema = z.object({
  version: z.literal(SCHEMA_VERSION),
  language: z.string(),
  engine: z.object({ name: z.string(), model: z.string() }),
  sourceHash: z.string(),
  duration: z.number().nonnegative(),
  /** Speech regions from voice detection, used by active-speaker detection. */
  speech: z.array(RangeSchema).default([]),
  words: z.array(WordSchema),
  /** Only this part of the source was transcribed (D-025); absent: all of it. */
  range: RangeSchema.optional(),
  /** Which engine produced each stretch, when cloud transcription ran (D-025). */
  parts: z
    .array(
      z.object({
        start: z.number().nonnegative(),
        end: z.number().nonnegative(),
        engine: z.enum(['cloud', 'local']),
      }),
    )
    .optional(),
})
export type Transcript = z.infer<typeof TranscriptSchema>

// ─── Clips ─────────────────────────────────────────────────────────────────────

export const CaptionSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  templateId: z.string(),
  /** Style overrides on top of the template (owned by packages/captions). */
  style: z.record(z.string(), z.unknown()).default({}),
  /** Text edits keyed by word index in the transcript; timings are kept (design.md). */
  textEdits: z.record(z.string(), z.string()).default({}),
})
export type CaptionSettings = z.infer<typeof CaptionSettingsSchema>

export const ClipSchema = z.object({
  id: z.string().min(1),
  /** Kept source ranges, ordered, non-overlapping (D-023). */
  ranges: z.array(RangeSchema).min(1),
  title: z.string(),
  score: z.number().min(0).max(100),
  hook: z.string().default(''),
  reason: z.string().default(''),
  keywords: z.array(z.string()).default([]),
  favorite: z.boolean().default(false),
  origin: z.enum(['ai', 'user']).default('ai'),
  captions: CaptionSettingsSchema.optional(),
})
export type Clip = z.infer<typeof ClipSchema>

export const ClipsFileSchema = z.object({
  version: z.literal(SCHEMA_VERSION),
  sourceHash: z.string(),
  finder: z.object({
    provider: z.string(),
    model: z.string(),
    promptVersion: z.string(),
  }),
  clips: z.array(ClipSchema),
})
export type ClipsFile = z.infer<typeof ClipsFileSchema>

// ─── Layout ────────────────────────────────────────────────────────────────────

export const LAYOUT_KINDS = ['single', 'split', 'fit'] as const
export const LayoutKindSchema = z.enum(LAYOUT_KINDS)
export type LayoutKind = z.infer<typeof LayoutKindSchema>

export const AspectIdSchema = z.enum(ASPECT_IDS as unknown as ['9:16', '1:1', '4:5'])

export const CropCenterSchema = z.object({
  cx: z.number().min(0).max(1),
  cy: z.number().min(0).max(1),
  zoom: z.number().min(1).max(4).optional(),
})

/** How many crops each layout uses. */
export const CROPS_PER_LAYOUT: Record<LayoutKind, number> = { single: 1, split: 2, fit: 0 }

export const LayoutSegmentSchema = z
  .object({
    start: z.number().nonnegative(),
    end: z.number().nonnegative(),
    layout: LayoutKindSchema,
    /** single: one crop; split: top then bottom; fit: none. */
    crops: z.array(CropCenterSchema).max(2),
    /** `user` once the user edits it. Re-running the auto pass keeps user segments. */
    source: z.enum(['auto', 'user']),
    /** Index of the camera shot this segment belongs to, when known. */
    shot: z.number().int().nonnegative().optional(),
  })
  .refine((s) => s.end > s.start, { message: 'segment end must be after its start' })
  .refine((s) => s.crops.length === CROPS_PER_LAYOUT[s.layout], {
    message: 'crop count must match the layout',
  })
export type LayoutSegment = z.infer<typeof LayoutSegmentSchema>

export const FocusSchema = z.enum(['speaker', 'everyone'])
export type Focus = z.infer<typeof FocusSchema>

export const ClipLayoutSchema = z.object({
  aspect: AspectIdSchema,
  /** "Speaker" allows cautious active-speaker cuts; "Everyone" uses safe layouts only (D-014, D-023). */
  focus: FocusSchema,
  /** Which layouts the automatic pass may use. */
  allowed: z.array(LayoutKindSchema).min(1),
  segments: z.array(LayoutSegmentSchema),
})
export type ClipLayout = z.infer<typeof ClipLayoutSchema>

export const LayoutFileSchema = z.object({
  version: z.literal(SCHEMA_VERSION),
  sourceHash: z.string(),
  clips: z.record(z.string(), ClipLayoutSchema),
})
export type LayoutFile = z.infer<typeof LayoutFileSchema>

// ─── Media and project ─────────────────────────────────────────────────────────

export const MediaInfoSchema = z.object({
  durationSec: z.number().nonnegative(),
  /** Display size, after applying rotation metadata. */
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().positive(),
  rotation: z.number().default(0),
  videoCodec: z.string(),
  audioCodec: z.string().nullable(),
  audioChannels: z.number().int().nonnegative().default(0),
  audioStreams: z.number().int().nonnegative().default(0),
  variableFrameRate: z.boolean().default(false),
})
export type MediaInfo = z.infer<typeof MediaInfoSchema>

export const ProjectSourceSchema = z.object({
  kind: z.enum(['file', 'link']),
  /**
   * For `file`: the absolute path of the user's original (it isn't copied).
   * For `link`: the downloaded file's path relative to the project folder.
   */
  path: z.string(),
  url: z.string().optional(),
  /** Content hash, used as the cache key for every pipeline stage. */
  hash: z.string(),
  sizeBytes: z.number().int().nonnegative(),
})
export type ProjectSource = z.infer<typeof ProjectSourceSchema>

/** `project.json`: makes a project folder self-contained; the SQLite index is rebuilt from these (D-019). */
export const ProjectManifestSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: z.string().min(1),
  name: z.string(),
  createdAt: z.string(),
  /** Spoken language of the video (an ISO 639-1 code such as `pt` or `en`). */
  language: z.string(),
  source: ProjectSourceSchema,
  media: MediaInfoSchema.optional(),
  /** Only this part of the video is transcribed and searched for clips (D-025); absent: all. */
  range: RangeSchema.optional(),
})
export type ProjectManifest = z.infer<typeof ProjectManifestSchema>

// ─── Analysis (M3): shots and faces ────────────────────────────────────────────

/** `shots.json`: camera cuts found by ffmpeg's scene detection, on analyzed ranges only. */
export const ShotsFileSchema = z.object({
  version: z.literal(SCHEMA_VERSION),
  sourceHash: z.string(),
  /** Source ranges that were analyzed (clip ranges plus padding, PLAN.md §4). */
  analyzed: z.array(RangeSchema),
  /** Cut times in source seconds, sorted. */
  cuts: z.array(z.number().nonnegative()),
})
export type ShotsFile = z.infer<typeof ShotsFileSchema>

/** A face in one analyzed frame. Box coordinates are normalized to the source frame (0–1). */
export const FaceSchema = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
  /** Detector confidence, 0–1. */
  score: z.number().min(0).max(1),
  /** MediaPipe's `jawOpen` blendshape, 0–1: mouth openness, the active-speaker signal (D-014). */
  jawOpen: z.number().min(0).max(1).optional(),
  /** Head yaw in degrees when known (profile faces are poor crop targets). */
  yaw: z.number().optional(),
})
export type Face = z.infer<typeof FaceSchema>

export const FaceFrameSchema = z.object({
  /** Source time of the frame, in seconds. */
  t: z.number().nonnegative(),
  faces: z.array(FaceSchema),
})
export type FaceFrame = z.infer<typeof FaceFrameSchema>

/** `faces.json`: face tracks sampled on analyzed ranges. */
/** Who finds the faces (D-026): YuNet for the Everyone focus, MediaPipe for Speaker clips. */
export const FACE_DETECTORS = ['yunet', 'mediapipe'] as const
export const FaceDetectorSchema = z.enum(FACE_DETECTORS)
export type FaceDetector = z.infer<typeof FaceDetectorSchema>

export const FacesFileSchema = z.object({
  version: z.literal(SCHEMA_VERSION),
  sourceHash: z.string(),
  /** Analysis frame rate (frames per source second). */
  fps: z.number().positive(),
  /** Absent in files written before D-026 (those are MediaPipe's). */
  detector: FaceDetectorSchema.optional(),
  /** Size of the frames that were analyzed (the preview copy). */
  frameSize: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }),
  analyzed: z.array(RangeSchema),
  frames: z.array(FaceFrameSchema),
})
export type FacesFile = z.infer<typeof FacesFileSchema>
