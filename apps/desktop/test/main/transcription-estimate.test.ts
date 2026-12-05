import { describe, expect, it } from 'vitest'
import { estimateTranscription, gridSeconds } from '../../src/main/transcription/estimate'

const base = { localAvailable: true, now: 0, quota: null, localRtf: 0.4 }

describe('estimateTranscription', () => {
  it('counts the overlap between windows', () => {
    expect(gridSeconds(500)).toBe(500)
    expect(gridSeconds(9000)).toBe(9000 + 14 * 30)
  })

  it('uses this machine’s speed for local transcription', () => {
    const e = estimateTranscription({ ...base, audioSec: 9000, cloud: false })
    expect(e.engine).toBe('local')
    expect(e.seconds).toBeCloseTo(10 + 3600)
  })

  it('is about a minute or two when Groq’s allowance covers the video', () => {
    const e = estimateTranscription({
      ...base,
      audioSec: 3600,
      cloud: true,
      quota: { limitAudioSec: 7200, remainingAudioSec: 7200, at: 0 },
    })
    expect(e.engine).toBe('groq')
    expect(e.seconds).toBeLessThan(120)
    expect(e.cloudNowSec).toBe(3600)
    expect(e.freePlan).toBe(true)
  })

  it('combines the refill and Parakeet when the allowance is short (2.5 h, 1 h left)', () => {
    const e = estimateTranscription({
      ...base,
      audioSec: 9000,
      cloud: true,
      quota: { limitAudioSec: 7200, remainingAudioSec: 3600, at: 0 },
    })
    expect(e.cloudNowSec).toBe(3600)
    // The scheduler test measured ~1350 s for this case; local alone is 3600 s.
    expect(e.seconds).toBeGreaterThan(900)
    expect(e.seconds).toBeLessThan(1600)
    expect(e.localSeconds).toBeCloseTo(3610)
  })

  it('counts the refill since the last reading', () => {
    const e = estimateTranscription({
      ...base,
      audioSec: 3600,
      cloud: true,
      quota: { limitAudioSec: 7200, remainingAudioSec: 0, at: 0 },
      now: 3600_000,
    })
    expect(e.cloudNowSec).toBe(3600)
  })
})
