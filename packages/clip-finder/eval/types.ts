/** Schemas for the eval's files: the test set definition and saved runs (D-018). */
import { z } from 'zod'
import { PROVIDER_IDS } from '../src/index'

export const VideoFormatSchema = z.enum(['interview', 'solo', 'panel', 'lecture'])

export const TestVideoSchema = z.object({
  /** Folder name under `local/eval/` (`<id>/transcript.json`). */
  id: z.string().regex(/^[a-z0-9-]+$/),
  url: z.string().url(),
  title: z.string(),
  channel: z.string(),
  /** ISO 639-1, as in project.json (`pt` is PT-BR). */
  language: z.string(),
  format: VideoFormatSchema,
  durationSec: z.number().positive(),
  why: z.string(),
})
export type TestVideo = z.infer<typeof TestVideoSchema>

export const TestSetSchema = z.object({
  version: z.literal(1),
  status: z.enum(['proposed', 'approved']),
  proposedOn: z.string(),
  note: z.string().optional(),
  videos: z.array(TestVideoSchema).min(1),
  backups: z.array(TestVideoSchema).default([]),
})
export type TestSet = z.infer<typeof TestSetSchema>

const UsageSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cachedInputTokens: z.number(),
  reasoningTokens: z.number(),
  totalTokens: z.number(),
})

export const ModelSpecSchema = z.object({
  provider: z.enum(PROVIDER_IDS),
  model: z.string(),
})
export type ModelSpec = z.infer<typeof ModelSpecSchema>

export const CRITERIA = [
  'hook',
  'standalone',
  'payoff',
  'interest',
  'boundaries',
  'length',
] as const
export type Criterion = (typeof CRITERIA)[number]

export const JudgeScoresSchema = z.object({
  hook: z.number(),
  standalone: z.number(),
  payoff: z.number(),
  interest: z.number(),
  boundaries: z.number(),
  length: z.number(),
  overall: z.number(),
  note: z.string(),
})
export type JudgeScores = z.infer<typeof JudgeScoresSchema>

export const RunClipSchema = z.object({
  id: z.string(),
  start: z.number(),
  end: z.number(),
  finderScore: z.number(),
  title: z.string(),
  hook: z.string(),
  /** Transcript text of the clip (runs live in git-ignored `local/`). */
  text: z.string(),
  /** What was said just before the clip, as shown to the judge (for re-scoring). */
  context: z.string().default(''),
  judge: JudgeScoresSchema.nullable(),
})
export type RunClip = z.infer<typeof RunClipSchema>

export const RunVideoSchema = z.object({
  id: z.string(),
  language: z.string(),
  durationSec: z.number(),
  /** `synthetic` only in dry runs without a cached transcript. */
  transcript: z.enum(['cached', 'synthetic']),
  status: z.enum(['ok', 'failed', 'missing-transcript']),
  error: z.object({ kind: z.string(), message: z.string() }).optional(),
  clips: z.array(RunClipSchema),
  /** Mean of the judge's `overall` (1–5), or null without judged clips. */
  meanOverall: z.number().nullable(),
  criteria: z.record(z.string(), z.number()),
  coverage: z.object({ found: z.number(), total: z.number() }).nullable(),
  /** Side-by-side result against the baseline: `current`, `baseline` or `tie`. */
  sideBySide: z.enum(['current', 'baseline', 'tie']).nullable(),
  finderUsage: UsageSchema,
  finderCostUsd: z.number().nullable(),
  judgeUsage: UsageSchema,
  judgeCostUsd: z.number().nullable(),
  calls: z.number(),
  chunks: z.number(),
  ranked: z.boolean(),
  seconds: z.number(),
})
export type RunVideo = z.infer<typeof RunVideoSchema>

export const EvalRunSchema = z.object({
  schema: z.literal(1),
  createdAt: z.string(),
  dryRun: z.boolean(),
  finder: z.object({
    provider: z.string(),
    model: z.string(),
    promptVersion: z.string(),
    chunkTokens: z.number().nullable(),
    reasoning: z.string().nullable(),
  }),
  judge: z.object({ provider: z.string(), model: z.string(), version: z.string() }),
  videos: z.array(RunVideoSchema),
  totals: z.object({
    videos: z.number(),
    failed: z.number(),
    clips: z.number(),
    meanOverall: z.number().nullable(),
    coverageFound: z.number(),
    coverageTotal: z.number(),
    finderCostUsd: z.number().nullable(),
    judgeCostUsd: z.number().nullable(),
    sideBySide: z.object({ current: z.number(), baseline: z.number(), tie: z.number() }).nullable(),
  }),
})
export type EvalRun = z.infer<typeof EvalRunSchema>

export const CoverageFileSchema = z.object({
  schema: z.literal(1),
  videoId: z.string(),
  sourceHash: z.string(),
  createdAt: z.string(),
  judge: z.object({ provider: z.string(), model: z.string(), version: z.string() }),
  moments: z.array(
    z.object({
      start: z.number(),
      end: z.number(),
      description: z.string(),
    }),
  ),
})
export type CoverageFile = z.infer<typeof CoverageFileSchema>
