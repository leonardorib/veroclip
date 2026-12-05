/**
 * The analysis stages of a project (M3): shots (6), faces (7) and the layout plan (8).
 * They run only on the analyzed ranges (clip ranges plus padding, PLAN.md §4) and are
 * cached incrementally: a cached result keeps the ranges it covers, and a new request
 * analyzes only what's missing. Results are files in the project folder, written
 * atomically (D-019); a stamp per stage invalidates them when the source or the stage
 * version changes.
 */
import fs from 'node:fs'
import path from 'node:path'
import { AppError } from '@shared/errors'
import {
  type AspectId,
  type ClipLayout,
  ClipsFileSchema,
  type FaceDetector,
  type FaceFrame,
  type FacesFile,
  FacesFileSchema,
  type Focus,
  LAYOUT_KINDS,
  type LayoutFile,
  LayoutFileSchema,
  type LayoutKind,
  type LayoutPlan,
  mergeLayouts,
  missingRanges,
  normalizeRanges,
  type PlannerOptions,
  paddedRanges,
  planLayoutDetailed,
  type Range,
  SCHEMA_VERSION,
  type ShotsFile,
  ShotsFileSchema,
} from '@veroclip/core'
import type { MainContext } from '../context'
import { mediaUrl } from '../media-protocol'
import { runAudioStage, runPreviewStage } from '../pipeline/ingest-stage'
import { mediaTools } from '../pipeline/media'
import { isStageFresh, markStageDone, stageKey } from '../pipeline/stages'
import { readJson, writeJsonAtomic } from '../storage/atomic'
import { PROJECT_FILES, projectFile } from '../storage/project-files'
import type { FaceAnalyzer, FaceJobResult } from './face-window'
import { detectCuts, SCENE_THRESHOLD } from './shots'
import { detectSpeech, speechFromTranscript } from './speech'

const SHOTS_VERSION = 1
/**
 * 3: version 2 could cache empty results for clips analyzed after a clip later in the
 * source (the landmarker clock went backwards), so those must be analyzed again.
 */
const FACES_VERSION = 3
export interface FaceSetup {
  detector: FaceDetector
  /** Sampling rate (frames per source second). */
  fps: number
}

/**
 * How faces are found, by the clip's focus (D-026). "Everyone" needs where faces sit in
 * each shot: YuNet finds small faces in wide shots that MediaPipe misses, and on a
 * reference podcast's 20 clips the planner's layouts were the same from 10 down to 2 fps
 * (research/reframing.md, 2026-11-11). "Speaker" reads MediaPipe's `jawOpen` over 1.5 s
 * windows (D-014), so it keeps 10 fps until that's measured at lower rates.
 */
export const FACE_SETUP: Readonly<Record<Focus, FaceSetup>> = {
  everyone: { detector: 'yunet', fps: 3 },
  speaker: { detector: 'mediapipe', fps: 10 },
}

/** Every rate a faces cache may have been written at (10 fps before 2026-11-11). */
const FACE_RATES = [10, 3]

/**
 * The rates whose cached faces serve a request at `fps`: the same rate or a denser one.
 * Densest first.
 */
export function usableFaceRates(fps: number): number[] {
  return FACE_RATES.filter((r) => r >= fps).sort((a, b) => b - a)
}

/**
 * The stage stamp of a faces cache. A cache serves only requests for its own detector;
 * MediaPipe's keeps the form it had before D-026, so clips analyzed then stay cached.
 */
export function facesStamp(hash: string, fps: number, detector: FaceDetector): string {
  return detector === 'mediapipe'
    ? stageKey({ hash, v: FACES_VERSION, fps })
    : stageKey({ hash, v: FACES_VERSION, fps, detector })
}

type Progress = (stage: string, fraction: number) => void

async function sourceHash(ctx: MainContext, id: string): Promise<string> {
  return (await ctx.projects.manifest(id)).source.hash
}

async function duration(ctx: MainContext, id: string): Promise<number> {
  return (await ctx.projects.manifest(id)).media?.durationSec ?? Number.POSITIVE_INFINITY
}

/** A safe file-name key for per-clip results (clip ids, `adhoc-…`). */
export function analysisKey(key: string): string {
  if (!/^[A-Za-z0-9_.-]{1,80}$/.test(key) || key.startsWith('.')) {
    throw new AppError('generic', 'invalid analysis key')
  }
  return key
}

export function adhocKey(ranges: readonly Range[]): string {
  const r = normalizeRanges(ranges)
  const first = r[0]
  const last = r[r.length - 1]
  if (!first || !last) throw new AppError('generic', 'no ranges')
  return `adhoc-${first[0].toFixed(1)}-${last[1].toFixed(1)}${r.length > 1 ? `-${r.length}r` : ''}`
}

// ─── Shots ────────────────────────────────────────────────────────────────────

export async function runShotsStage(
  ctx: MainContext,
  id: string,
  analyzed: readonly Range[],
  options: { signal?: AbortSignal; onProgress?: Progress } = {},
): Promise<ShotsFile> {
  const folder = ctx.projects.folderOf(id)
  const file = projectFile(folder, 'shots')
  const hash = await sourceHash(ctx, id)
  const key = stageKey({ hash, v: SHOTS_VERSION, threshold: SCENE_THRESHOLD })
  const fresh = await isStageFresh(folder, 'shots', key, [file])
  const cached = fresh ? await readJson(file, ShotsFileSchema).catch(() => null) : null
  const missing = missingRanges(analyzed, cached?.analyzed ?? [])
  if (cached && missing.length === 0) return cached

  const preview = await runPreviewStage(ctx, id, options.signal)
  const tools = await mediaTools(ctx)
  const cuts = await detectCuts(tools.ffmpeg, preview, missing, {
    signal: options.signal,
    onRange: (n) => options.onProgress?.('shots', n / missing.length),
  })
  const result: ShotsFile = ShotsFileSchema.parse({
    version: SCHEMA_VERSION,
    sourceHash: hash,
    analyzed: normalizeRanges([...(cached?.analyzed ?? []), ...missing]),
    cuts: [...new Set([...(cached?.cuts ?? []), ...cuts])].sort((a, b) => a - b),
  })
  await writeJsonAtomic(file, result)
  await markStageDone(folder, 'shots', key)
  return result
}

// ─── Faces ────────────────────────────────────────────────────────────────────

function facesFile(folder: string, key: string): string {
  return path.join(folder, PROJECT_FILES.facesDir, `${analysisKey(key)}.json`)
}

/** The stored face tracks of a clip (or ad-hoc key), or null. */
export async function readFacesFile(
  ctx: MainContext,
  id: string,
  key: string,
): Promise<FacesFile | null> {
  return readJson(facesFile(ctx.projects.folderOf(id), key), FacesFileSchema).catch(() => null)
}

export interface FacesRun {
  faces: FacesFile
  /** Stats of the face job when one ran (not when everything was cached). */
  stats: FaceJobResult['stats'] | null
}

export async function runFacesStage(
  ctx: MainContext,
  id: string,
  key: string,
  analyzed: readonly Range[],
  analyzer: FaceAnalyzer,
  options: { signal?: AbortSignal; onProgress?: Progress; setup?: FaceSetup } = {},
): Promise<FacesRun> {
  const folder = ctx.projects.folderOf(id)
  const file = facesFile(folder, key)
  const stage = `faces-${analysisKey(key)}`
  const hash = await sourceHash(ctx, id)
  const { detector, fps } = options.setup ?? FACE_SETUP.everyone
  let cached: FacesFile | null = null
  for (const rate of usableFaceRates(fps)) {
    if (await isStageFresh(folder, stage, facesStamp(hash, rate, detector), [file])) {
      cached = await readJson(file, FacesFileSchema).catch(() => null)
      break
    }
  }
  const missing = missingRanges(analyzed, cached?.analyzed ?? [])
  if (cached && missing.length === 0) return { faces: cached, stats: null }

  await runPreviewStage(ctx, id, options.signal)
  // Small-face discovery restarts on each camera cut.
  const shots = await runShotsStage(ctx, id, analyzed, options)
  const result = await analyzer.analyze(
    {
      url: mediaUrl(id, PROJECT_FILES.preview),
      ranges: missing,
      cuts: shots.cuts,
      smallFaces: true,
      fps,
      maxFaces: 4,
      gpu: true,
      detector,
    },
    { signal: options.signal, onProgress: (f) => options.onProgress?.('faces', f) },
  )
  const byTime = new Map<number, FaceFrame>()
  for (const f of cached?.frames ?? []) byTime.set(f.t, f)
  for (const f of result.frames) byTime.set(f.t, f)
  const faces: FacesFile = FacesFileSchema.parse({
    version: SCHEMA_VERSION,
    sourceHash: hash,
    // Ranges added now are at `fps`; a cached part is at `fps` or denser.
    fps,
    detector,
    frameSize: result.stats.frameSize,
    analyzed: normalizeRanges([...(cached?.analyzed ?? []), ...missing]),
    frames: [...byTime.values()].sort((a, b) => a.t - b.t),
  })
  await writeJsonAtomic(file, faces)
  await markStageDone(folder, stage, facesStamp(hash, fps, detector))
  return { faces, stats: result.stats }
}

// ─── Speech ───────────────────────────────────────────────────────────────────

export async function speechRegions(
  ctx: MainContext,
  id: string,
  analyzed: readonly Range[],
  signal?: AbortSignal,
): Promise<{ speech: Range[]; source: 'transcript' | 'silencedetect' }> {
  const folder = ctx.projects.folderOf(id)
  const fromTranscript = await speechFromTranscript(projectFile(folder, 'transcript'))
  if (fromTranscript) return { speech: fromTranscript, source: 'transcript' }
  const wav = await runAudioStage(ctx, id, signal)
  const tools = await mediaTools(ctx)
  return {
    speech: await detectSpeech(tools.ffmpeg, wav, analyzed, signal),
    source: 'silencedetect',
  }
}

// ─── Layout ───────────────────────────────────────────────────────────────────

export async function clipRanges(ctx: MainContext, id: string, clipId: string): Promise<Range[]> {
  const file = projectFile(ctx.projects.folderOf(id), 'clips')
  const clips = fs.existsSync(file) ? await readJson(file, ClipsFileSchema) : null
  const clip = clips?.clips.find((c) => c.id === clipId)
  if (!clip) throw new AppError('generic', `no clip ${clipId}`)
  return clip.ranges
}

export interface LayoutRequest {
  key: string
  ranges: Range[]
  focus: Focus
  aspect: AspectId
  allowed?: LayoutKind[]
  /** Planner tuning (dev CLI). */
  options?: Partial<PlannerOptions>
  /** Another detector than the focus's (the dev CLI's `--detector`, for comparisons). */
  detector?: FaceDetector
}

export interface LayoutRun {
  layout: ClipLayout
  plan: LayoutPlan
  shots: ShotsFile
  faces: FacesRun
  speechSource: 'transcript' | 'silencedetect'
  /** Source seconds analyzed (the clip's ranges plus padding), and how faces were found. */
  analyzedSec: number
  fps: number
  detector: FaceDetector
  /** Wall time of each step (ms), for the log. */
  ms: { shots: number; faces: number; speech: number; plan: number }
}

/** Runs shots → faces → plan for one clip and merges the plan into `layout.json`. */
export async function runLayoutStage(
  ctx: MainContext,
  id: string,
  req: LayoutRequest,
  analyzer: FaceAnalyzer,
  /** `save: false` leaves layout.json alone (the editor merges and saves the result). */
  options: { signal?: AbortSignal; onProgress?: Progress; save?: boolean } = {},
): Promise<LayoutRun> {
  const manifest = await ctx.projects.manifest(id)
  const media = manifest.media
  if (!media) throw new AppError('generic', 'project has no media info')
  const analyzed = paddedRanges(req.ranges, undefined, await duration(ctx, id))
  const setup: FaceSetup = {
    ...FACE_SETUP[req.focus],
    ...(req.detector ? { detector: req.detector } : {}),
  }
  let t = Date.now()
  const lap = () => {
    const now = Date.now()
    const ms = now - t
    t = now
    return ms
  }
  const shots = await runShotsStage(ctx, id, analyzed, options)
  const shotsMs = lap()
  const faces = await runFacesStage(ctx, id, req.key, analyzed, analyzer, { ...options, setup })
  const facesMs = lap()
  const { speech, source } = await speechRegions(ctx, id, analyzed, options.signal)
  const speechMs = lap()
  const plan = planLayoutDetailed({
    ranges: req.ranges,
    cuts: shots.cuts,
    faces: faces.faces.frames,
    speech,
    source: { width: media.width, height: media.height },
    aspect: req.aspect,
    focus: req.focus,
    allowed: req.allowed ?? [...LAYOUT_KINDS],
    options: req.options,
  })

  const folder = ctx.projects.folderOf(id)
  const file = projectFile(folder, 'layout')
  const existing: LayoutFile | null = fs.existsSync(file)
    ? await readJson(file, LayoutFileSchema).catch(() => null)
    : null
  const layout = mergeLayouts(existing?.clips[req.key], plan.layout, req.ranges)
  const next: LayoutFile = LayoutFileSchema.parse({
    version: SCHEMA_VERSION,
    sourceHash: manifest.source.hash,
    clips: {
      ...(existing && existing.sourceHash === manifest.source.hash ? existing.clips : {}),
      [req.key]: layout,
    },
  })
  if (options.save !== false) await writeJsonAtomic(file, next)
  return {
    layout,
    plan,
    shots,
    faces,
    speechSource: source,
    analyzedSec: analyzed.reduce((a, [s, e]) => a + (e - s), 0),
    fps: setup.fps,
    detector: setup.detector,
    ms: { shots: shotsMs, faces: facesMs, speech: speechMs, plan: lap() },
  }
}
