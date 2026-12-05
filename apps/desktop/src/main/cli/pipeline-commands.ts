/**
 * Pipeline stages as separate CLI commands, so any stage can be re-run on cached inputs
 * (for example, re-render a clip without downloading or transcribing again).
 *
 *   pnpm cli probe <file>
 *   pnpm cli import <file> --lang pt [--name "…"]     → prints the project id
 *   pnpm cli ingest <project-id | file> [--lang pt]   → audio.wav, preview.mp4, thumb.jpg
 */
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import type { MainContext } from '../context'
import { probeFile } from '../media/probe'
import { importLocalFile } from '../pipeline/import'
import { runAudioStage, runPreviewStage } from '../pipeline/ingest-stage'
import { mediaTools } from '../pipeline/media'
import { runTranscribeStage } from '../pipeline/transcribe-stage'
import type { HybridProgress } from '../transcription/hybrid'
import { registerCliCommand } from './index'
import { progressPrinter } from './progress'

/** Accepts a project id, or a file path (imported, or reused if already imported). */
export async function resolveProject(
  ctx: MainContext,
  target: string,
  language: string | undefined,
): Promise<string> {
  if (/^[A-Za-z0-9_-]+$/.test(target) && fs.existsSync(ctx.projects.folderOf(target))) return target
  if (!fs.existsSync(target)) throw new Error(`Not a project id or a file: ${target}`)
  const { id, reused } = await importLocalFile(ctx, {
    file: target,
    language: language ?? 'pt',
    reuse: true,
  })
  console.error(reused ? `Using project ${id}` : `Imported as project ${id}`)
  return id
}

registerCliCommand('probe', {
  summary: 'Print what ffprobe sees in a video (MediaInfo)',
  usage: 'probe <file>',
  async run(ctx, args) {
    const file = args[0]
    if (!file) return 2
    const tools = await mediaTools(ctx)
    console.log(JSON.stringify(await probeFile(tools.ffprobe, file), null, 2))
    return 0
  },
})

registerCliCommand('encoder', {
  summary: 'Detect the hardware H.264 encoder (cached per ffmpeg binary)',
  usage: 'encoder',
  async run(ctx) {
    const tools = await mediaTools(ctx)
    console.log(JSON.stringify({ source: tools.source, ...tools.detection }, null, 2))
    return 0
  },
})

registerCliCommand('import', {
  summary: 'Create a project from a local video file',
  usage: 'import <file> --lang <code> [--name <name>] [--new]',
  async run(ctx, argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        lang: { type: 'string', default: 'pt' },
        name: { type: 'string' },
        new: { type: 'boolean' },
      },
    })
    const file = positionals[0]
    if (!file) return 2
    const r = await importLocalFile(ctx, {
      file,
      language: values.lang!,
      name: values.name,
      reuse: !values.new,
    })
    console.log(JSON.stringify({ ...r, folder: ctx.projects.folderOf(r.id) }))
    return 0
  },
})

registerCliCommand('ingest', {
  summary: 'Make the WAV, the preview copy and the thumbnail (cached)',
  usage: 'ingest <project-id | file> [--lang <code>] [--only audio|preview]',
  async run(ctx, argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { lang: { type: 'string' }, only: { type: 'string' } },
    })
    const target = positionals[0]
    if (!target) return 2
    const id = await resolveProject(ctx, target, values.lang)
    const p = progressPrinter()
    const t0 = Date.now()
    if (values.only !== 'preview') {
      await runAudioStage(ctx, id, undefined, (s, f) => p.update(s, f))
      p.done()
    }
    const t1 = Date.now()
    if (values.only !== 'audio') {
      await runPreviewStage(ctx, id, undefined, (s, f) => p.update(s, f))
      p.done()
    }
    const t2 = Date.now()
    console.log(
      JSON.stringify({
        id,
        folder: ctx.projects.folderOf(id),
        audioSec: (t1 - t0) / 1000,
        previewSec: (t2 - t1) / 1000,
      }),
    )
    return 0
  },
})

registerCliCommand('transcribe', {
  summary:
    'Import (or reuse) a video, make its WAV and transcribe it (writes transcript.json, cached)',
  usage:
    'transcribe <project-id | file> --lang <code> [--engine local|groq] [--from <sec>] [--to <sec>]\n' +
    '  --engine groq uses GROQ_API_KEY from .env.local (D-025); default: the app setting\n' +
    '  --from/--to transcribe only part of the video (saved on the project)',
  async run(ctx, argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        lang: { type: 'string' },
        engine: { type: 'string' },
        from: { type: 'string' },
        to: { type: 'string' },
      },
    })
    const target = positionals[0]
    if (!target) return 2
    const engine = values.engine
    if (engine !== undefined && engine !== 'local' && engine !== 'groq') return 2
    const groqKey = engine === 'groq' ? process.env.GROQ_API_KEY : undefined
    if (engine === 'groq' && !groqKey) {
      console.error('GROQ_API_KEY is not set (put it in .env.local)')
      return 2
    }
    const id = await resolveProject(ctx, target, values.lang)
    const p = progressPrinter()
    await runAudioStage(ctx, id, undefined, (s, f) => p.update(s, f))
    p.done()
    if (values.from !== undefined || values.to !== undefined) {
      const m = await ctx.projects.manifest(id)
      const dur = m.media?.durationSec ?? 0
      const a = Math.max(0, Number(values.from ?? 0))
      const b = Math.min(dur, Number(values.to ?? dur))
      if (!(b > a)) return 2
      await ctx.projects.setRange(id, [a, b])
    }
    const t0 = Date.now()
    let detail: HybridProgress | null = null
    const out = await runTranscribeStage(ctx, id, undefined, (f) => p.update('transcribe', f), {
      ...(engine ? { engine } : {}),
      ...(groqKey ? { groqKey } : {}),
      onDetail: (d) => {
        detail = d
      },
      onNotice: (n) => console.error(`[cloud] ${JSON.stringify(n)}`),
    })
    p.done()
    const seconds = (Date.now() - t0) / 1000
    const manifest = await ctx.projects.manifest(id)
    const duration = manifest.range
      ? manifest.range[1] - manifest.range[0]
      : (manifest.media?.durationSec ?? null)
    const settings = await ctx.settings.get()
    const d = detail as HybridProgress | null
    console.log(
      JSON.stringify({
        id,
        transcript: out.file,
        engine: out.engine,
        seconds,
        rtf: duration && seconds > 1 ? Math.round((seconds / duration) * 1000) / 1000 : null,
        ...(d ? { cloudSec: Math.round(d.cloudSec), localSec: Math.round(d.localSec) } : {}),
        ...(out.engine === 'groq'
          ? { quota: settings.transcription.groqQuota, usage: settings.transcription.groqUsage }
          : {}),
      }),
    )
    return 0
  },
})
