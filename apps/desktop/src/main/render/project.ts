/**
 * Rendering a clip of a project: the export entry point shared by the dev CLI and
 * the app. It resolves the source, probes it, generates the captions on the output
 * timeline and runs the render.
 */
import fs from 'node:fs'
import path from 'node:path'
import { AppError } from '@shared/errors'
import { generateAss, getTemplate } from '@veroclip/captions'
import {
  type CaptionSettings,
  type ClipLayout,
  normalizeRanges,
  type Range,
  scaledOutputSize,
  type Word,
} from '@veroclip/core'
import { app } from 'electron'
import type { MainContext } from '../context'
import { probeFile } from '../media/probe'
import { fallbackEncoder, mediaTools } from '../pipeline/media'
import { PROJECT_FILES } from '../storage/project-files'
import { renderWithFallback } from './fallback'
import { captionFontFiles, captionFontsDir } from './fonts'
import { QUALITY_SCALES, type QualityId } from './plan'
import { probeColor, type RenderResult, renderClip } from './run'

export interface ProjectRenderOptions {
  projectId: string
  ranges: readonly Range[]
  layout: Pick<ClipLayout, 'aspect' | 'segments'>
  quality: QualityId
  /** Words in source time plus the clip's caption settings; null renders without captions. */
  captions: {
    words: readonly Word[]
    settings: Pick<CaptionSettings, 'templateId' | 'style' | 'textEdits'>
    keywords?: readonly string[]
  } | null
  outFile: string
  signal?: AbortSignal
  onProgress?(fraction: number): void
}

export async function projectSourcePath(ctx: MainContext, id: string): Promise<string> {
  const manifest = await ctx.projects.manifest(id)
  const source =
    manifest.source.kind === 'file'
      ? manifest.source.path
      : path.join(ctx.projects.folderOf(id), manifest.source.path)
  if (!fs.existsSync(source)) throw new AppError('fileNotFound', 'source video missing')
  ctx.scrubber.addRedaction(path.basename(source))
  return source
}

export async function renderProjectClip(
  ctx: MainContext,
  o: ProjectRenderOptions,
): Promise<RenderResult> {
  const source = await projectSourcePath(ctx, o.projectId)
  const tools = await mediaTools(ctx)
  const probe = await probeFile(tools.ffprobe, source, o.signal)
  const color = await probeColor(tools.ffprobe, source, probe.videoStream, o.signal)
  const ranges = normalizeRanges(o.ranges)

  let captions = null
  if (o.captions) {
    const output = scaledOutputSize(o.layout.aspect, QUALITY_SCALES[o.quality])
    const ass = generateAss({
      template: getTemplate(o.captions.settings.templateId),
      style: o.captions.settings.style,
      words: o.captions.words,
      ranges,
      output,
      keywords: o.captions.keywords,
      textEdits: o.captions.settings.textEdits,
    })
    captions = {
      ass,
      fontsDir: captionFontsDir({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
      }),
      fontFiles: captionFontFiles(),
    }
  }

  const folder = ctx.projects.folderOf(o.projectId)
  const jobDir = path.join(
    folder,
    PROJECT_FILES.jobsDir,
    `render-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
  )
  // When the encoder fails or hangs on this clip, it's tried again with another (D-012).
  const { result, encoder } = await renderWithFallback({
    encoder: tools.encoder,
    signal: o.signal,
    render: (encoder) =>
      renderClip({
        ffmpeg: tools.ffmpeg,
        source,
        info: probe.info,
        streams: { video: probe.videoStream, audio: probe.audioStream },
        videoStartSec: probe.videoStartSec,
        ranges,
        layout: o.layout,
        quality: o.quality,
        encoder,
        captions,
        color,
        outFile: o.outFile,
        jobDir,
        signal: o.signal,
        onProgress: o.onProgress,
      }),
    fallback: (failed) => fallbackEncoder(ctx, failed),
    onRetry: (failed, next, err) =>
      ctx.log.warn('render failed; trying another encoder', { failed, next }, err),
  })
  ctx.log.info('rendered a clip', {
    durationSec: result.durationSec,
    elapsedSec: result.elapsedSec,
    encoder,
    size: `${result.plan.size.width}x${result.plan.size.height}`,
    pieces: result.plan.pieces.length,
    ranges: ranges.length,
  })
  return result
}
