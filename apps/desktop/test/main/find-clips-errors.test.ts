import { type AppError, ERROR_CODES } from '@shared/errors'
import { ClipFinderError, DEFAULT_CALL_TIMEOUT_MS } from '@veroclip/clip-finder'
import { resources } from '@veroclip/i18n'
import { describe, expect, it } from 'vitest'
import { toAppError } from '../../src/main/pipeline/find-clips-stage'

const code = (e: unknown) => (e as AppError).code

describe('clip-finder errors shown to the user', () => {
  it('tells a slow local model apart from a slow cloud provider', () => {
    expect(code(toAppError(new ClipFinderError('timeout', 'x', { provider: 'ollama' })))).toBe(
      'ollamaTooSlow',
    )
    expect(code(toAppError(new ClipFinderError('timeout', 'x', { provider: 'openai' })))).toBe(
      'aiTimeout',
    )
    expect(
      code(toAppError(new ClipFinderError('ollama-not-running', 'x', { provider: 'ollama' }))),
    ).toBe('ollamaNotRunning')
  })

  it("states Ollama's real time limit, and covers both a stuck and a slow model", () => {
    const minutes = DEFAULT_CALL_TIMEOUT_MS.ollama / 60_000
    const en = (resources.en.translation.errors as Record<string, string>).ollamaTooSlow!
    const pt = (resources['pt-BR'].translation.errors as Record<string, string>).ollamaTooSlow!
    expect(en).toContain(`${minutes} minutes`)
    expect(pt).toContain(`${minutes} minutos`)
    expect(en).toMatch(/restart/)
    expect(en).toMatch(/smaller/)
  })

  it('has EN and PT-BR text for every AI error, with something to do next', () => {
    const codes = ERROR_CODES.filter((c) => /^(ai|ollama|apiKey|model)/.test(c))
    expect(codes).toContain('ollamaTooSlow')
    for (const lang of ['en', 'pt-BR'] as const) {
      const errors = resources[lang].translation.errors as Record<string, string>
      for (const c of codes) expect(errors[c]?.length, `${lang} ${c}`).toBeGreaterThan(40)
    }
  })
})
