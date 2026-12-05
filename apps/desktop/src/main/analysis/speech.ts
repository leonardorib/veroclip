/**
 * Speech regions for active-speaker detection. They come from voice detection
 * (`transcript.json` → `speech`, stage 2). When a project has no transcript yet (the
 * dev CLI on a freshly ingested video), a rough fallback runs ffmpeg's `silencedetect`
 * on the analyzed ranges of `audio.wav`.
 */
import fs from 'node:fs'
import { normalizeRanges, type Range, TranscriptSchema } from '@veroclip/core'
import { ffmpegArgs } from '../media/ffmpeg'
import { ProcessError, runProcess } from '../media/process'
import { readJson } from '../storage/atomic'

/** Parses silencedetect's log into silences, relative to the input start. */
export function parseSilences(lines: readonly string[], duration: number): [number, number][] {
  const out: [number, number][] = []
  let open: number | null = null
  for (const l of lines) {
    const s = /silence_start:\s*(-?[\d.]+)/.exec(l)
    if (s) {
      open = Math.max(0, Number(s[1]))
      continue
    }
    const e = /silence_end:\s*([\d.]+)/.exec(l)
    if (e) {
      out.push([open ?? 0, Number(e[1])])
      open = null
    }
  }
  if (open !== null) out.push([open, duration])
  return out
}

/** `[s, e)` minus the (sorted) silences, shifted to source time. */
export function speechFromSilences(
  s: number,
  e: number,
  silences: readonly (readonly [number, number])[],
): [number, number][] {
  const out: [number, number][] = []
  let cursor = s
  for (const [a, b] of silences) {
    const sa = s + a
    const sb = s + b
    if (sa > cursor) out.push([cursor, Math.min(sa, e)])
    cursor = Math.max(cursor, sb)
  }
  if (cursor < e) out.push([cursor, e])
  return out.filter(([a, b]) => b - a > 0.05)
}

export async function speechFromTranscript(file: string): Promise<Range[] | null> {
  if (!fs.existsSync(file)) return null
  const t = await readJson(file, TranscriptSchema).catch(() => null)
  return t && t.speech.length > 0 ? t.speech : null
}

export async function detectSpeech(
  ffmpeg: string,
  wav: string,
  ranges: readonly (readonly [number, number])[],
  signal?: AbortSignal,
): Promise<Range[]> {
  const out: [number, number][] = []
  for (const [s, e] of ranges) {
    const lines: string[] = []
    const args = ffmpegArgs([
      '-ss',
      s.toFixed(3),
      '-t',
      (e - s).toFixed(3),
      '-i',
      wav,
      '-af',
      'silencedetect=noise=-32dB:d=0.25',
      '-f',
      'null',
      '-',
    ])
    const result = await runProcess(ffmpeg, args, {
      signal,
      onStderrLine: (l) => {
        if (l.includes('silence_')) lines.push(l)
      },
    })
    if (result.code !== 0) throw new ProcessError('speech detection failed', result)
    out.push(...speechFromSilences(s, e, parseSilences(lines, e - s)))
  }
  return normalizeRanges(out)
}
