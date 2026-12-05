/**
 * Shot detection (pipeline stage 6): ffmpeg's `scdet` filter on the 360p preview copy,
 * only on the analyzed ranges, seeking to each one (the preview has a keyframe every
 * 0.5 s, so seeks are cheap).
 *
 * Threshold: on the two multi-camera PT-BR reference podcasts, scdet scores are clearly
 * bimodal: camera cuts score 14–28 and everything else under 3 (research/reframing.md),
 * so 10 sits in the empty middle.
 */
import { ffmpegArgs } from '../media/ffmpeg'
import { ProcessError, runProcess } from '../media/process'

export const SCENE_THRESHOLD = 10

/** Parses scdet's log lines into `[time, score]` pairs (time relative to the input). */
export function parseScdet(stderrLines: readonly string[]): { t: number; score: number }[] {
  const out: { t: number; score: number }[] = []
  for (const line of stderrLines) {
    const m = /lavfi\.scd\.score:\s*([\d.]+),\s*lavfi\.scd\.time:\s*([\d.]+)/.exec(line)
    if (m) out.push({ score: Number(m[1]), t: Number(m[2]) })
  }
  return out
}

export function scdetArgs(input: string, start: number, duration: number, threshold: number) {
  return [
    '-ss',
    start.toFixed(3),
    '-t',
    duration.toFixed(3),
    '-i',
    input,
    '-an',
    '-sn',
    '-vf',
    `scdet=threshold=${threshold}:sc_pass=0`,
    '-f',
    'null',
    '-',
  ]
}

/** Camera cuts (source seconds) inside each range, sorted. */
export async function detectCuts(
  ffmpeg: string,
  preview: string,
  ranges: readonly (readonly [number, number])[],
  options: { threshold?: number; signal?: AbortSignal; onRange?(done: number): void } = {},
): Promise<number[]> {
  const threshold = options.threshold ?? SCENE_THRESHOLD
  const cuts: number[] = []
  let done = 0
  for (const [s, e] of ranges) {
    const lines: string[] = []
    const args = ffmpegArgs(scdetArgs(preview, s, e - s, threshold))
    const result = await runProcess(ffmpeg, args, {
      signal: options.signal,
      onStderrLine: (l) => {
        if (l.includes('lavfi.scd.score')) lines.push(l)
      },
    })
    if (result.code !== 0) throw new ProcessError('scene detection failed', result)
    for (const { t, score } of parseScdet(lines)) {
      // The first frame after a seek has no predecessor; ignore anything at the very start.
      if (score >= threshold && t > 0.05) cuts.push(Math.round((s + t) * 1000) / 1000)
    }
    options.onRange?.(++done)
  }
  return [...new Set(cuts)].sort((a, b) => a - b)
}
