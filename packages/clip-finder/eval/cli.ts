/**
 * `pnpm eval`: the clip-quality eval (D-018). Dev only.
 *
 * Keys come from `.env.local` at the repo root, loaded by Node's `--env-file-if-exists`
 * (see package.json). They are passed to the providers and never printed.
 *
 * The test set is `local/eval/test-set.json` (git-ignored; see test-set.example.json).
 * A dry run without one uses the example's placeholder videos.
 */
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  ClipFinderError,
  PROMPT_VERSION,
  PROMPTS,
  PROVIDER_IDS,
  type ProviderId,
  type ReasoningLevel,
} from '../src/index'
import { formatReport } from './metrics'
import {
  buildCoverageLists,
  compareRuns,
  defaultPaths,
  listTestSet,
  loadRun,
  loadTestSet,
  rescoreRun,
  runEval,
  testSetPath,
} from './run'
import type { ModelSpec } from './types'

const HELP = `pnpm eval [command] [options]

Commands:
  run (default)        Run the finder on the test set (local/eval/test-set.json), judge
                       every clip, report scores,
                       coverage and cost per video, and the diff from the baseline.
  compare <a> <b>      Side-by-side judgment of two saved runs (run JSON files).
  rescore <run>        Re-judge a saved run's clips with the current (or --judge) judge,
                       e.g. after the judge changed; add --save-baseline to keep it.
  coverage             Freeze the judge's coverage lists (once per video).
  list                 Show the test set and which transcripts are cached.

Options (run):
  --provider <id>      ${PROVIDER_IDS.join(' | ')} (default: openai)
  --model <id>         Model ID, or "recommended" / "budget" (default: recommended)
  --base-url <url>     For ollama / openai-compatible endpoints
  --prompt <version>   Prompt version (default: ${PROMPT_VERSION}; known: ${Object.keys(PROMPTS).join(', ')})
  --reasoning <level>  none | minimal | low | medium | high
  --chunk-tokens <n>   Transcript tokens per window (default: per provider)
  --videos <ids>       Comma-separated video ids (default: the whole test set)
  --limit <n>          Only the first n videos
  --judge <p:model>    Override the pinned judge (scores then aren't comparable)
  --side-by-side       Also judge each video's clip list against the baseline's
  --save-baseline      Save this run as the new baseline
  --refresh            (coverage) rebuild frozen coverage lists
  --dry-run            Mock models, no network, no cost; writes under local/eval/dry-run/
  --help`

const EXAMPLE_TEST_SET = fileURLToPath(new URL('./test-set.example.json', import.meta.url))

/** The real test set, or the example's placeholders for a dry run without one. */
function chooseTestSet(file: string, dryRun: boolean): string {
  if (existsSync(file)) return file
  if (dryRun) return EXAMPLE_TEST_SET
  throw new Error(
    `No test set at ${file}. Copy packages/clip-finder/eval/test-set.example.json there and list the videos to evaluate.`,
  )
}

function parseJudge(value: string | undefined): ModelSpec | undefined {
  if (!value) return undefined
  const i = value.indexOf(':')
  const provider = value.slice(0, i) as ProviderId
  if (i < 1 || !PROVIDER_IDS.includes(provider)) {
    throw new Error(`--judge must look like anthropic:claude-sonnet-5-5`)
  }
  return { provider, model: value.slice(i + 1) }
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      provider: { type: 'string' },
      model: { type: 'string' },
      'base-url': { type: 'string' },
      prompt: { type: 'string' },
      reasoning: { type: 'string' },
      'chunk-tokens': { type: 'string' },
      videos: { type: 'string' },
      limit: { type: 'string' },
      judge: { type: 'string' },
      'side-by-side': { type: 'boolean' },
      'save-baseline': { type: 'boolean' },
      refresh: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (values.help) {
    console.log(HELP)
    return 0
  }
  const command = positionals[0] ?? 'run'
  const dryRun = Boolean(values['dry-run'])
  const env = process.env
  const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
  const paths = defaultPaths(repoRoot, env, dryRun)
  const testSet = await loadTestSet(chooseTestSet(testSetPath(paths), dryRun))
  const log = (line: string) => console.log(line)
  const videoIds = values.videos
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const judge = parseJudge(values.judge)

  const controller = new AbortController()
  process.once('SIGINT', () => {
    console.log('\nCancelling…')
    controller.abort()
  })

  switch (command) {
    case 'list':
      console.log(listTestSet(testSet, paths))
      return 0
    case 'coverage':
      await buildCoverageLists({
        testSet,
        paths,
        dryRun,
        ...(judge ? { judge } : {}),
        ...(videoIds ? { videoIds } : {}),
        refresh: Boolean(values.refresh),
        env,
        log,
        signal: controller.signal,
      })
      return 0
    case 'compare': {
      const [a, b] = positionals.slice(1)
      if (!a || !b) throw new Error('Usage: pnpm eval compare <runA.json> <runB.json>')
      const { summary, path } = await compareRuns({
        a: await loadRun(a),
        b: await loadRun(b),
        paths,
        dryRun,
        ...(judge ? { judge } : {}),
        env,
        log,
        signal: controller.signal,
      })
      console.log(`\n${summary}\nSaved: ${path}`)
      return 0
    }
    case 'rescore': {
      const file = positionals[1]
      if (!file) throw new Error('Usage: pnpm eval rescore <run.json> [--judge p:model]')
      const { run, runPath, savedBaseline } = await rescoreRun({
        run: await loadRun(file),
        paths,
        dryRun,
        ...(judge ? { judge } : {}),
        saveBaseline: Boolean(values['save-baseline']),
        env,
        log,
        signal: controller.signal,
      })
      console.log(`\n${formatReport(run)}\n\nSaved: ${runPath}`)
      if (savedBaseline) console.log('Saved as the new baseline.')
      return 0
    }
    case 'run': {
      const provider = (values.provider ?? 'openai') as ProviderId
      if (!PROVIDER_IDS.includes(provider)) throw new Error(`Unknown provider "${provider}".`)
      const promptVersion = values.prompt ?? PROMPT_VERSION
      if (!PROMPTS[promptVersion]) throw new Error(`Unknown prompt version "${promptVersion}".`)
      const { report, runPath, run, savedBaseline } = await runEval({
        testSet,
        paths,
        dryRun,
        finder: {
          provider,
          model: values.model ?? 'recommended',
          ...(values['base-url'] ? { baseUrl: values['base-url'] } : {}),
        },
        promptVersion,
        ...(values.reasoning ? { reasoning: values.reasoning as ReasoningLevel } : {}),
        ...(values['chunk-tokens'] ? { chunkTokens: Number(values['chunk-tokens']) } : {}),
        ...(judge ? { judge } : {}),
        ...(videoIds ? { videoIds } : {}),
        ...(values.limit ? { limit: Number(values.limit) } : {}),
        saveBaseline: Boolean(values['save-baseline']),
        sideBySide: Boolean(values['side-by-side']),
        refreshCoverage: Boolean(values.refresh),
        env,
        log,
        signal: controller.signal,
      })
      console.log(`\n${report}\n\nSaved: ${runPath}`)
      if (savedBaseline) console.log('Saved as the new baseline.')
      else if (values['save-baseline']) {
        console.log('Not saved as the baseline: some videos failed or had no transcript.')
      }
      return run.totals.failed > 0 ? 1 : 0
    }
    default:
      console.log(HELP)
      return 2
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    // Typed finder errors are already redacted; never print raw provider errors (keys).
    if (error instanceof ClipFinderError) {
      console.error(
        `Error (${error.kind}): ${error.message}${error.detail ? `\n  ${error.detail}` : ''}`,
      )
    } else {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`)
    }
    process.exitCode = 1
  },
)
