/**
 * Dev CLI commands for transcription (M1):
 *   pnpm cli models [list|download]
 *   pnpm cli transcribe-audio <wav> --lang <code> [--out transcript.json] [--text out.txt]
 *   pnpm cli bench-transcribe <wav> [--threads 1,2,4] [--lang pt]
 * The video-level `transcribe <file>` (ingest + this engine + caching) builds on these.
 */
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { app } from 'electron'
import type { MainContext } from '../context'
import { DownloadError } from '../downloads/downloader'
import {
  entryTotalBytes,
  type InstallProgress,
  installEntry,
  isInstalled,
  sha256File,
} from '../downloads/manifest'
import { writeFileAtomic } from '../storage/atomic'
import { startTranscription, TranscriptionError } from '../transcription/client'
import { TRANSCRIPTION_MODELS } from '../transcription/models'
import type { WorkerResult } from '../transcription/protocol'
import { defaultThreads } from '../transcription/sherpa-engine'
import { buildTranscript, transcriptToText, writeTranscript } from '../transcription/transcript'
import { registerCliCommand } from './index'

const MB = 1024 * 1024

function progressPrinter(label: string) {
  let last = 0
  const t0 = Date.now()
  return (p: InstallProgress) => {
    const now = Date.now()
    if (now - last < 1000 && p.bytes < p.total) return
    last = now
    const secs = Math.max(0.001, (now - t0) / 1000)
    process.stderr.write(
      `${label}: ${((p.bytes / p.total) * 100).toFixed(1)}%  ${(p.bytes / MB).toFixed(0)}/${(p.total / MB).toFixed(0)} MB  (${p.file}, ${(p.bytes / MB / secs).toFixed(1)} MB/s avg)\n`,
    )
  }
}

/** Downloads any missing transcription model. Ctrl+C keeps `.part` files for resuming. */
export async function ensureTranscriptionModels(ctx: MainContext): Promise<void> {
  const controller = new AbortController()
  const onSigint = () => controller.abort()
  process.once('SIGINT', onSigint)
  try {
    for (const entry of TRANSCRIPTION_MODELS) {
      if (await isInstalled(ctx.paths.modelsRoot, entry)) continue
      ctx.log.info('downloading model', { id: entry.id, bytes: entryTotalBytes(entry) })
      await installEntry(ctx.paths.modelsRoot, entry, {
        onProgress: progressPrinter(entry.id),
        signal: controller.signal,
      })
      ctx.log.info('model installed', { id: entry.id })
    }
  } finally {
    process.off('SIGINT', onSigint)
  }
}

function describeError(err: unknown): string {
  if (err instanceof DownloadError) {
    switch (err.code) {
      case 'disk-full':
        return 'Not enough disk space for the models. Free some space and run the command again.'
      case 'checksum':
        return `A downloaded file was corrupt and was deleted (${err.message}). Run the command again.`
      case 'aborted':
        return 'Download cancelled. Run the command again to resume.'
      default:
        return `Download failed (${err.message}). Check the connection and run the command again; it resumes.`
    }
  }
  if (err instanceof TranscriptionError) return `Transcription failed [${err.code}]: ${err.message}`
  return err instanceof Error ? err.message : String(err)
}

/** Samples the worker's memory from the main side (Electron's process metrics, KB). */
function memorySampler(pid: () => number | undefined) {
  let peak = 0
  const timer = setInterval(() => {
    const p = pid()
    if (!p) return
    const m = app.getAppMetrics().find((x) => x.pid === p)
    if (m) peak = Math.max(peak, m.memory.workingSetSize * 1024)
  }, 250)
  return {
    stop: () => {
      clearInterval(timer)
      return peak
    },
  }
}

interface RunOutcome {
  message: WorkerResult
  wallSeconds: number
  sampledPeakBytes: number
}

async function runOnce(
  ctx: MainContext,
  wav: string,
  language: string,
  threads: number | undefined,
  quiet = false,
): Promise<RunOutcome> {
  const controller = new AbortController()
  const onSigint = () => controller.abort()
  process.once('SIGINT', onSigint)
  const t0 = performance.now()
  let lastPrint = 0
  const job = startTranscription(
    { wavPath: path.resolve(wav), language, modelsRoot: ctx.paths.modelsRoot, threads },
    {
      signal: controller.signal,
      log: ctx.log.child('transcription'),
      onProgress: (p) => {
        const now = performance.now()
        if (quiet || now - lastPrint < 2000) return
        lastPrint = now
        process.stderr.write(
          `  ${(p.fraction * 100).toFixed(1)}%  ${p.audioSeconds.toFixed(0)} s of audio  rss ${(p.rssBytes / MB).toFixed(0)} MB\n`,
        )
      },
    },
  )
  const sampler = memorySampler(() => job.pid)
  try {
    const message = await job.result
    return {
      message,
      wallSeconds: (performance.now() - t0) / 1000,
      sampledPeakBytes: sampler.stop(),
    }
  } finally {
    sampler.stop()
    process.off('SIGINT', onSigint)
  }
}

registerCliCommand('models', {
  summary: 'List or download the transcription models',
  usage: 'models [list|download]',
  async run(ctx, args) {
    const action = args[0] ?? 'list'
    if (action === 'download') {
      try {
        await ensureTranscriptionModels(ctx)
      } catch (err) {
        console.error(describeError(err))
        return 1
      }
    } else if (action !== 'list') {
      console.error('Usage: pnpm cli models [list|download]')
      return 2
    }
    for (const entry of TRANSCRIPTION_MODELS) {
      const ok = await isInstalled(ctx.paths.modelsRoot, entry)
      console.log(
        `${entry.id.padEnd(28)} ${(entryTotalBytes(entry) / MB).toFixed(1).padStart(7)} MB  ${ok ? 'installed' : 'not installed'}  ${entry.license ?? ''}`,
      )
    }
    console.log(`(models folder: ${ctx.paths.modelsRoot})`)
    return 0
  },
})

registerCliCommand('transcribe-audio', {
  summary: 'Transcribe a 16 kHz mono WAV with the local engine',
  usage:
    'transcribe-audio <wav> --lang <code> [--out transcript.json] [--text transcript.txt] [--threads n] [--source-hash h] [--text-offset seconds]',
  async run(ctx, args) {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        lang: { type: 'string' },
        out: { type: 'string' },
        text: { type: 'string' },
        threads: { type: 'string' },
        'source-hash': { type: 'string' },
        'text-offset': { type: 'string' },
      },
    })
    const wav = positionals[0]
    if (!wav || !values.lang) {
      console.error(`Usage: pnpm cli ${this.usage}`)
      return 2
    }
    try {
      await ensureTranscriptionModels(ctx)
      const threads = values.threads ? Number(values.threads) : undefined
      const { message, wallSeconds, sampledPeakBytes } = await runOnce(
        ctx,
        wav,
        values.lang,
        threads,
      )
      const sourceHash = values['source-hash'] ?? `sha256:${await sha256File(wav)}`
      const transcript = buildTranscript(message.result, { language: values.lang, sourceHash })
      const out =
        values.out ?? path.join(path.dirname(wav), `${path.parse(wav).name}.transcript.json`)
      await writeTranscript(out, transcript)
      if (values.text) {
        await writeFileAtomic(
          values.text,
          transcriptToText(transcript.words, { offset: Number(values['text-offset'] ?? 0) }),
        )
      }
      const s = message.result.stats
      console.log(
        JSON.stringify(
          {
            out,
            words: transcript.words.length,
            audioSeconds: s.audioSeconds,
            speechSeconds: Math.round(s.speechSeconds),
            chunks: s.chunks,
            threads: s.threads,
            loadSeconds: round(s.loadSeconds),
            transcribeSeconds: round(s.transcribeSeconds),
            rtf: round(s.transcribeSeconds / s.audioSeconds, 4),
            wallSeconds: round(wallSeconds),
            cpuSeconds: round(message.cpuSeconds),
            peakRssMB: Math.round(message.peakRssBytes / MB),
            sampledPeakMB: Math.round(sampledPeakBytes / MB),
          },
          null,
          2,
        ),
      )
      return 0
    } catch (err) {
      console.error(describeError(err))
      return 1
    }
  },
})

registerCliCommand('bench-transcribe', {
  summary: 'Measure transcription speed (real-time factor) and peak memory',
  usage: 'bench-transcribe <wav> [--threads 1,2,4] [--lang pt]',
  async run(ctx, args) {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { threads: { type: 'string' }, lang: { type: 'string' } },
    })
    const wav = positionals[0]
    if (!wav) {
      console.error(`Usage: pnpm cli ${this.usage}`)
      return 2
    }
    const counts = (values.threads ?? String(defaultThreads()))
      .split(',')
      .map((x) => Number(x.trim()))
      .filter((n) => Number.isInteger(n) && n > 0)
    try {
      await ensureTranscriptionModels(ctx)
      const rows = []
      for (const threads of counts) {
        process.stderr.write(`threads=${threads}\n`)
        const r = await runOnce(ctx, wav, values.lang ?? 'pt', threads)
        const s = r.message.result.stats
        const row = {
          threads,
          audioSeconds: round(s.audioSeconds),
          speechSeconds: round(s.speechSeconds),
          chunks: s.chunks,
          loadSeconds: round(s.loadSeconds),
          transcribeSeconds: round(s.transcribeSeconds),
          rtf: round(s.transcribeSeconds / s.audioSeconds, 4),
          wallSeconds: round(r.wallSeconds),
          words: r.message.result.words.length,
          cpuSeconds: round(r.message.cpuSeconds),
          cpuPerAudioSecond: round(r.message.cpuSeconds / s.audioSeconds, 4),
          peakRssMB: Math.round(r.message.peakRssBytes / MB),
          sampledPeakMB: Math.round(r.sampledPeakBytes / MB),
        }
        rows.push(row)
        process.stderr.write(`${JSON.stringify(row)}\n`)
      }
      console.log(
        JSON.stringify(
          {
            date: new Date().toISOString(),
            platform: `${process.platform}-${process.arch}`,
            cpus: os.cpus()[0]?.model,
            logicalCores: os.availableParallelism(),
            loadAverage: os.loadavg().map((x) => round(x, 1)),
            rows,
          },
          null,
          2,
        ),
      )
      return 0
    } catch (err) {
      console.error(describeError(err))
      return 1
    }
  },
})

function round(x: number, digits = 2): number {
  const f = 10 ** digits
  return Math.round(x * f) / f
}
