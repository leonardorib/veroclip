/**
 * Where the app sends cloud transcription requests (D-025). End-to-end tests point it at
 * a local fake with `VEROCLIP_GROQ_BASE_URL`, honored only in test runs. Keys never come
 * from the environment in the app (CLAUDE.md); this is only an address.
 */
import { GROQ_BASE_URL } from './client'

export function groqBaseUrl(): string {
  const override =
    process.env.VEROCLIP_TEST === '1' ? process.env.VEROCLIP_GROQ_BASE_URL?.trim() : undefined
  return override || GROQ_BASE_URL
}
