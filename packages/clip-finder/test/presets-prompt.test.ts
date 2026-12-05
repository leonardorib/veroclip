import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  defaultModelFor,
  findPreset,
  MODEL_PRESETS,
  pricingFor,
  providerOfPresetModel,
} from '../src/presets'
import { describeLanguage, getPromptSet, idealRange, PROMPT_VERSION, PROMPTS } from '../src/prompt'
import { estimateCost } from '../src/usage'
import { makeLines } from './helpers'

describe('presets (D-018)', () => {
  it('has a recommended and a budget model for OpenAI, Anthropic and Google, plus one Ollama model', () => {
    for (const provider of ['openai', 'anthropic', 'google'] as const) {
      expect(findPreset(provider, 'recommended')?.model).toBeTruthy()
      expect(findPreset(provider, 'budget')?.model).toBeTruthy()
    }
    expect(MODEL_PRESETS.filter((p) => p.provider === 'ollama')).toHaveLength(1)
  })

  it('marks every preset as pending the eval', () => {
    expect(MODEL_PRESETS.every((p) => p.status === 'pending-eval')).toBe(true)
  })

  it('prices presets, including through OpenRouter', () => {
    const p = findPreset('anthropic', 'recommended')!
    expect(pricingFor('anthropic', p.model)).toEqual(p.pricing)
    expect(pricingFor('openrouter', p.openRouterModel!)).toEqual(p.pricing)
    expect(pricingFor('openai', 'some-unknown-model')).toBeUndefined()
  })
})

describe('estimateCost', () => {
  it('prices fresh input, cached input and output', () => {
    const usage = {
      inputTokens: 1_000_000,
      cachedInputTokens: 500_000,
      outputTokens: 100_000,
      reasoningTokens: 0,
      totalTokens: 1_100_000,
    }
    expect(
      estimateCost(usage, { inputPerMTok: 2, outputPerMTok: 10, cachedInputPerMTok: 0.2 }),
    ).toBeCloseTo(1 + 0.1 + 1)
  })
})

describe('prompts', () => {
  it('registers the current version', () => {
    expect(getPromptSet()).toBe(PROMPTS[PROMPT_VERSION])
    expect(getPromptSet('nope')).toBeUndefined()
  })

  it('names languages in English, with pt meaning Brazilian Portuguese', () => {
    expect(describeLanguage('pt')).toBe('Brazilian Portuguese')
    expect(describeLanguage('en')).toBe('English')
    expect(describeLanguage('es')).toBe('Spanish')
    expect(describeLanguage('!!')).toContain('"!!"')
  })

  it('suggests an ideal length inside the allowed range', () => {
    expect(idealRange(15, 90)).toEqual([25, 60])
    expect(idealRange(15, 30)).toEqual([25, 30])
    expect(idealRange(60, 60)).toBeNull()
  })

  it('keeps instructions static and puts the transcript before the task', () => {
    const p = getPromptSet()!
    const a = p.candidates({
      lines: makeLines(5),
      width: 4,
      language: 'en',
      minDuration: 15,
      maxDuration: 90,
      maxClips: 5,
    })
    const b = p.candidates({
      lines: makeLines(9),
      width: 4,
      language: 'pt',
      minDuration: 20,
      maxDuration: 60,
      maxClips: 3,
      part: { index: 2, total: 3 },
    })
    expect(a.instructions).toBe(b.instructions)
    expect(a.prompt.indexOf('<transcript>')).toBeLessThan(a.prompt.indexOf('Return up to'))
    expect(b.prompt).toContain('part 2 of 3')
    expect(a.prompt).not.toContain('part ')
  })
})

describe('platform neutrality (CLAUDE.md)', () => {
  const srcDir = join(import.meta.dirname, '..', 'src')
  const files = readdirSync(srcDir).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))

  it.each(files)('%s uses no Node, Electron, DOM or environment APIs', (file) => {
    const code = readFileSync(join(srcDir, file), 'utf8')
    expect(code).not.toMatch(/from ['"](node:|fs|path|os|child_process|electron)/)
    expect(code).not.toMatch(/\bprocess\.|\bdocument\.|\blocalStorage\b|\bnavigator\.|\bBuffer\b/)
  })
})

describe('default models and where a suggested model belongs', () => {
  it('uses the recommended preset, or the local one for Ollama, and none without presets', () => {
    expect(defaultModelFor('openai')).toBe(findPreset('openai', 'recommended')?.model)
    expect(defaultModelFor('ollama')).toBe('qwen3.5:4b')
    expect(defaultModelFor('openrouter')).toBeUndefined()
    expect(defaultModelFor('openai-compatible')).toBeUndefined()
  })

  it("finds a preset model's provider, OpenRouter IDs included", () => {
    expect(providerOfPresetModel('qwen3.5:4b')).toBe('ollama')
    expect(providerOfPresetModel(' gpt-6-luna ')).toBe('openai')
    expect(providerOfPresetModel('openai/gpt-6.1-sol')).toBe('openrouter')
    expect(providerOfPresetModel('my-own-model')).toBeUndefined()
  })
})
