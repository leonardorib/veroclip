/**
 * What the model returns (PLAN.md §4 step 2), as zod schemas.
 *
 * The schemas sent to providers are deliberately loose (no min/max constraints), because
 * providers support different subsets of JSON Schema in structured-output mode. Ranges,
 * lengths and counts are enforced afterwards, in code (see `sanitize.ts` and
 * `postprocess.ts`).
 */
import { z } from 'zod'

export const ModelClipSchema = z.object({
  startLine: z.number().int().describe('Line number of the first line of the clip.'),
  endLine: z.number().int().describe('Line number of the last line of the clip (inclusive).'),
  score: z.number().describe('0–100: how well this works as a standalone short clip.'),
  title: z.string().describe('Short, specific title, under 60 characters, in the video language.'),
  hook: z
    .string()
    .describe('On-screen headline for the first seconds, 3–10 words, in the video language.'),
  reason: z.string().describe('One sentence on why this moment works, in the video language.'),
  keywords: z
    .array(z.string())
    .describe('2–3 words or short phrases spoken in the clip, copied exactly, to highlight.'),
})
export type ModelClip = z.infer<typeof ModelClipSchema>

export const CandidatesResponseSchema = z.object({
  clips: z.array(ModelClipSchema).describe('Clips ordered from best to worst.'),
})
export type CandidatesResponse = z.infer<typeof CandidatesResponseSchema>

export const RankingItemSchema = z.object({
  id: z.number().int().describe('Candidate id, as given.'),
  score: z.number().describe('0–100 on one shared scale across all candidates.'),
})
export type RankingItem = z.infer<typeof RankingItemSchema>

export const RankingResponseSchema = z.object({
  ranking: z.array(RankingItemSchema).describe('Every candidate exactly once, best first.'),
})
export type RankingResponse = z.infer<typeof RankingResponseSchema>

/**
 * A clip in line terms, after validation: what a runner returns. Line numbers are
 * guaranteed to exist in the transcript and `startLine <= endLine`; times are added by
 * post-processing.
 */
export const LineClipSchema = z.object({
  startLine: z.number().int().nonnegative(),
  endLine: z.number().int().nonnegative(),
  score: z.number().min(0).max(100),
  title: z.string(),
  hook: z.string(),
  reason: z.string(),
  keywords: z.array(z.string()),
})
export type LineClip = z.infer<typeof LineClipSchema>
