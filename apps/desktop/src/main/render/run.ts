/**
 * Runs a render: checks free space, prepares the job folder (captions and fonts),
 * runs ffmpeg there with relative file names, and moves the finished file into place.
 * A cancelled or failed render leaves no partial file behind (v0.md §6).
 */
import fs from 'node:fs'
import path from 'node:path'
import { AppError } from '@shared/errors'
import { FfmpegStalledError, runFfmpeg } from '../media/ffmpeg'
import { CancelledError, ProcessError, runProcess } from '../media/process'
import { withFsRetry } from '../storage/atomic'
import {
  buildRenderPlan,
  estimateOutputBytes,
  type RenderInput,
  type RenderPlan,
  type SourceColor,
} from './plan'

/** Free space kept on top of the estimated output size. */
const DISK_MARGIN_BYTES = 200 * 1024 * 1024

/**
 * A render stops when ffmpeg's output time hasn't advanced for this long. Even the
 * software encoder on a weak laptop advances every few seconds; a hung encoder never does.
 */
export const RENDER_STALL_SEC = 120

/**
 * ffmpeg failed or stalled during the render, so the encoder may be to blame:
 * render/project.ts tries another one. Shown to the user as a generic error.
 */
export class RenderFailedError extends AppError {
  constructor(detail: string) {
    super('generic', detail)
    this.name = 'RenderFailedError'
  }
}

export interface RenderClipOptions extends Omit<RenderInput, 'output'> {
  ffmpeg: string
  /** Final file path (absolute). Written as a hidden temporary file, renamed at the end. */
  outFile: string
  /** A fresh per-job folder (absolute); created here and deleted afterwards. */
  jobDir: string
  signal?: AbortSignal
  /** 0–1 over the output duration. */
  onProgress?(fraction: number): void
  /** Overrides the free-space query (tests). */
  freeBytes?(dir: string): Promise<number>
  /** Overrides RENDER_STALL_SEC (tests). */
  stallSec?: number
}

export interface RenderResult {
  outFile: string
  durationSec: number
  elapsedSec: number
  plan: RenderPlan
}

export function partialName(outFile: string): string {
  const ext = path.extname(outFile) || '.mp4'
  return path.join(path.dirname(outFile), `.${path.basename(outFile, ext)}.partial${ext}`)
}

async function statfsFree(dir: string): Promise<number> {
  const s = await fs.promises.statfs(dir)
  return Number(s.bavail) * Number(s.bsize)
}

export async function renderClip(o: RenderClipOptions): Promise<RenderResult> {
  const t0 = Date.now()
  const outDir = path.dirname(o.outFile)
  const tmp = partialName(o.outFile)
  const plan = buildRenderPlan({ ...o, output: tmp })

  await fs.promises.mkdir(outDir, { recursive: true })
  const free = await (o.freeBytes ?? statfsFree)(outDir).catch(() => Number.POSITIVE_INFINITY)
  if (free < estimateOutputBytes(plan) + DISK_MARGIN_BYTES) {
    throw new AppError('diskFull', `render needs about ${estimateOutputBytes(plan)} bytes`)
  }

  await fs.promises.rm(o.jobDir, { recursive: true, force: true })
  await fs.promises.mkdir(o.jobDir, { recursive: true })
  try {
    for (const f of plan.files) {
      const dest = path.join(o.jobDir, ...f.path.split('/'))
      await fs.promises.mkdir(path.dirname(dest), { recursive: true })
      if ('content' in f) await fs.promises.writeFile(dest, f.content, 'utf8')
      else await fs.promises.copyFile(f.copyFrom, dest)
    }
    await runFfmpeg(o.ffmpeg, plan.args, {
      cwd: o.jobDir,
      signal: o.signal,
      durationSec: plan.durationSec,
      onProgress: (f) => o.onProgress?.(f),
      stallSec: o.stallSec ?? RENDER_STALL_SEC,
    })
    await withFsRetry(() => fs.promises.rename(tmp, o.outFile))
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {})
    if (err instanceof AppError || err instanceof CancelledError) throw err
    if (err instanceof ProcessError || err instanceof FfmpegStalledError) {
      throw new RenderFailedError(`render failed: ${err.message}`)
    }
    throw err
  } finally {
    await fs.promises.rm(o.jobDir, { recursive: true, force: true }).catch(() => {})
  }
  return {
    outFile: o.outFile,
    durationSec: plan.durationSec,
    elapsedSec: (Date.now() - t0) / 1000,
    plan,
  }
}

/** Color properties of a video stream, for the HDR/10-bit conversion in the plan. */
export async function probeColor(
  ffprobe: string,
  file: string,
  videoStream: number,
  signal?: AbortSignal,
): Promise<SourceColor> {
  const r = await runProcess(
    ffprobe,
    [
      '-v',
      'error',
      '-select_streams',
      String(videoStream),
      '-show_entries',
      'stream=pix_fmt,color_space,color_transfer,color_primaries',
      '-of',
      'json',
      file,
    ],
    { signal },
  )
  if (r.code !== 0) return {}
  try {
    const s = (JSON.parse(r.stdout) as { streams?: Record<string, string>[] }).streams?.[0] ?? {}
    return {
      pixFmt: s.pix_fmt,
      space: s.color_space,
      transfer: s.color_transfer,
      primaries: s.color_primaries,
    }
  } catch {
    return {}
  }
}
