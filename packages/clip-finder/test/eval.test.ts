import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, win32 } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { compareLists, judgeClips, pickJudge } from '../eval/judge'
import { commonDeltas, matchCoverage, textBetween } from '../eval/metrics'
import {
  baselinePath,
  coveragePath,
  defaultPaths,
  type EvalPaths,
  loadRun,
  loadTestSet,
  rescoreRun,
  resolveModel,
  runEval,
  selectVideos,
  transcriptPath,
  writeJson,
} from '../eval/run'
import { syntheticTranscript } from '../eval/synthetic'
import type { TestSet } from '../eval/types'
import { newCallState } from '../src/index'
import { json, outputName, scriptedModel } from './helpers'

const settings = { errorContext: { provider: 'anthropic' }, retry: { sleep: async () => {} } }

describe('coverage matching', () => {
  it('counts a moment as found when a clip covers at least half of the shorter span', () => {
    const moments = [
      { start: 0, end: 40 },
      { start: 100, end: 140 },
      { start: 300, end: 330 },
    ]
    const clips = [
      { start: 10, end: 45 },
      { start: 130, end: 200 },
    ]
    expect(matchCoverage(moments, clips)).toEqual({
      found: 1,
      total: 3,
      matched: [true, false, false],
    })
  })
})

describe('textBetween', () => {
  it('takes words whose midpoint is inside the span', () => {
    const words = [
      { text: 'a', start: 0, end: 1 },
      { text: 'b', start: 1, end: 2 },
      { text: 'c', start: 2, end: 3 },
    ]
    expect(textBetween(words, 0.6, 2.6)).toBe('b c')
    expect(textBetween(words, 0.6, 2.4)).toBe('b')
  })
})

describe('judge selection (D-018)', () => {
  const all = () => true
  it('uses a judge from a different provider than the finder', () => {
    expect(pickJudge({ provider: 'openai', model: 'x' }, all)?.provider).toBe('anthropic')
    expect(pickJudge({ provider: 'anthropic', model: 'x' }, all)?.provider).toBe('openai')
    expect(pickJudge({ provider: 'openrouter', model: 'anthropic/claude-x' }, all)?.provider).toBe(
      'openai',
    )
  })
  it('needs a key for the judge', () => {
    expect(pickJudge({ provider: 'openai', model: 'x' }, (p) => p === 'openai')).toBeUndefined()
  })
})

describe('judge calls', () => {
  it('reads clip scores leniently and clamps them to 1–5', async () => {
    const model = scriptedModel(() =>
      json({
        scores: [
          {
            id: 0,
            hook: 9,
            standalone: '3',
            payoff: 4,
            interest: 5,
            boundaries: 4,
            length: 4,
            overall: 4,
            note: 'ok',
          },
          { id: 7, overall: 3 },
          { id: 1, overall: 'x' },
        ],
      }),
    )
    const scores = await judgeClips({
      model,
      clips: [
        { id: 0, start: 0, end: 30, context: '', text: 'a' },
        { id: 1, start: 40, end: 70, context: '', text: 'b' },
      ],
      settings,
      state: newCallState(),
    })
    expect(scores.get(0)).toMatchObject({ hook: 5, standalone: 3, overall: 4 })
    expect(scores.has(1)).toBe(false)
    expect(scores.has(7)).toBe(false)
    expect(outputName(model.doGenerateCalls[0]!)).toBe('judge_scores')
  })

  it('judges side by side in both orders and calls disagreement a tie', async () => {
    const list = [{ start: 0, end: 30, title: 't', text: 'x' }]
    const consistent = scriptedModel((call) => json({ winner: call === 0 ? 'A' : 'B', reason: '' }))
    expect(
      await compareLists({
        model: consistent,
        first: list,
        second: list,
        settings,
        state: newCallState(),
      }),
    ).toBe('first')
    const biased = scriptedModel(() => json({ winner: 'A', reason: '' }))
    expect(
      await compareLists({
        model: biased,
        first: list,
        second: list,
        settings,
        state: newCallState(),
      }),
    ).toBe('tie')
  })
})

describe('paths', () => {
  it('works with Windows paths, accents and spaces', () => {
    const p = defaultPaths('C:\\Users\\João\\Área de Trabalho\\veroclip', {}, true, win32)
    expect(p.transcripts).toBe('C:\\Users\\João\\Área de Trabalho\\veroclip\\local\\eval')
    expect(p.data).toBe('C:\\Users\\João\\Área de Trabalho\\veroclip\\local\\eval\\dry-run')
    const media = defaultPaths(
      'C:\\repo',
      { VEROCLIP_TEST_MEDIA: 'D:\\Vídeos de teste' },
      false,
      win32,
    )
    expect(media.data).toBe('D:\\Vídeos de teste\\eval')
  })

  it('resolves preset aliases', () => {
    expect(resolveModel('anthropic', 'budget')).toBe('claude-haiku-5-5')
    expect(resolveModel('ollama', undefined)).toBe('qwen3.5:4b')
    expect(resolveModel('openai', 'my-model')).toBe('my-model')
  })
})

describe('the test set example', () => {
  it('is valid, within 20–120 minutes, and names no real video', async () => {
    const set = await loadTestSet(join(import.meta.dirname, '..', 'eval', 'test-set.example.json'))
    expect(new Set(set.videos.map((v) => v.language))).toEqual(new Set(['en', 'pt']))
    for (const v of [...set.videos, ...set.backups]) {
      expect(v.durationSec).toBeGreaterThanOrEqual(20 * 60)
      expect(v.durationSec).toBeLessThanOrEqual(120 * 60)
      // The real list lives in git-ignored local/eval/test-set.json.
      expect(new URL(v.url).hostname).toBe('example.com')
    }
    const ids = [...set.videos, ...set.backups].map((v) => v.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

// ─── The whole eval, offline ────────────────────────────────────────────────────

describe('runEval --dry-run', () => {
  let dir = ''
  let paths: EvalPaths
  const testSet: TestSet = {
    version: 1,
    status: 'proposed',
    proposedOn: '2026-11-08',
    videos: [
      {
        id: 'en-short',
        url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
        title: 'Short',
        channel: 'C',
        language: 'en',
        format: 'interview',
        durationSec: 1500,
        why: 'test',
      },
      {
        id: 'pt-long',
        url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb',
        title: 'Long',
        channel: 'C',
        language: 'pt',
        format: 'panel',
        durationSec: 7000,
        why: 'test',
      },
    ],
    backups: [],
  }
  const base = () => ({
    testSet,
    paths,
    dryRun: true,
    finder: { provider: 'openai' as const, model: 'recommended' },
    promptVersion: 'v1',
    env: {},
    log: () => {},
  })

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'veroclip-eval-'))
    paths = defaultPaths(dir, {}, true)
    // One cached transcript; the other video falls back to a synthetic one.
    await writeJson(transcriptPath(paths, 'en-short'), syntheticTranscript(testSet.videos[0]!))
  })
  afterAll(() => rm(dir, { recursive: true, force: true }))

  it('runs, judges, freezes coverage and saves a baseline', async () => {
    const { run, runPath, report, savedBaseline } = await runEval({ ...base(), saveBaseline: true })
    expect(savedBaseline).toBe(true)
    expect(basename(runPath)).not.toContain(':')
    expect(run.videos.map((v) => [v.id, v.status, v.transcript])).toEqual([
      ['en-short', 'ok', 'cached'],
      ['pt-long', 'ok', 'synthetic'],
    ])
    const long = run.videos[1]!
    expect(long.chunks).toBeGreaterThan(1)
    expect(long.ranked).toBe(true)
    for (const v of run.videos) {
      expect(v.clips.length).toBeGreaterThan(0)
      expect(v.clips.every((c) => c.judge !== null && c.text.length > 0)).toBe(true)
      expect(v.meanOverall).not.toBeNull()
      expect(v.coverage!.total).toBeGreaterThan(0)
      expect(v.finderCostUsd).toBeGreaterThan(0)
      expect(v.judgeCostUsd).toBeGreaterThan(0)
      expect(existsSync(coveragePath(paths, v.id))).toBe(true)
    }
    expect(run.judge).toEqual({
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      version: 'judge-v1',
    })
    expect(report).toContain('TOTAL')
    expect(await loadRun(baselinePath(paths))).toEqual(await loadRun(runPath))
  })

  it('reuses frozen coverage, diffs against the baseline and judges side by side', async () => {
    const frozen = await readFile(coveragePath(paths, 'pt-long'), 'utf8')
    const { run, report } = await runEval({
      ...base(),
      finder: { provider: 'anthropic', model: 'budget' },
      videoIds: ['pt-long'],
      sideBySide: true,
    })
    expect(await readFile(coveragePath(paths, 'pt-long'), 'utf8')).toBe(frozen)
    expect(run.judge.provider).toBe('openai')
    expect(run.videos[0]!.sideBySide).not.toBeNull()
    expect(run.totals.sideBySide).not.toBeNull()
    expect(report).toContain('Re-score the baseline')
    const d = commonDeltas(run, await loadRun(baselinePath(paths)))
    expect(d.videos).toBe(1)
  })

  it('re-scores a saved run with another judge', async () => {
    const baseline = await loadRun(baselinePath(paths))
    const { run } = await rescoreRun({
      run: baseline,
      paths,
      dryRun: true,
      judge: { provider: 'openai', model: 'gpt-6.1-sol' },
      env: {},
      log: () => {},
    })
    expect(run.judge.model).toBe('gpt-6.1-sol')
    expect(run.videos.map((v) => v.coverage)).toEqual(baseline.videos.map((v) => v.coverage))
  })

  it('skips videos without transcripts in real runs and refuses that baseline', async () => {
    const realPaths = defaultPaths(dir, {}, false)
    const { run, savedBaseline } = await runEval({
      ...base(),
      paths: realPaths,
      dryRun: false,
      env: { OPENAI_API_KEY: 'sk-test-not-used', ANTHROPIC_API_KEY: 'sk-ant-test-not-used' },
      videoIds: ['pt-long'],
      saveBaseline: true,
    })
    expect(run.videos[0]!.status).toBe('missing-transcript')
    expect(savedBaseline).toBe(false)
    expect(existsSync(baselinePath(realPaths))).toBe(false)
  })

  it('explains missing keys instead of calling anything', async () => {
    await expect(
      runEval({ ...base(), dryRun: false, paths: defaultPaths(dir, {}, false) }),
    ).rejects.toThrow(/OPENAI_API_KEY in \.env\.local/)
  })

  it('rejects unknown video ids', () => {
    expect(() => selectVideos(testSet, ['nope'])).toThrow(/Unknown video id/)
  })
})
