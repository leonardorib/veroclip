/**
 * The project folder layout (D-019). Each pipeline stage writes its result here as a
 * file; `project.json` makes the folder self-contained, and `state.json` holds the
 * processing status, so the SQLite index can be rebuilt from folders alone.
 */
import path from 'node:path'
import { z } from 'zod'

export const PROJECT_FILES = {
  manifest: 'project.json',
  state: 'state.json',
  transcript: 'transcript.json',
  clips: 'clips.json',
  layout: 'layout.json',
  shots: 'shots.json',
  /** The last "Analyzing faces" run's clips that kept the default framing. */
  framing: 'framing.json',
  audio: path.join('media', 'audio.wav'),
  preview: path.join('media', 'preview.mp4'),
  thumbnail: path.join('media', 'thumb.jpg'),
  /** Downloaded source for link imports. */
  sourceDir: 'source',
  /** Per-clip face tracks (faces/<clipId>.json). */
  facesDir: 'faces',
  /** Scratch space for running jobs (render work folders); safe to delete. */
  jobsDir: 'jobs',
} as const

export const ProjectStateSchema = z.object({
  status: z.enum(['queued', 'processing', 'ready', 'failed']),
  stage: z.string().nullable().default(null),
  progress: z.number().min(0).max(1).nullable().default(null),
  errorCode: z.string().nullable().default(null),
  updatedAt: z.string(),
})
export type ProjectState = z.infer<typeof ProjectStateSchema>

/**
 * Clips the last "Analyzing faces" run left with the default (centered) framing: out of
 * time on this computer, or failed for another reason. The Clips screen says so.
 */
export const FramingFileSchema = z.object({
  tooSlow: z.array(z.string()).default([]),
  failed: z.array(z.string()).default([]),
  updatedAt: z.string(),
})
export type FramingFile = z.infer<typeof FramingFileSchema>

export function projectFile(folder: string, key: keyof typeof PROJECT_FILES): string {
  return path.join(folder, PROJECT_FILES[key])
}
