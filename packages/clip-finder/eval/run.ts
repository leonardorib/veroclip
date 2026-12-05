/**
 * The eval (D-018): runs the finder over the test set, has the pinned judge score each
 * clip, reports coverage of the frozen judge moments, cost per video, and the diff from
 * the saved baseline. Dev-only Node code.
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import nodePath, { dirname, join } from 'node:path'
import { type Transcript, TranscriptSchema } from '@veroclip/core'
import type { LanguageModel } from 'ai'
import {
  buildLines,
  type CallState,
  ClipFinderError,
  createDirectRunner,
  createLanguageModel,
  estimateCost,
  findClips,
  findPreset,
  newCallState,
  type ProviderId,
  pricingFor,
  type ReasoningLevel,
  type StructuredCallSettings,
  type TokenUsage,
} from '../src/index'
import {
  type ClipForJudge,
  compareLists,
  JUDGE_VERSION,
  judgeClips,
  type ListClip,
  listMoments,
  PINNED_JUDGES,
  pickJudge,
} from './judge'
import { formatReport, matchCoverage, textBetween, totals, videoScores } from './metrics'
import { createDryRunModel } from './mock-models'
import { syntheticTranscript } from './synthetic'
import {
  type CoverageFile,
  CoverageFileSchema,
  type EvalRun,
  EvalRunSchema,
  type ModelSpec,
  type RunVideo,
  type TestSet,
  TestSetSchema,
  type TestVideo,
} from './types'

/** Where `pnpm eval` reads keys from (`.env.local`, loaded by Node's --env-file). */
export const KEY_ENV: Readonly<Record<ProviderId, string | undefined>> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  google: 'GOOGLE_GENERATIVE_AI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  ollama: undefined,
  'openai-compatible': 'OPENAI_COMPATIBLE_API_KEY',
}

export type Env = Readonly<Record<string, string | undefined>>

export interface EvalPaths {
  /** Cached transcripts: `<transcripts>/<videoId>/transcript.json`. */
  transcripts: string
  /** This mode's outputs: `runs/`, `comparisons/`, `<videoId>/coverage.json`, `baseline.json`. */
  data: string
}

/** `local/eval` (or `$VEROCLIP_TEST_MEDIA/eval`); dry runs write under `dry-run/`. */
export function defaultPaths(
  repoRoot: string,
  env: Env,
  dryRun: boolean,
  path: Pick<typeof nodePath, 'join'> = nodePath,
): EvalPaths {
  const media = env.VEROCLIP_TEST_MEDIA?.trim()
  const base = media ? path.join(media, 'eval') : path.join(repoRoot, 'local', 'eval')
  return { transcripts: base, data: dryRun ? path.join(base, 'dry-run') : base }
}

/** The test set's links and metadata: never committed (packages/clip-finder/eval/test-set.example.json shows the format). */
export const testSetPath = (p: EvalPaths) => join(p.transcripts, 'test-set.json')
export const transcriptPath = (p: EvalPaths, id: string) =>
  join(p.transcripts, id, 'transcript.json')
export const coveragePath = (p: EvalPaths, id: string) => join(p.data, id, 'coverage.json')
export const baselinePath = (p: EvalPaths) => join(p.data, 'baseline.json')

// ─── Files ──────────────────────────────────────────────────────────────────────

/** Writes JSON atomically: a temporary file, then a rename. */
export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}`
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(tmp, path)
}

export async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'))
}

export async function loadTestSet(path: string): Promise<TestSet> {
  return TestSetSchema.parse(await readJson(path))
}

export async function loadRun(path: string): Promise<EvalRun> {
  return EvalRunSchema.parse(await readJson(path))
}

async function loadTranscript(
  paths: EvalPaths,
  video: TestVideo,
  dryRun: boolean,
): Promise<{ transcript: Transcript; kind: 'cached' | 'synthetic' } | null> {
  const file = transcriptPath(paths, video.id)
  if (existsSync(file))
    return { transcript: TranscriptSchema.parse(await readJson(file)), kind: 'cached' }
  return dryRun ? { transcript: syntheticTranscript(video), kind: 'synthetic' } : null
}

function safeName(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function stamp(d: Date): string {
  // No colons: the name must work on Windows. Milliseconds keep quick runs apart.
  return d.toISOString().replace(/[:.]/g, '-')
}

// ─── Models ─────────────────────────────────────────────────────────────────────

export interface FinderSpec {
  provider: ProviderId
  /** A model ID, or `recommended` / `budget` for the provider's preset. */
  model: string
  baseUrl?: string
}

/** Resolves `recommended` / `budget` to the provider's preset model ID. */
export function resolveModel(provider: ProviderId, model: string | undefined): string {
  const m = model?.trim()
  if (!m || m === 'recommended' || m === 'budget') {
    const tier = m === 'budget' ? 'budget' : provider === 'ollama' ? 'local' : 'recommended'
    const preset = findPreset(provider, tier)
    if (!preset) throw new Error(`No ${tier} preset for ${provider}; pass --model <id>.`)
    return preset.model
  }
  return m
}

function keyFor(env: Env, provider: ProviderId): string | undefined {
  const name = KEY_ENV[provider]
  const v = name ? env[name]?.trim() : undefined
  return v || undefined
}

function missingKey(provider: ProviderId): Error {
  return new Error(
    `No API key for ${provider}: set ${KEY_ENV[provider]} in .env.local at the repo root (see .env.example).`,
  )
}

export interface JudgeSetup {
  spec: ModelSpec
  model: LanguageModel
  settings: StructuredCallSettings
}

export function setupJudge(args: {
  finder: FinderSpec
  override?: ModelSpec | undefined
  dryRun: boolean
  env: Env
}): JudgeSetup {
  const hasKey = (p: ProviderId) => args.dryRun || keyFor(args.env, p) !== undefined
  let spec = args.override ?? pickJudge(args.finder, hasKey)
  if (!spec) {
    // D-018: a different provider "when possible". With a single provider's key, judge
    // with that provider's pinned model and say so; the finder and judge providers are
    // both recorded in the run file, so these scores aren't mistaken for cross-provider ones.
    spec = PINNED_JUDGES.find((j) => hasKey(j.provider))
    if (spec) {
      console.warn(
        `Warning: the judge (${spec.provider}/${spec.model}) is from the same provider as the finder, because no other provider's key is set. Scores may favor that provider; add a second key to .env.local for an independent judge (D-018).`,
      )
    }
  }
  if (!spec) {
    throw new Error('No judge available: add ANTHROPIC_API_KEY or OPENAI_API_KEY to .env.local.')
  }
  const apiKey = keyFor(args.env, spec.provider)
  if (!args.dryRun && !apiKey && KEY_ENV[spec.provider]) throw missingKey(spec.provider)
  const model = args.dryRun
    ? createDryRunModel('judge')
    : createLanguageModel({
        provider: spec.provider,
        model: spec.model,
        ...(apiKey ? { apiKey } : {}),
      })
  return {
    spec,
    model,
    settings: { errorContext: { provider: spec.provider, secrets: [apiKey] } },
  }
}

/** The judge that lists coverage moments: the first pinned judge with a key. */
export function setupCoverageJudge(dryRun: boolean, env: Env): JudgeSetup {
  return setupJudge({ finder: { provider: 'ollama', model: '' }, dryRun, env })
}

function cost(provider: string, model: string, usage: TokenUsage): number | null {
  if (provider === 'ollama') return 0
  const pricing = pricingFor(provider as ProviderId, model)
  return pricing ? estimateCost(usage, pricing) : null
}

// ─── Coverage ───────────────────────────────────────────────────────────────────

/** Loads the frozen coverage list, or builds and saves it (one judge call per video). */
export async function ensureCoverage(args: {
  paths: EvalPaths
  video: TestVideo
  transcript: Transcript
  judge: JudgeSetup
  state: CallState
  refresh?: boolean
  log: (line: string) => void
  signal?: AbortSignal
}): Promise<CoverageFile> {
  const file = coveragePath(args.paths, args.video.id)
  if (existsSync(file) && !args.refresh) {
    const cov = CoverageFileSchema.parse(await readJson(file))
    if (cov.judge.model !== args.judge.spec.model || cov.judge.version !== JUDGE_VERSION) {
      args.log(
        `  note: ${args.video.id} coverage was listed by ${cov.judge.model} (${cov.judge.version}); rebuild it with \`pnpm eval coverage --refresh\` if the judge changed on purpose.`,
      )
    }
    return cov
  }
  const moments = await listMoments({
    model: args.judge.model,
    lines: buildLines(args.transcript.words),
    settings: args.judge.settings,
    state: args.state,
    ...(args.signal ? { signal: args.signal } : {}),
  })
  const cov: CoverageFile = {
    schema: 1,
    videoId: args.video.id,
    sourceHash: args.transcript.sourceHash,
    createdAt: new Date().toISOString(),
    judge: { ...args.judge.spec, version: JUDGE_VERSION },
    moments,
  }
  await writeJson(file, cov)
  return cov
}

// ─── Run ────────────────────────────────────────────────────────────────────────

export interface RunEvalOptions {
  testSet: TestSet
  paths: EvalPaths
  dryRun: boolean
  finder: FinderSpec
  promptVersion: string
  reasoning?: ReasoningLevel
  chunkTokens?: number
  judge?: ModelSpec
  videoIds?: readonly string[]
  limit?: number
  saveBaseline?: boolean
  sideBySide?: boolean
  refreshCoverage?: boolean
  env: Env
  log: (line: string) => void
  signal?: AbortSignal
}

export function selectVideos(
  testSet: TestSet,
  ids?: readonly string[],
  limit?: number,
): TestVideo[] {
  const all = [...testSet.videos, ...testSet.backups]
  let picked = testSet.videos
  if (ids?.length) {
    const unknown = ids.filter((id) => !all.some((v) => v.id === id))
    if (unknown.length) {
      throw new Error(`Unknown video id(s): ${unknown.join(', ')}. See \`pnpm eval list\`.`)
    }
    picked = ids.map((id) => all.find((v) => v.id === id)!)
  }
  return limit !== undefined ? picked.slice(0, limit) : picked
}

function clipTexts(words: Transcript['words'], start: number, end: number) {
  const context = textBetween(words, Math.max(0, start - 20), start)
  return {
    text: textBetween(words, start, end),
    context: context.length > 400 ? `…${context.slice(-400)}` : context,
  }
}

export async function runEval(o: RunEvalOptions): Promise<{
  run: EvalRun
  runPath: string
  report: string
  /** Whether the run became the baseline (only when asked and nothing failed). */
  savedBaseline: boolean
}> {
  const model = resolveModel(o.finder.provider, o.finder.model)
  const finderSpec: FinderSpec = { ...o.finder, model }
  const apiKey = keyFor(o.env, finderSpec.provider)
  if (
    !o.dryRun &&
    !apiKey &&
    finderSpec.provider !== 'ollama' &&
    finderSpec.provider !== 'openai-compatible'
  ) {
    throw missingKey(finderSpec.provider)
  }
  const runner = createDirectRunner(
    {
      provider: finderSpec.provider,
      model,
      ...(apiKey ? { apiKey } : {}),
      ...(finderSpec.baseUrl ? { baseUrl: finderSpec.baseUrl } : {}),
    },
    {
      promptVersion: o.promptVersion,
      ...(o.chunkTokens ? { chunkTokens: o.chunkTokens } : {}),
      ...(o.reasoning ? { reasoning: o.reasoning } : {}),
      ...(o.dryRun ? { languageModel: createDryRunModel('finder') } : {}),
    },
  )
  const judge = setupJudge({ finder: finderSpec, override: o.judge, dryRun: o.dryRun, env: o.env })
  // Coverage lists are frozen once per video by the first pinned judge with a key,
  // whichever finder is under test, so every run is measured against the same list.
  const coverageJudge = o.judge ? judge : setupCoverageJudge(o.dryRun, o.env)
  const baseline = existsSync(baselinePath(o.paths))
    ? await loadRun(baselinePath(o.paths))
    : undefined
  const videos = selectVideos(o.testSet, o.videoIds, o.limit)
  const signalOpt = o.signal ? { signal: o.signal } : {}

  o.log(
    `${o.dryRun ? 'Dry run: ' : ''}${videos.length} video(s) · finder ${finderSpec.provider}:${model} · prompt ${o.promptVersion} · judge ${judge.spec.provider}:${judge.spec.model}`,
  )
  const results: RunVideo[] = []
  for (const [i, video] of videos.entries()) {
    const label = `[${i + 1}/${videos.length}] ${video.id}`
    const empty = {
      id: video.id,
      language: video.language,
      durationSec: video.durationSec,
      clips: [],
      meanOverall: null,
      criteria: {},
      coverage: null,
      sideBySide: null,
      finderUsage: newCallState().usage,
      finderCostUsd: null,
      judgeUsage: newCallState().usage,
      judgeCostUsd: null,
      calls: 0,
      chunks: 0,
      ranked: false,
      seconds: 0,
    } satisfies Partial<RunVideo>
    const loaded = await loadTranscript(o.paths, video, o.dryRun)
    if (!loaded) {
      o.log(`${label}: no transcript at ${transcriptPath(o.paths, video.id)}; skipped`)
      results.push({ ...empty, transcript: 'cached', status: 'missing-transcript' })
      continue
    }
    const { transcript, kind } = loaded
    const started = Date.now()
    const judgeState = newCallState()
    try {
      const found = await findClips(transcript, runner, signalOpt)
      const forJudge: ClipForJudge[] = found.file.clips.map((c, id) => {
        const [start, end] = c.ranges[0]!
        return { id, start, end, ...clipTexts(transcript.words, start, end) }
      })
      const scores = await judgeClips({
        model: judge.model,
        clips: forJudge,
        settings: judge.settings,
        state: judgeState,
        ...signalOpt,
      })
      const clips = found.file.clips.map((c, id) => ({
        id: c.id,
        start: c.ranges[0]![0],
        end: c.ranges[c.ranges.length - 1]![1],
        finderScore: c.score,
        title: c.title,
        hook: c.hook,
        text: forJudge[id]!.text,
        context: forJudge[id]!.context,
        judge: scores.get(id) ?? null,
      }))
      const coverage = await ensureCoverage({
        paths: o.paths,
        video,
        transcript,
        judge: coverageJudge,
        state: judgeState,
        refresh: o.refreshCoverage ?? false,
        log: o.log,
        ...signalOpt,
      })
      const cov = matchCoverage(coverage.moments, clips)
      let sideBySide: RunVideo['sideBySide'] = null
      const before = baseline?.videos.find((v) => v.id === video.id && v.status === 'ok')
      if (o.sideBySide && before) {
        const toList = (cs: readonly RunVideo['clips'][number][]): ListClip[] =>
          cs.map((c) => ({ start: c.start, end: c.end, title: c.title, text: c.text }))
        const verdict = await compareLists({
          model: judge.model,
          first: toList(clips),
          second: toList(before.clips),
          settings: judge.settings,
          state: judgeState,
          ...signalOpt,
        })
        sideBySide = verdict === 'first' ? 'current' : verdict === 'second' ? 'baseline' : 'tie'
      }
      const { meanOverall, criteria } = videoScores(clips)
      const result: RunVideo = {
        ...empty,
        transcript: kind,
        status: 'ok',
        clips,
        meanOverall,
        criteria,
        coverage: { found: cov.found, total: cov.total },
        sideBySide,
        finderUsage: found.usage,
        finderCostUsd: cost(finderSpec.provider, model, found.usage),
        judgeUsage: judgeState.usage,
        judgeCostUsd: cost(judge.spec.provider, judge.spec.model, judgeState.usage),
        calls: found.calls,
        chunks: found.chunks,
        ranked: found.ranked,
        seconds: Math.round((Date.now() - started) / 100) / 10,
      }
      results.push(result)
      o.log(
        `${label}: ${clips.length} clips · judge ${meanOverall?.toFixed(2) ?? '—'} · coverage ${cov.found}/${cov.total} · ${found.chunks} window(s)${found.skippedChunks ? ` (${found.skippedChunks} skipped: unusable replies)` : ''}${found.ranked ? ' + ranking' : ''} · ${result.seconds}s`,
      )
    } catch (error) {
      if (error instanceof ClipFinderError && error.kind === 'cancelled') throw error
      const kindName = error instanceof ClipFinderError ? error.kind : 'unknown'
      const message = error instanceof Error ? error.message : String(error)
      o.log(`${label}: failed (${kindName}): ${message}`)
      results.push({
        ...empty,
        transcript: kind,
        status: 'failed',
        error: { kind: kindName, message },
        judgeUsage: judgeState.usage,
        seconds: Math.round((Date.now() - started) / 100) / 10,
      })
    }
  }

  const createdAt = new Date()
  const run: EvalRun = {
    schema: 1,
    createdAt: createdAt.toISOString(),
    dryRun: o.dryRun,
    finder: {
      provider: finderSpec.provider,
      model,
      promptVersion: o.promptVersion,
      chunkTokens: o.chunkTokens ?? null,
      reasoning: o.reasoning ?? null,
    },
    judge: { ...judge.spec, version: JUDGE_VERSION },
    videos: results,
    totals: totals(results, Boolean(o.sideBySide && baseline)),
  }
  const runPath = join(
    o.paths.data,
    'runs',
    `${stamp(createdAt)}_${safeName(finderSpec.provider)}_${safeName(model)}_${safeName(o.promptVersion)}.json`,
  )
  await writeJson(runPath, run)
  const report = formatReport(run, baseline)
  // A baseline with failed or skipped videos would make every later diff misleading.
  const savedBaseline = Boolean(o.saveBaseline) && run.totals.failed === 0
  if (savedBaseline) await writeJson(baselinePath(o.paths), run)
  return { run, runPath, report, savedBaseline }
}

// ─── Re-score a saved run ───────────────────────────────────────────────────────

/**
 * Re-judges a saved run's clips with the current (or a given) judge, without re-running
 * the finder. Needed when the judge model or rubric changes (D-018). Coverage numbers
 * are kept: they come from the frozen lists.
 */
export async function rescoreRun(o: {
  run: EvalRun
  paths: EvalPaths
  dryRun: boolean
  judge?: ModelSpec
  saveBaseline?: boolean
  env: Env
  log: (line: string) => void
  signal?: AbortSignal
}): Promise<{ run: EvalRun; runPath: string; savedBaseline: boolean }> {
  const judge = setupJudge({
    finder: { provider: o.run.finder.provider as ProviderId, model: o.run.finder.model },
    override: o.judge,
    dryRun: o.dryRun,
    env: o.env,
  })
  const videos: RunVideo[] = []
  for (const v of o.run.videos) {
    if (v.status !== 'ok') {
      videos.push(v)
      continue
    }
    const state = newCallState()
    const scores = await judgeClips({
      model: judge.model,
      clips: v.clips.map((c, id) => ({
        id,
        start: c.start,
        end: c.end,
        context: c.context,
        text: c.text,
      })),
      settings: judge.settings,
      state,
      ...(o.signal ? { signal: o.signal } : {}),
    })
    const clips = v.clips.map((c, id) => ({ ...c, judge: scores.get(id) ?? null }))
    const { meanOverall, criteria } = videoScores(clips)
    videos.push({
      ...v,
      clips,
      meanOverall,
      criteria,
      sideBySide: null,
      judgeUsage: state.usage,
      judgeCostUsd: cost(judge.spec.provider, judge.spec.model, state.usage),
    })
    o.log(
      `${v.id}: judge ${meanOverall?.toFixed(2) ?? '—'} (was ${v.meanOverall?.toFixed(2) ?? '—'})`,
    )
  }
  const createdAt = new Date()
  const run: EvalRun = {
    ...o.run,
    createdAt: createdAt.toISOString(),
    judge: { ...judge.spec, version: JUDGE_VERSION },
    videos,
    totals: totals(videos, false),
  }
  const runPath = join(
    o.paths.data,
    'runs',
    `${stamp(createdAt)}_${safeName(run.finder.provider)}_${safeName(run.finder.model)}_${safeName(run.finder.promptVersion)}_rescored.json`,
  )
  await writeJson(runPath, run)
  const savedBaseline = Boolean(o.saveBaseline) && run.totals.failed === 0
  if (savedBaseline) await writeJson(baselinePath(o.paths), run)
  return { run, runPath, savedBaseline }
}

// ─── Compare two runs ───────────────────────────────────────────────────────────

export async function compareRuns(o: {
  a: EvalRun
  b: EvalRun
  paths: EvalPaths
  dryRun: boolean
  judge?: ModelSpec
  env: Env
  log: (line: string) => void
  signal?: AbortSignal
}): Promise<{ summary: string; path: string }> {
  const judge = setupJudge({
    finder: { provider: o.a.finder.provider as ProviderId, model: o.a.finder.model },
    override:
      o.judge ??
      (o.a.judge.provider === o.b.judge.provider && o.a.judge.model === o.b.judge.model
        ? { provider: o.a.judge.provider as ProviderId, model: o.a.judge.model }
        : undefined),
    dryRun: o.dryRun,
    env: o.env,
  })
  const state = newCallState()
  const rows: { id: string; winner: 'A' | 'B' | 'tie' }[] = []
  for (const va of o.a.videos) {
    const vb = o.b.videos.find((v) => v.id === va.id)
    if (va.status !== 'ok' || vb?.status !== 'ok') continue
    const toList = (v: RunVideo): ListClip[] =>
      v.clips.map((c) => ({ start: c.start, end: c.end, title: c.title, text: c.text }))
    const verdict = await compareLists({
      model: judge.model,
      first: toList(va),
      second: toList(vb),
      settings: judge.settings,
      state,
      ...(o.signal ? { signal: o.signal } : {}),
    })
    const winner = verdict === 'first' ? 'A' : verdict === 'second' ? 'B' : 'tie'
    rows.push({ id: va.id, winner })
    o.log(`${va.id}: ${winner === 'tie' ? 'tie' : `${winner} wins`}`)
  }
  const count = (w: string) => rows.filter((r) => r.winner === w).length
  const describe = (r: EvalRun) =>
    `${r.finder.provider}:${r.finder.model} prompt ${r.finder.promptVersion} (${r.createdAt})`
  const judgeCost = cost(judge.spec.provider, judge.spec.model, state.usage)
  const summary = [
    `A = ${describe(o.a)}`,
    `B = ${describe(o.b)}`,
    `Side by side over ${rows.length} video(s), judged in both orders by ${judge.spec.model} (${JUDGE_VERSION}): A ${count('A')} · B ${count('B')} · tie ${count('tie')}.`,
    `Judge cost: ${judgeCost === null ? 'unknown' : `$${judgeCost.toFixed(4)}`}.`,
  ].join('\n')
  const path = join(o.paths.data, 'comparisons', `${stamp(new Date())}.json`)
  await writeJson(path, {
    schema: 1,
    a: { finder: o.a.finder, createdAt: o.a.createdAt },
    b: { finder: o.b.finder, createdAt: o.b.createdAt },
    judge: { ...judge.spec, version: JUDGE_VERSION },
    results: rows,
    usage: state.usage,
  })
  return { summary, path }
}

// ─── Coverage lists and listing ─────────────────────────────────────────────────

export async function buildCoverageLists(o: {
  testSet: TestSet
  paths: EvalPaths
  dryRun: boolean
  judge?: ModelSpec
  videoIds?: readonly string[]
  refresh: boolean
  env: Env
  log: (line: string) => void
  signal?: AbortSignal
}): Promise<void> {
  const judge = o.judge
    ? setupJudge({
        finder: { provider: 'ollama', model: '' },
        override: o.judge,
        dryRun: o.dryRun,
        env: o.env,
      })
    : setupCoverageJudge(o.dryRun, o.env)
  for (const video of selectVideos(o.testSet, o.videoIds)) {
    const loaded = await loadTranscript(o.paths, video, o.dryRun)
    if (!loaded) {
      o.log(`${video.id}: no transcript yet; skipped`)
      continue
    }
    const exists = existsSync(coveragePath(o.paths, video.id))
    if (exists && !o.refresh) {
      o.log(`${video.id}: coverage already frozen`)
      continue
    }
    const cov = await ensureCoverage({
      paths: o.paths,
      video,
      transcript: loaded.transcript,
      judge,
      state: newCallState(),
      refresh: o.refresh,
      log: o.log,
      ...(o.signal ? { signal: o.signal } : {}),
    })
    o.log(`${video.id}: ${cov.moments.length} moments listed by ${cov.judge.model}`)
  }
}

export function listTestSet(testSet: TestSet, paths: EvalPaths): string {
  const rows = [['id', 'lang', 'format', 'length', 'transcript', 'coverage', 'url']]
  const fmtLen = (s: number) => `${Math.floor(s / 60)}m`
  for (const v of [...testSet.videos, ...testSet.backups]) {
    const backup = !testSet.videos.includes(v)
    rows.push([
      `${v.id}${backup ? ' (backup)' : ''}`,
      v.language,
      v.format,
      fmtLen(v.durationSec),
      existsSync(transcriptPath(paths, v.id)) ? 'yes' : 'no',
      existsSync(coveragePath(paths, v.id)) ? 'frozen' : '—',
      v.url,
    ])
  }
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)))
  const body = rows
    .map((r) =>
      r
        .map((c, i) => c.padEnd(widths[i]!))
        .join('  ')
        .trimEnd(),
    )
    .join('\n')
  return `Test set (${testSet.status}, proposed ${testSet.proposedOn}). Transcripts: ${paths.transcripts}/<id>/transcript.json\n\n${body}`
}
