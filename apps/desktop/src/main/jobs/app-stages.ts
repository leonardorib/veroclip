/**
 * The stages a project goes through in the app (design.md "Processing"):
 * download (links) → prepare (WAV) → transcribe → find clips → preview ("Optimizing for
 * editing": the preview copy + thumbnail, encoded alongside clip finding) → analyze
 * faces. Every stage is cached, so a resumed job skips finished work.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { TranscribeDetail } from '@shared/ipc'
import type { MainContext } from '../context'
import { runFindClipsStage, runnerFromSettings } from '../pipeline/find-clips-stage'
import { startLinkImport } from '../pipeline/import-link'
import { runAudioStage, runPreviewStage } from '../pipeline/ingest-stage'
import { createSampleRunner } from '../pipeline/sample-runner'
import { runTranscribeStage } from '../pipeline/transcribe-stage'
import type { HybridProgress } from '../transcription/hybrid'
import type { StageFn, StageName } from './queue'

/** Pluggable implementations that live in other modules (transcription, analysis, link download). */
export interface StageHooks {
  transcribe?: StageFn
  analyzeFaces?: StageFn
  download?: StageFn
}

/** The source hash of a link project whose download hasn't finished yet. */
export const PENDING_HASH = 'pending-download'

/** Link imports: the pinned yt-dlp downloads into the placeholder project (D-015). */
function downloadStage(ctx: MainContext, url: string, language: string): StageFn {
  return async (s) => {
    const weights = { probe: [0, 0.03], audio: [0.03, 0.25], video: [0.25, 1] } as const
    const handle = startLinkImport(ctx, {
      url,
      language,
      resumeProjectId: s.projectId,
      maxHeight: 1080,
      signal: s.signal,
      onProgress: (stage, f) => {
        const [a, b] = weights[stage]
        s.progress(a + (b - a) * f)
      },
    })
    await handle.done
    // The early audio-only download isn't needed once the video is in (we make our own WAV).
    const sourceDir = path.join(ctx.projects.folderOf(s.projectId), 'source')
    const final = (await ctx.projects.manifest(s.projectId)).source.path
    for (const f of await fs.promises.readdir(sourceDir).catch(() => [] as string[])) {
      if (f.startsWith('audio.') && `source/${f}` !== final) {
        await fs.promises.rm(path.join(sourceDir, f), { force: true })
      }
    }
  }
}

/**
 * The preview encode of one job: started by an earlier stage, awaited by its own.
 * Progress is remembered, so the waiting stage's bar starts where the encode already is.
 * A resumed job that skips clip finding (cached) starts the encode in `wait`.
 */
export function previewTask(
  ctx: MainContext,
  run: typeof runPreviewStage = runPreviewStage,
): {
  start(projectId: string, signal: AbortSignal): void
  wait(projectId: string, signal: AbortSignal, progress: (f: number) => void): Promise<void>
} {
  let done: Promise<unknown> | null = null
  let fraction = 0
  let listener: ((f: number) => void) | null = null
  const start = (projectId: string, signal: AbortSignal) => {
    if (done) return
    done = run(ctx, projectId, signal, (_, f) => {
      fraction = f
      listener?.(f)
    })
    // If clip finding fails first, nobody awaits this; the job's failure is reported there.
    done.catch(() => {})
  }
  return {
    start,
    async wait(projectId, signal, progress) {
      start(projectId, signal)
      listener = progress
      progress(fraction)
      await done
    },
  }
}

export function createStagesFor(ctx: MainContext, hooks: StageHooks) {
  return async (projectId: string): Promise<{ name: StageName; run: StageFn }[]> => {
    const manifest = await ctx.projects.manifest(projectId)
    const stages: { name: StageName; run: StageFn }[] = []
    if (manifest.source.kind === 'link' && manifest.source.hash === PENDING_HASH) {
      stages.push({
        name: 'download',
        run: hooks.download ?? downloadStage(ctx, manifest.source.url ?? '', manifest.language),
      })
    }
    stages.push({
      name: 'prepare',
      run: async (s) => {
        await runAudioStage(ctx, s.projectId, s.signal, (_, f) => s.progress(f))
      },
    })
    stages.push({
      name: 'transcribe',
      run:
        hooks.transcribe ??
        (async (s) => {
          // Alone: onnxruntime's threads slow down sharply next to heavy ffmpeg work
          // (plans/research/transcription.md).
          // With Groq, the processing view also shows each engine's share and why Groq
          // waits or stopped (D-025).
          let notice: TranscribeDetail['notice'] = null
          let last: HybridProgress | null = null
          const send = () =>
            last &&
            s.detail?.({
              cloudSec: last.cloudSec,
              localSec: last.localSec,
              totalSec: last.totalSec,
              notice,
            })
          await runTranscribeStage(ctx, s.projectId, s.signal, s.progress, {
            onDetail: (p) => {
              last = p
              send()
            },
            onNotice: (n) => {
              notice =
                n.kind === 'waiting' ? { ...n, at: Date.now() } : n.kind === 'stopped' ? n : null
              send()
            },
          })
        }),
    })
    // Clip finding mostly waits on the network, so the preview copy (needed by face
    // analysis and the editor) starts encoding with it. It is shown as its own step,
    // "Optimizing for editing", which picks up the encode already under way: on a long
    // video the encode takes far longer than the AI call, and a "Finding clips" bar
    // that can't see it looked stuck.
    const preview = previewTask(ctx)
    stages.push({
      name: 'findClips',
      run: async (s) => {
        const runner =
          process.env.VEROCLIP_TEST === '1' && process.env.VEROCLIP_SAMPLE_AI === '1'
            ? createSampleRunner()
            : await runnerFromSettings(ctx, ctx.secrets)
        preview.start(s.projectId, s.signal)
        await runFindClipsStage(ctx, s.projectId, runner, {
          signal: s.signal,
          onProgress: s.progress,
        })
      },
    })
    stages.push({
      name: 'preview',
      run: (s) => preview.wait(s.projectId, s.signal, s.progress),
    })
    if (hooks.analyzeFaces) stages.push({ name: 'analyzeFaces', run: hooks.analyzeFaces })
    return stages
  }
}
