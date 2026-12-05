/**
 * How long transcription will take, before it starts (D-025, design.md §1): from the
 * video's length, this machine's measured local speed and Groq's last known allowance.
 * Rough by design; the processing view shows the real progress.
 */

import type { TranscriptionEstimate } from '@shared/ipc'
import {
  availableAt,
  GROQ_FREE_AUDIO_SECONDS_PER_HOUR,
  isFreePlan,
  type QuotaSnapshot,
} from './cloud/quota'
import { OVERLAP_SEC, WINDOW_SEC } from './windowed'

export type { TranscriptionEstimate }

/** Until this machine has been measured (research/transcription.md: 0.03–0.4). */
export const DEFAULT_LOCAL_RTF = 0.3

/** Cloud seconds per audio second, uploads included (25 min took 3–4 s; 2.5 h ≈ 1–2 min). */
const CLOUD_SEC_PER_AUDIO_SEC = 0.01

export interface EstimateInput {
  audioSec: number
  /** Groq is chosen in Settings and a key is saved. */
  cloud: boolean
  quota: QuotaSnapshot | null
  localRtf: number | null
  /** Parakeet's models are installed. */
  localAvailable: boolean
  now: number
}

/** Audio actually sent: windows overlap by 30 s. */
export function gridSeconds(audioSec: number): number {
  if (audioSec <= WINDOW_SEC + OVERLAP_SEC) return audioSec
  const windows = Math.ceil((audioSec - OVERLAP_SEC) / WINDOW_SEC)
  return audioSec + (windows - 1) * OVERLAP_SEC
}

export function estimateTranscription(i: EstimateInput): TranscriptionEstimate {
  const rtf = i.localRtf ?? DEFAULT_LOCAL_RTF
  const localSeconds = 10 + i.audioSec * rtf
  if (!i.cloud) {
    return {
      engine: 'local',
      seconds: localSeconds,
      localSeconds,
      cloudNowSec: null,
      limitAudioSec: null,
      freePlan: null,
    }
  }
  const limit = i.quota?.limitAudioSec ?? GROQ_FREE_AUDIO_SECONDS_PER_HOUR
  const available = i.quota ? availableAt(i.quota, i.now) : limit
  const sent = gridSeconds(i.audioSec)
  let seconds = 10 + Math.min(sent, available) * CLOUD_SEC_PER_AUDIO_SEC
  const rest = sent - available
  if (rest > 0) {
    // The allowance refills while Parakeet works from the end; both shrink the rest.
    const rate = limit / 3600 + (i.localAvailable ? 1 / rtf : 0)
    seconds += rest / rate
  }
  return {
    engine: 'groq',
    seconds,
    localSeconds,
    cloudNowSec: Math.min(i.audioSec, Math.max(0, available)),
    limitAudioSec: i.quota?.limitAudioSec ?? null,
    freePlan: isFreePlan(i.quota?.limitAudioSec ?? null),
  }
}
