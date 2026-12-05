import { describe, expect, it } from 'vitest'
import { SettingsPatchSchema, SettingsSchema } from '../../src/shared/settings'

describe('SettingsPatchSchema', () => {
  it('keeps only the fields a patch sets (no defaults filled in)', () => {
    expect(SettingsPatchSchema.parse({ theme: 'dark' })).toEqual({ theme: 'dark' })
    expect(SettingsPatchSchema.parse({ ai: { provider: 'ollama' } })).toEqual({
      ai: { provider: 'ollama' },
    })
    expect(SettingsPatchSchema.parse({ transcription: { engine: 'groq' } })).toEqual({
      transcription: { engine: 'groq' },
    })
    expect(SettingsPatchSchema.parse({ exportFolder: null })).toEqual({ exportFolder: null })
  })

  it('covers every renderer-editable setting', () => {
    const editable = Object.keys(SettingsSchema.shape).filter((k) => k !== 'installId')
    expect(Object.keys(SettingsPatchSchema.shape).sort()).toEqual(editable.sort())
  })

  it('patches one provider’s model or base URL, and only known providers', () => {
    expect(SettingsPatchSchema.parse({ ai: { models: { ollama: 'qwen3.5:4b' } } })).toEqual({
      ai: { models: { ollama: 'qwen3.5:4b' } },
    })
    expect(() => SettingsPatchSchema.parse({ ai: { models: { elsewhere: 'x' } } })).toThrow()
    expect(() => SettingsPatchSchema.parse({ ai: { baseUrls: { openai: 3 } } })).toThrow()
  })

  it('rejects the app’s own records and bad values', () => {
    expect(() => SettingsPatchSchema.parse({ theme: 'blue' })).toThrow()
    expect(SettingsPatchSchema.parse({ transcription: { localRtf: 0.1 } })).toEqual({
      transcription: {},
    })
  })
})
