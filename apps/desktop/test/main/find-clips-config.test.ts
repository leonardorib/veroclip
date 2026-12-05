import { SettingsSchema } from '@shared/settings'
import { defaultModelFor } from '@veroclip/clip-finder'
import { describe, expect, it } from 'vitest'
import { modelConfigFromSettings } from '../../src/main/pipeline/find-clips-stage'

const ai = (value: unknown) => SettingsSchema.parse({ ai: value }).ai

describe('the clip finder’s model config from settings', () => {
  it("uses only the selected provider's model and base URL", () => {
    const settings = ai({
      provider: 'openai',
      models: { ollama: 'qwen3.5:4b', openrouter: 'some/model' },
      baseUrls: { openrouter: 'https://router.example/v1' },
    })
    // The key goes to OpenAI with OpenAI's default model, never to OpenRouter's URL.
    expect(modelConfigFromSettings(settings, 'sk-test')).toEqual({
      provider: 'openai',
      model: defaultModelFor('openai'),
      apiKey: 'sk-test',
    })
  })

  it("takes the provider's own model and URL when they're set", () => {
    const settings = ai({
      provider: 'openrouter',
      models: { openrouter: ' some/model ' },
      baseUrls: { openrouter: 'https://router.example/v1' },
    })
    expect(modelConfigFromSettings(settings, 'key')).toEqual({
      provider: 'openrouter',
      model: 'some/model',
      apiKey: 'key',
      baseUrl: 'https://router.example/v1',
    })
  })

  it('points Ollama at its address, with its suggested model by default', () => {
    const settings = ai({
      provider: 'ollama',
      ollamaAddress: 'http://localhost:11434/',
      baseUrls: { openai: 'https://proxy.example/v1' },
    })
    expect(modelConfigFromSettings(settings)).toEqual({
      provider: 'ollama',
      model: 'qwen3.5:4b',
      baseUrl: 'http://localhost:11434/v1',
    })
  })

  it('leaves the model empty when the provider has no suggestion', () => {
    expect(modelConfigFromSettings(ai({ provider: 'openai-compatible' })).model).toBe('')
  })
})
