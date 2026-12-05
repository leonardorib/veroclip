/** Pure helpers for the eval: coverage matching, totals, the baseline diff and the report. */
import type { Word } from '@veroclip/core'
import { CRITERIA, type EvalRun, type RunVideo } from './types'

/** Words whose midpoint falls in `[start, end)`, joined. */
export function textBetween(words: readonly Word[], start: number, end: number): string {
  const out: string[] = []
  for (const w of words) {
    const mid = (w.start + w.end) / 2
    if (mid >= start && mid < end) out.push(w.text.trim())
    else if (mid >= end) break
  }
  return out.filter(Boolean).join(' ')
}

export interface Span {
  start: number
  end: number
}

/**
 * A coverage moment counts as found when some clip overlaps it by at least half of the
 * shorter of the two.
 */
export function matchCoverage(
  moments: readonly Span[],
  clips: readonly Span[],
): { found: number; total: number; matched: boolean[] } {
  const matched = moments.map((m) =>
    clips.some((c) => {
      const inter = Math.min(m.end, c.end) - Math.max(m.start, c.start)
      return inter > 0 && inter >= 0.5 * Math.min(m.end - m.start, c.end - c.start)
    }),
  )
  return { found: matched.filter(Boolean).length, total: moments.length, matched }
}

const mean = (xs: readonly number[]) =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null

/** Mean overall and per-criterion scores of a video's judged clips. */
export function videoScores(clips: RunVideo['clips']): {
  meanOverall: number | null
  criteria: Record<string, number>
} {
  const judged = clips.flatMap((c) => (c.judge ? [c.judge] : []))
  const criteria: Record<string, number> = {}
  for (const k of CRITERIA) {
    const m = mean(judged.map((j) => j[k]))
    if (m !== null) criteria[k] = m
  }
  return { meanOverall: mean(judged.map((j) => j.overall)), criteria }
}

function sumOrNull(xs: readonly (number | null)[]): number | null {
  return xs.some((x) => x === null) ? null : xs.reduce<number>((a, b) => a + (b ?? 0), 0)
}

export function totals(videos: readonly RunVideo[], sideBySide: boolean): EvalRun['totals'] {
  const ok = videos.filter((v) => v.status === 'ok')
  const judged = ok.flatMap((v) => v.clips.flatMap((c) => (c.judge ? [c.judge.overall] : [])))
  return {
    videos: videos.length,
    failed: videos.filter((v) => v.status !== 'ok').length,
    clips: ok.reduce((a, v) => a + v.clips.length, 0),
    meanOverall: mean(judged),
    coverageFound: ok.reduce((a, v) => a + (v.coverage?.found ?? 0), 0),
    coverageTotal: ok.reduce((a, v) => a + (v.coverage?.total ?? 0), 0),
    finderCostUsd: sumOrNull(ok.map((v) => v.finderCostUsd)),
    judgeCostUsd: sumOrNull(ok.map((v) => v.judgeCostUsd)),
    sideBySide: sideBySide
      ? {
          current: ok.filter((v) => v.sideBySide === 'current').length,
          baseline: ok.filter((v) => v.sideBySide === 'baseline').length,
          tie: ok.filter((v) => v.sideBySide === 'tie').length,
        }
      : null,
  }
}

// ─── Report ─────────────────────────────────────────────────────────────────────

const fmt = (x: number | null | undefined, digits = 2) =>
  x === null || x === undefined ? '—' : x.toFixed(digits)
const usd = (x: number | null | undefined) =>
  x === null || x === undefined ? '—' : `$${x.toFixed(x < 0.1 ? 4 : 3)}`
const signed = (x: number | null, digits = 2) =>
  x === null ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(digits)}`

function table(rows: readonly string[][]): string {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)))
  return rows
    .map((r) =>
      r
        .map((cell, i) => cell.padEnd(widths[i]!))
        .join('  ')
        .trimEnd(),
    )
    .join('\n')
}

/**
 * Total deltas over the videos that succeeded in both runs, so runs over different
 * subsets of the test set still compare like with like.
 */
export function commonDeltas(
  run: EvalRun,
  baseline: EvalRun,
): { videos: number; meanOverall: number | null; coverageFound: number } {
  const base = new Map(baseline.videos.filter((v) => v.status === 'ok').map((v) => [v.id, v]))
  const pairs = run.videos.flatMap((v) => {
    const b = base.get(v.id)
    return v.status === 'ok' && b ? [[v, b] as const] : []
  })
  const overall = (vs: readonly RunVideo[]) =>
    mean(vs.flatMap((v) => v.clips.flatMap((c) => (c.judge ? [c.judge.overall] : []))))
  const now = overall(pairs.map(([v]) => v))
  const before = overall(pairs.map(([, b]) => b))
  return {
    videos: pairs.length,
    meanOverall: now !== null && before !== null ? now - before : null,
    coverageFound: pairs.reduce(
      (a, [v, b]) => a + (v.coverage?.found ?? 0) - (b.coverage?.found ?? 0),
      0,
    ),
  }
}

/** Warnings when a baseline isn't comparable (D-018: changing the judge means re-scoring). */
export function baselineWarnings(run: EvalRun, baseline: EvalRun): string[] {
  const w: string[] = []
  if (run.judge.version !== baseline.judge.version || run.judge.model !== baseline.judge.model) {
    w.push(
      `The baseline was judged by ${baseline.judge.model} (${baseline.judge.version}); this run by ${run.judge.model} (${run.judge.version}). Re-score the baseline before comparing scores.`,
    )
  }
  if (run.dryRun !== baseline.dryRun)
    w.push('One of the runs is a dry run; scores are not comparable.')
  return w
}

export function formatReport(run: EvalRun, baseline?: EvalRun): string {
  const base = new Map(baseline?.videos.map((v) => [v.id, v]))
  const header = ['video', 'lang', 'clips', 'judge', 'Δ', 'coverage', 'Δ', 'cost', 'judge $', 'sbs']
  const rows: string[][] = [header]
  for (const v of run.videos) {
    const b = base.get(v.id)
    if (v.status !== 'ok') {
      rows.push([
        v.id,
        v.language,
        '—',
        v.status === 'failed' ? `failed: ${v.error?.kind}` : 'no transcript',
      ])
      continue
    }
    const dScore =
      b?.meanOverall != null && v.meanOverall != null ? v.meanOverall - b.meanOverall : null
    const dCov = b?.coverage && v.coverage ? v.coverage.found - b.coverage.found : null
    rows.push([
      v.id,
      v.language,
      String(v.clips.length),
      fmt(v.meanOverall),
      baseline ? signed(dScore) : '',
      v.coverage ? `${v.coverage.found}/${v.coverage.total}` : '—',
      baseline ? signed(dCov, 0) : '',
      usd(v.finderCostUsd),
      usd(v.judgeCostUsd),
      v.sideBySide ?? '',
    ])
  }
  const t = run.totals
  const d = baseline ? commonDeltas(run, baseline) : null
  rows.push([
    'TOTAL',
    '',
    String(t.clips),
    fmt(t.meanOverall),
    d ? signed(d.meanOverall) : '',
    `${t.coverageFound}/${t.coverageTotal}`,
    d ? signed(d.coverageFound, 0) : '',
    usd(t.finderCostUsd),
    usd(t.judgeCostUsd),
    t.sideBySide ? `${t.sideBySide.current}W ${t.sideBySide.baseline}L ${t.sideBySide.tie}T` : '',
  ])
  const ok = run.videos.filter((v) => v.status === 'ok')
  const perVideo = ok.length && t.finderCostUsd !== null ? t.finderCostUsd / ok.length : null
  const lines = [
    `${run.dryRun ? 'DRY RUN (mock models) · ' : ''}finder ${run.finder.provider}:${run.finder.model} · prompt ${run.finder.promptVersion} · judge ${run.judge.model} (${run.judge.version})`,
    '',
    table(rows),
    '',
    `Judge score: mean "overall" from 1 to 5. Coverage: frozen judge moments found. Cost per video (finder): ${usd(perVideo)}.`,
  ]
  if (baseline) {
    lines.push(
      `Δ is against the baseline from ${baseline.createdAt} (${baseline.finder.model}, prompt ${baseline.finder.promptVersion}); the TOTAL Δ covers the ${d?.videos ?? 0} video(s) that succeeded in both.`,
    )
    for (const w of baselineWarnings(run, baseline)) lines.push(`Warning: ${w}`)
  }
  return lines.join('\n')
}
