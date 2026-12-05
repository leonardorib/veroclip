/**
 *   pnpm cli find-clips <project-id | file> [--provider openai --model <id> [--base-url …]] [--sample] [--force]
 *
 * Dev CLI only: keys come from the git-ignored .env.local (loaded at CLI start, D-024),
 * never from the app's key store or settings. `--sample` uses the offline sample runner (no AI,
 * no cost) to exercise the pipeline.
 */
import { parseArgs } from 'node:util'
import {
  createDirectRunner,
  hasLongCalls,
  type ModelConfig,
  PROVIDER_IDS,
} from '@veroclip/clip-finder'
import { runFindClipsStage, toAppError } from '../pipeline/find-clips-stage'
import { longWaitFetch } from '../pipeline/local-ai-fetch'
import { createSampleRunner } from '../pipeline/sample-runner'
import { registerCliCommand } from './index'
import { resolveProject } from './pipeline-commands'
import { progressPrinter } from './progress'

const KEY_ENV: Record<string, string> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  google: 'GOOGLE_GENERATIVE_AI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
}

registerCliCommand('find-clips', {
  summary: 'Find clips in a transcribed project (writes clips.json, cached)',
  usage:
    'find-clips <project-id | file> [--provider <p> --model <id> [--base-url <url>]] [--sample] [--force]',
  async run(ctx, argv) {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        provider: { type: 'string', default: 'openai' },
        model: { type: 'string' },
        'base-url': { type: 'string' },
        sample: { type: 'boolean' },
        force: { type: 'boolean' },
        lang: { type: 'string' },
      },
    })
    const target = positionals[0]
    if (!target) return 2
    const id = await resolveProject(ctx, target, values.lang)
    let runner = createSampleRunner()
    if (!values.sample) {
      const provider = values.provider as ModelConfig['provider']
      if (!(PROVIDER_IDS as readonly string[]).includes(provider)) {
        console.error(`Unknown provider ${provider}. Use one of: ${PROVIDER_IDS.join(', ')}`)
        return 2
      }
      if (!values.model) {
        console.error('Pass --model <id> (or --sample for the offline sample runner).')
        return 2
      }
      const envName = KEY_ENV[provider]
      const apiKey = envName ? process.env[envName] : undefined
      try {
        runner = createDirectRunner(
          {
            provider,
            model: values.model,
            ...(apiKey ? { apiKey } : {}),
            ...(values['base-url'] ? { baseUrl: values['base-url'] } : {}),
          },
          hasLongCalls(provider) ? { fetch: longWaitFetch() } : {},
        )
      } catch (err) {
        throw toAppError(err)
      }
    }
    const p = progressPrinter()
    const t0 = Date.now()
    const r = await runFindClipsStage(ctx, id, runner, {
      force: values.force,
      onProgress: (f) => p.update('find-clips', f),
    })
    p.done()
    const clips = await ctx.projects.clips(id)
    for (const [i, c] of (clips?.clips ?? []).entries()) {
      const [s, e] = [c.ranges[0]![0], c.ranges[c.ranges.length - 1]![1]]
      console.error(
        `#${i + 1} ${Math.round(c.score)}  ${s.toFixed(1)}–${e.toFixed(1)}s  ${c.title}`,
      )
    }
    console.log(
      JSON.stringify({ id, ...r, seconds: (Date.now() - t0) / 1000, runner: runner.info }),
    )
    return 0
  },
})
