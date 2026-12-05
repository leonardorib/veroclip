/**
 * Render commands for the dev CLI (M3/M4):
 *
 *   pnpm cli render <project-id> (--clip <id> | --ranges 900-960,975.5-1010)
 *       [--aspect 9:16|1:1|4:5] [--layout single|split|fit] [--cx 0.5]
 *       [--quality high|standard] [--captions <template-id> | --no-captions]
 *       [--layout-file clip-layout.json] [--fake-words] [--out file.mp4]
 *   pnpm cli contact-sheet <video> [--every 2] [--cols 4] [--width 270] [--out sheet.png]
 *
 * Without a layout in `layout.json` for the clip (or with --layout/--cx), the clip gets
 * one segment over its whole span. Captions use `transcript.json` when it exists;
 * `--fake-words` uses a synthetic PT-BR word list instead, to check the burn-in.
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { DEFAULT_TEMPLATE_ID, getTemplate } from '@veroclip/captions'
import {
  type AspectId,
  AspectIdSchema,
  type ClipLayout,
  ClipLayoutSchema,
  ClipsFileSchema,
  type CropCenter,
  clipBounds,
  LayoutFileSchema,
  type LayoutKind,
  LayoutKindSchema,
  normalizeRanges,
  type Range,
  TranscriptSchema,
  type Word,
} from '@veroclip/core'
import type { MainContext } from '../context'
import { probeFile } from '../media/probe'
import { mediaTools } from '../pipeline/media'
import { CONTACT_SHEET_DEFAULTS, makeContactSheet } from '../render/contact-sheet'
import type { QualityId } from '../render/plan'
import { renderProjectClip } from '../render/project'
import { readJson } from '../storage/atomic'
import { projectFile } from '../storage/project-files'
import { registerCliCommand } from './index'
import { progressPrinter } from './progress'

export function parseRanges(text: string): Range[] {
  const ranges = text.split(',').map((part) => {
    const m = /^\s*(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*$/.exec(part)
    if (!m) throw new Error(`Bad range "${part}" (expected start-end in seconds, e.g. 900-960)`)
    const r: Range = [Number(m[1]), Number(m[2])]
    if (r[1] <= r[0]) throw new Error(`Range "${part}" ends before it starts`)
    return r
  })
  return normalizeRanges(ranges)
}

export function defaultCrops(layout: LayoutKind, cx = 0.5): CropCenter[] {
  if (layout === 'single') return [{ cx, cy: 0.5 }]
  if (layout === 'split')
    return [
      { cx: 0.25, cy: 0.5 },
      { cx: 0.75, cy: 0.5 },
    ]
  return []
}

/** One segment over the clip's whole span. */
export function defaultLayout(
  ranges: readonly Range[],
  aspect: AspectId,
  layout: LayoutKind,
  cx?: number,
): Pick<ClipLayout, 'aspect' | 'segments'> {
  const [start, end] = clipBounds(ranges) ?? [0, 1]
  return {
    aspect,
    segments: [{ start, end, layout, crops: defaultCrops(layout, cx), source: 'user' }],
  }
}

const FAKE_TEXT =
  'Olá, João! Ação já: hoje a gente vai falar de música, cinema e ciência. ' +
  'Você acha que o café está pronto? Eu acho que não, mas vamos ver. ' +
  'É isso aí, pessoal, até a próxima!'

/** A synthetic word list over the clip's source span, for testing the burn-in. */
export function fakeWords(ranges: readonly Range[]): Word[] {
  const [start, end] = clipBounds(ranges) ?? [0, 0]
  const tokens = FAKE_TEXT.split(/\s+/)
  const words: Word[] = []
  let t = start + 0.2
  for (let i = 0; t < end - 0.3; i++) {
    const text = tokens[i % tokens.length]!
    const d = 0.18 + 0.04 * Math.min(8, text.length)
    words.push({ text, start: t, end: t + d })
    t += d + (/[.!?]$/.test(text) ? 0.45 : 0.06)
  }
  return words
}

registerCliCommand('render', {
  summary: 'Render a clip to MP4 (layout, captions, H.264 via the detected encoder)',
  usage:
    'render <project-id> (--clip <id> | --ranges 900-960,975.5-1010) [--aspect 9:16|1:1|4:5] ' +
    '[--layout single|split|fit] [--cx 0.5] [--quality high|standard] ' +
    '[--captions <template-id> | --no-captions] [--layout-file <ClipLayout.json>] [--fake-words] ' +
    '[--out file.mp4]',
  async run(ctx: MainContext, argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        clip: { type: 'string' },
        ranges: { type: 'string' },
        aspect: { type: 'string' },
        layout: { type: 'string' },
        'layout-file': { type: 'string' },
        cx: { type: 'string' },
        quality: { type: 'string', default: 'high' },
        captions: { type: 'string' },
        'no-captions': { type: 'boolean' },
        'fake-words': { type: 'boolean' },
        out: { type: 'string' },
      },
    })
    const id = positionals[0]
    if (!id || (!values.clip && !values.ranges)) return 2
    const folder = ctx.projects.folderOf(id)
    if (!fs.existsSync(folder)) throw new Error(`No project ${id}`)

    const clipsFile = await readJson(projectFile(folder, 'clips'), ClipsFileSchema).catch(
      () => null,
    )
    const clip = values.clip ? clipsFile?.clips.find((c) => c.id === values.clip) : undefined
    if (values.clip && !clip) throw new Error(`No clip ${values.clip} in clips.json`)
    const ranges = values.ranges ? parseRanges(values.ranges) : normalizeRanges(clip!.ranges)

    const quality = values.quality as QualityId
    if (quality !== 'high' && quality !== 'standard') throw new Error('--quality high|standard')
    const layoutFile = clip
      ? await readJson(projectFile(folder, 'layout'), LayoutFileSchema).catch(() => null)
      : null
    const saved = values['layout-file']
      ? ClipLayoutSchema.parse(
          JSON.parse(await fs.promises.readFile(values['layout-file'], 'utf8')),
        )
      : clip
        ? layoutFile?.clips[clip.id]
        : undefined
    const aspect = AspectIdSchema.parse(values.aspect ?? saved?.aspect ?? '9:16')
    const cx = values.cx !== undefined ? Number(values.cx) : undefined
    if (cx !== undefined && !(cx >= 0 && cx <= 1)) throw new Error('--cx must be between 0 and 1')
    const layout =
      saved && !values.layout && cx === undefined
        ? { aspect, segments: saved.segments }
        : defaultLayout(ranges, aspect, LayoutKindSchema.parse(values.layout ?? 'single'), cx)
    if (!saved || values.layout || cx !== undefined)
      console.error(saved ? 'Overriding the saved layout' : 'No saved layout: one segment')

    let words: Word[] | null = null
    if (!values['no-captions']) {
      if (values['fake-words']) words = fakeWords(ranges)
      else {
        const transcript = await readJson(projectFile(folder, 'transcript'), TranscriptSchema)
          .then((t) => t)
          .catch(() => null)
        if (transcript) words = transcript.words
        else console.error('No transcript.json: rendering without captions (try --fake-words)')
      }
    }
    const templateId = values.captions ?? clip?.captions?.templateId ?? DEFAULT_TEMPLATE_ID
    getTemplate(templateId)

    const name = `${clip?.id ?? `r${Math.round(ranges[0]![0])}`}-${aspect.replace(':', 'x')}-${layout.segments.length === 1 ? layout.segments[0]!.layout : 'auto'}-${quality}${words ? `-${templateId}` : ''}.mp4`
    const outFile = path.resolve(values.out ?? path.join(folder, 'exports', name))

    const p = progressPrinter()
    const result = await renderProjectClip(ctx, {
      projectId: id,
      ranges,
      layout,
      quality,
      captions: words
        ? {
            words,
            settings: {
              templateId,
              style: clip?.captions?.style ?? {},
              textEdits: clip?.captions?.textEdits ?? {},
            },
            keywords: clip?.keywords,
          }
        : null,
      outFile,
      onProgress: (f) => p.update('render', f),
    })
    p.done()
    console.log(
      JSON.stringify({
        out: result.outFile,
        durationSec: result.durationSec,
        renderSec: result.elapsedSec,
        speed: Math.round((result.durationSec / result.elapsedSec) * 100) / 100,
        size: result.plan.size,
        fps: result.plan.fps,
        videoKbps: result.plan.videoBitrateKbps,
        pieces: result.plan.pieces.map((x) => [x.srcStart, x.srcEnd, x.layout]),
        captions: words ? templateId : null,
      }),
    )
    return 0
  },
})

registerCliCommand('contact-sheet', {
  summary: 'Make a grid of frames from a video (for reviewing renders)',
  usage: 'contact-sheet <video> [--every 2] [--cols 4] [--width 270] [--out sheet.png]',
  async run(ctx, argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        every: { type: 'string' },
        cols: { type: 'string' },
        width: { type: 'string' },
        out: { type: 'string' },
      },
    })
    const video = positionals[0]
    if (!video) return 2
    const tools = await mediaTools(ctx)
    const probe = await probeFile(tools.ffprobe, video)
    const out = path.resolve(values.out ?? `${video.replace(/\.[^./\\]+$/, '')}.sheet.png`)
    await makeContactSheet(tools.ffmpeg, video, probe.info.durationSec, out, {
      every: values.every ? Number(values.every) : CONTACT_SHEET_DEFAULTS.every,
      cols: values.cols ? Number(values.cols) : CONTACT_SHEET_DEFAULTS.cols,
      width: values.width ? Number(values.width) : CONTACT_SHEET_DEFAULTS.width,
    })
    console.log(JSON.stringify({ out }))
    return 0
  },
})
