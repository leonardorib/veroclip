/**
 * The app's "Analyzing faces" stage (design.md "Processing"): for every clip, camera
 * cuts, face tracks and the automatic layout plan (PLAN.md §5), merged into layout.json
 * so user-edited segments survive. Runs on clip ranges only (PLAN.md §4 "Efficiency").
 *
 * Default focus is "Everyone" (safe layouts only): on wide two-person podcast shots the
 * cautious active-speaker detector picked the wrong person 9 times out of 10
 * (plans/research/reframing.md), so D-014's fallback applies until the owner decides.
 */
import os from 'node:os'
import { AppError } from '@shared/errors'
import { ClipsFileSchema, type FaceDetector, LayoutFileSchema } from '@veroclip/core'
import { FaceAnalyzer } from '../analysis/face-window'
import { type LayoutRun, runLayoutStage } from '../analysis/stages'
import type { MainContext } from '../context'
import type { LogFields } from '../logging/logger'
import { CancelledError } from '../media/process'
import { readJson, writeJsonAtomic } from '../storage/atomic'
import { type FramingFile, projectFile } from '../storage/project-files'
import type { StageFn } from './queue'

export const DEFAULT_FOCUS = 'everyone' as const

const round1 = (n: number) => Math.round(n * 10) / 10

/**
 * What the log keeps of one clip's analysis: numbers only, no names or text (D-017).
 * Enough to see where a slow machine spends its time: each step's wall time, and inside
 * face tracking the detector, where it ran, and its time by caller.
 */
export function clipLogFields(
  run: Pick<LayoutRun, 'analyzedSec' | 'fps' | 'detector' | 'ms' | 'faces'>,
): LogFields {
  const s = run.faces.stats
  const fields: LogFields = {
    sourceSec: round1(run.analyzedSec),
    detector: run.detector,
    fps: run.fps,
    cached: s === null,
    shotsMs: run.ms.shots,
    facesMs: run.ms.faces,
    speechMs: run.ms.speech,
    planMs: run.ms.plan,
  }
  if (!s) return fields
  return {
    ...fields,
    delegate: s.delegate,
    // 'any' = no hardware decoding for this video here: slower, but it still works.
    ...(s.videoDecode ? { videoDecode: s.videoDecode } : {}),
    frames: s.analyzedFrames,
    decodedFrames: s.decodedFrames,
    pageMs: s.wallMs,
    setupMs: s.setupMs,
    detectMs: s.detectMs,
    readMs: s.readMs,
    mainMs: s.mainMs,
    tileMs: s.tileMs,
    roiMs: s.roiMs,
    tileRuns: s.tileRuns,
    roiRuns: s.roiRuns,
    msPerFrame: s.analyzedFrames ? round1(s.detectMs / s.analyzedFrames) : null,
  }
}

/** `detector` overrides the focus's detector for every clip (the dev CLI's switch). */
export function analyzeFacesStage(
  ctx: MainContext,
  opts: { detector?: FaceDetector } = {},
): StageFn {
  return async (s) => {
    const folder = ctx.projects.folderOf(s.projectId)
    const clips = await readJson(projectFile(folder, 'clips'), ClipsFileSchema)
    if (!clips?.clips.length) return
    const layouts = await readJson(projectFile(folder, 'layout'), LayoutFileSchema).catch(
      () => null,
    )
    const log = ctx.log.child('faces')
    const analyzer = new FaceAnalyzer(log)
    const started = Date.now()
    const total = { sourceSec: 0, analyzed: 0 }
    const framing: FramingFile = { tooSlow: [], failed: [], updatedAt: '' }
    let delegate: string | null = null
    let gpu: string | null = null
    try {
      const todo = clips.clips
      for (let i = 0; i < todo.length; i++) {
        const clip = todo[i]!
        const stored = layouts?.clips[clip.id]
        try {
          const run = await runLayoutStage(
            ctx,
            s.projectId,
            {
              key: clip.id,
              ranges: clip.ranges.map(([a, b]) => [a, b] as [number, number]),
              focus: stored?.focus ?? DEFAULT_FOCUS,
              aspect: stored?.aspect ?? '9:16',
              ...(stored?.allowed ? { allowed: stored.allowed } : {}),
              ...(opts.detector ? { detector: opts.detector } : {}),
            },
            analyzer,
            {
              signal: s.signal,
              onProgress: (stage, f) => {
                // Face tracking is most of the work; shots and planning are quick.
                if (stage === 'faces') s.progress((i + f) / todo.length)
              },
            },
          )
          log.info('clip analyzed', { index: i, ...clipLogFields(run) })
          if (run.faces.stats) {
            total.sourceSec += run.analyzedSec
            total.analyzed++
            delegate = run.faces.stats.delegate
            gpu = run.faces.stats.gpu ?? gpu
          }
        } catch (err) {
          if (s.signal.aborted || err instanceof CancelledError) throw err
          // One clip failing must not hide every clip behind a failed project: this one
          // keeps the centered default layout (still editable), and the next run of the
          // stage analyzes it again, since nothing was cached for it.
          if (err instanceof AppError && err.code === 'faceAnalysisTooSlow') {
            // Out of time: this computer is the problem, not the clip, so the clips left
            // would each wait out their own limit. They keep the default layout too.
            const skipped = todo.slice(i).map((c) => c.id)
            framing.tooSlow.push(...skipped)
            ctx.log.warn(
              'face analysis too slow here; the remaining clips keep the default layout',
              {
                index: i,
                skipped: skipped.length,
              },
            )
            s.progress(1)
            break
          }
          framing.failed.push(clip.id)
          ctx.log.warn(
            'face analysis failed for a clip; it keeps the default layout',
            { index: i },
            err,
          )
        }
        s.progress((i + 1) / todo.length)
      }
      framing.updatedAt = new Date().toISOString()
      await writeJsonAtomic(projectFile(folder, 'framing'), framing)
      const seconds = (Date.now() - started) / 1000
      log.info('faces stage done', {
        clips: todo.length,
        analyzed: total.analyzed,
        failed: framing.failed.length,
        tooSlow: framing.tooSlow.length,
        seconds: round1(seconds),
        sourceSec: round1(total.sourceSec),
        // Seconds of work per second of analyzed source (the clips' share only).
        rtf: total.sourceSec > 0 ? Math.round((seconds / total.sourceSec) * 1000) / 1000 : null,
        delegate,
        gpu,
        cores: os.cpus().length,
      })
    } finally {
      analyzer.dispose()
    }
  }
}
