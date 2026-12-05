/**
 * Analysis and layout commands (M3), each re-runnable on cached inputs:
 *
 *   pnpm cli shots <project> --ranges 600-660,900-960
 *   pnpm cli faces <project> --ranges 600-660 [--key <name>]
 *   pnpm cli layout <project> (--clip <id> | --ranges …) [--focus speaker|everyone]
 *                   [--aspect 9:16] [--allowed single,split,fit] [--dump <file.json>]
 *   pnpm cli layout-sheet <project> (--clip <id> | --ranges …) [--out <dir>] [--focus …]
 *
 * Ranges are seconds or m:ss, comma-separated. `--ranges` without `--clip` stores the
 * layout under an ad-hoc id such as `adhoc-600.0-660.0`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import {
  type AspectId,
  AspectIdSchema,
  ClipsFileSchema,
  DEFAULT_PLANNER_OPTIONS,
  type FaceDetector,
  FaceDetectorSchema,
  FocusSchema,
  LAYOUT_KINDS,
  LayoutFileSchema,
  type LayoutKind,
  LayoutKindSchema,
  type PlannerOptions,
  paddedRanges,
  parseRangesArg,
  type Range,
} from '@veroclip/core'
import { app } from 'electron'
import { FaceAnalyzer } from '../analysis/face-window'
import { renderLayoutSheet } from '../analysis/layout-sheet'
import {
  adhocKey,
  clipRanges,
  FACE_SETUP,
  readFacesFile,
  runFacesStage,
  runLayoutStage,
  runShotsStage,
} from '../analysis/stages'
import type { MainContext } from '../context'
import { analyzeFacesStage } from '../jobs/analyze-stage'
import { mediaTools } from '../pipeline/media'
import { readJson } from '../storage/atomic'
import { projectFile } from '../storage/project-files'
import { registerCliCommand } from './index'
import { resolveProject } from './pipeline-commands'
import { progressPrinter } from './progress'

const rangeOptions = {
  ranges: { type: 'string' },
  clip: { type: 'string' },
  key: { type: 'string' },
  lang: { type: 'string' },
} as const

async function target(
  ctx: MainContext,
  values: { ranges?: string; clip?: string; key?: string },
  id: string,
): Promise<{ key: string; ranges: Range[] }> {
  if (values.clip) return { key: values.clip, ranges: await clipRanges(ctx, id, values.clip) }
  if (!values.ranges) throw new Error('pass --clip <id> or --ranges a-b,c-d')
  const ranges = parseRangesArg(values.ranges)
  return { key: values.key ?? adhocKey(ranges), ranges }
}

async function durationOf(ctx: MainContext, id: string): Promise<number> {
  return (await ctx.projects.manifest(id)).media?.durationSec ?? Number.POSITIVE_INFINITY
}

registerCliCommand('shots', {
  summary: 'Detect camera cuts on ranges of the preview copy (shots.json)',
  usage: 'shots <project> --ranges a-b,c-d',
  async run(ctx, argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: rangeOptions,
    })
    if (!positionals[0]) return 2
    const id = await resolveProject(ctx, positionals[0], values.lang)
    const { ranges } = await target(ctx, values, id)
    const t0 = Date.now()
    const shots = await runShotsStage(ctx, id, paddedRanges(ranges, 0, await durationOf(ctx, id)))
    const inside = shots.cuts.filter((c) => ranges.some(([s, e]) => c >= s && c < e))
    console.log(JSON.stringify({ id, sec: (Date.now() - t0) / 1000, cuts: inside }))
    return 0
  },
})

registerCliCommand('faces', {
  summary: 'Track faces on ranges in the hidden analysis window (faces/<key>.json)',
  usage:
    'faces <project> (--clip <id> | --ranges a-b,…) [--key <name>] [--fps <n>] [--detector yunet|mediapipe]',
  async run(ctx, argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { ...rangeOptions, fps: { type: 'string' }, detector: { type: 'string' } },
    })
    if (!positionals[0]) return 2
    const fps = values.fps === undefined ? FACE_SETUP.everyone.fps : Number(values.fps)
    if (!Number.isFinite(fps) || fps <= 0 || fps > 30) throw new Error('--fps must be 0–30')
    const detector = detectorArg(values.detector) ?? FACE_SETUP.everyone.detector
    const id = await resolveProject(ctx, positionals[0], values.lang)
    const { key, ranges } = await target(ctx, values, id)
    const analyzer = new FaceAnalyzer(ctx.log.child('faces'))
    const p = progressPrinter()
    try {
      const t0 = Date.now()
      const run = await runFacesStage(
        ctx,
        id,
        key,
        paddedRanges(ranges, undefined, await durationOf(ctx, id)),
        analyzer,
        { onProgress: (s, f) => p.update(s, f), setup: { detector, fps } },
      )
      p.done()
      const wall = (Date.now() - t0) / 1000
      const frames = run.faces.frames
      const withFaces = frames.filter((f) => f.faces.length > 0).length
      const s = run.stats
      console.log(
        JSON.stringify({
          id,
          key,
          frames: frames.length,
          framesWithFaces: withFaces,
          wallSec: wall,
          stats: s,
          analyzedFps: s ? Math.round((s.analyzedFrames / (s.wallMs / 1000)) * 10) / 10 : null,
          detectMsPerFrame: s ? Math.round((s.detectMs / s.analyzedFrames) * 10) / 10 : null,
          mainRssMB: Math.round(process.memoryUsage().rss / 1e6),
          // Working set per Electron process (the hidden window is a renderer and uses the GPU process).
          processesMB: app
            .getAppMetrics()
            .map((m) => `${m.type}:${Math.round(m.memory.workingSetSize / 1024)}`),
        }),
      )
      return 0
    } finally {
      analyzer.dispose()
    }
  },
})

/** `--detector`: the dev switch between the face detectors (D-026). */
function detectorArg(text: string | undefined): FaceDetector | undefined {
  return text === undefined ? undefined : FaceDetectorSchema.parse(text)
}

function layoutOptions() {
  return {
    ...rangeOptions,
    detector: { type: 'string' },
    focus: { type: 'string', default: 'speaker' },
    aspect: { type: 'string', default: '9:16' },
    allowed: { type: 'string' },
    dump: { type: 'string' },
    opt: { type: 'string' },
    out: { type: 'string' },
  } as const
}

function parseAllowed(text: string | undefined): LayoutKind[] {
  if (!text) return [...LAYOUT_KINDS]
  return text.split(',').map((k) => LayoutKindSchema.parse(k.trim()))
}

/** `--opt leadRatio=1.5,minActivity=0.02`: planner tuning for experiments. */
function parseOptions(text: string | undefined): Partial<PlannerOptions> | undefined {
  if (!text) return undefined
  const out: Record<string, number> = {}
  for (const part of text.split(',')) {
    const [k, v] = part.split('=')
    if (!k || !(k in DEFAULT_PLANNER_OPTIONS) || !Number.isFinite(Number(v))) {
      throw new Error(`bad planner option: ${part}`)
    }
    out[k] = Number(v)
  }
  return out as Partial<PlannerOptions>
}

async function layoutFor(ctx: MainContext, argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: layoutOptions(),
  })
  if (!positionals[0]) return null
  const id = await resolveProject(ctx, positionals[0], values.lang)
  const { key, ranges } = await target(ctx, values, id)
  const analyzer = new FaceAnalyzer(ctx.log.child('faces'))
  const p = progressPrinter()
  try {
    const run = await runLayoutStage(
      ctx,
      id,
      {
        key,
        ranges,
        focus: FocusSchema.parse(values.focus),
        aspect: AspectIdSchema.parse(values.aspect) as AspectId,
        allowed: parseAllowed(values.allowed),
        options: parseOptions(values.opt),
        ...(values.detector ? { detector: detectorArg(values.detector) } : {}),
      },
      analyzer,
      { onProgress: (s, f) => p.update(s, f) },
    )
    p.done()
    if (values.dump) {
      fs.writeFileSync(
        values.dump,
        JSON.stringify({ key, ranges, speech: run.speechSource, shots: run.plan.shots }, null, 1),
      )
    }
    return { id, key, run, values }
  } finally {
    analyzer.dispose()
  }
}

registerCliCommand('layout', {
  summary: 'Plan the layout of a clip or ranges (shots + faces → layout.json)',
  usage:
    'layout <project> (--clip <id> | --ranges a-b,…) [--focus speaker|everyone] [--aspect 9:16] [--allowed single,split,fit] [--dump <file>] [--opt key=value,…]',
  async run(ctx, argv) {
    const r = await layoutFor(ctx, argv)
    if (!r) return 2
    const { run } = r
    const switches = run.layout.segments.filter(
      (g, i, all) => i > 0 && g.shot === all[i - 1]!.shot,
    ).length
    console.log(
      JSON.stringify({
        id: r.id,
        key: r.key,
        speech: run.speechSource,
        segments: run.layout.segments.length,
        switchesWithinShots: switches,
        decisions: run.plan.shots.map(
          (s) => `${s.start.toFixed(1)}-${s.end.toFixed(1)} ${s.decision}`,
        ),
        layout: run.layout.segments.map(
          (g) =>
            `${g.start.toFixed(2)}-${g.end.toFixed(2)} ${g.layout} ${g.crops.map((c) => c.cx.toFixed(2)).join('/')}`,
        ),
      }),
    )
    return 0
  },
})

registerCliCommand('analyze-faces', {
  summary: 'Run the app’s “Analyzing faces” stage on every clip (one analyzer, as in the app)',
  usage: 'analyze-faces <project> [--detector yunet|mediapipe]',
  async run(ctx, argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { detector: { type: 'string' } },
    })
    if (!positionals[0]) return 2
    const id = await resolveProject(ctx, positionals[0], undefined)
    const p = progressPrinter()
    const t0 = Date.now()
    const detector = detectorArg(values.detector)
    await analyzeFacesStage(
      ctx,
      detector ? { detector } : {},
    )({
      projectId: id,
      signal: new AbortController().signal,
      progress: (f) => p.update('analyzeFaces', f),
    })
    p.done()
    const folder = ctx.projects.folderOf(id)
    const clips = (await readJson(projectFile(folder, 'clips'), ClipsFileSchema))?.clips ?? []
    const layouts = await readJson(projectFile(folder, 'layout'), LayoutFileSchema)
    const report = []
    for (const clip of clips) {
      const faces = await readFacesFile(ctx, id, clip.id)
      report.push({
        clip: clip.id,
        frames: faces?.frames.length ?? 0,
        framesWithFaces: faces?.frames.filter((f) => f.faces.length > 0).length ?? 0,
        segments: layouts?.clips[clip.id]?.segments.length ?? 0,
      })
    }
    console.log(JSON.stringify({ id, wallSec: (Date.now() - t0) / 1000, clips: report }, null, 1))
    return 0
  },
})

registerCliCommand('layout-sheet', {
  summary: 'Plan a layout and draw its crops on preview frames (PNG contact sheets)',
  usage: 'layout-sheet <project> (--clip <id> | --ranges a-b,…) [--out <dir>] [--focus …]',
  async run(ctx, argv) {
    const r = await layoutFor(ctx, argv)
    if (!r) return 2
    const outDir = path.resolve(
      r.values.out ?? path.join(app.getAppPath(), '..', '..', '.artifacts', 'layout'),
    )
    fs.mkdirSync(outDir, { recursive: true })
    const tools = await mediaTools(ctx)
    const sheets = await renderLayoutSheet({
      ffmpeg: tools.ffmpeg,
      preview: projectFile(ctx.projects.folderOf(r.id), 'preview'),
      previewSize: r.run.faces.faces.frameSize,
      layout: r.run.layout,
      faces: r.run.faces.faces.frames,
      outDir,
      name: `${r.id}-${r.key}-${r.run.layout.focus}`,
      fontsDir: path.join(app.getAppPath(), '..', '..', 'packages', 'captions', 'fonts', 'ttf'),
    })
    console.log(JSON.stringify({ sheets }))
    return 0
  },
})
