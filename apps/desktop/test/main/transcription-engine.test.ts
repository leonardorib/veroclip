/**
 * Runs the real engine (sherpa-onnx + Parakeet + Silero) on a real recording. Needs the
 * ~640 MB of models, so it only runs when both are given:
 *   VEROCLIP_MODELS_DIR=<data dir>/Models  (as installed by `pnpm cli models download`)
 *   VEROCLIP_TEST_WAV=<a 16 kHz mono WAV with speech, ideally under a minute>
 */
import { describe, expect, it } from 'vitest'
import { transcriptionModelPaths } from '../../src/main/transcription/models'
import { SherpaEngine } from '../../src/main/transcription/sherpa-engine'

const modelsDir = process.env.VEROCLIP_MODELS_DIR
const wav = process.env.VEROCLIP_TEST_WAV

describe.skipIf(!modelsDir || !wav)('SherpaEngine (real models)', () => {
  it('transcribes speech into ordered words inside the speech regions', async () => {
    const engine = new SherpaEngine({ models: transcriptionModelPaths(modelsDir!), threads: 2 })
    const progress: number[] = []
    const r = await engine.transcribe(
      { wavPath: wav!, language: 'pt' },
      { onProgress: (p) => progress.push(p.fraction) },
    )
    expect(r.words.length).toBeGreaterThan(10)
    expect(r.speech.length).toBeGreaterThan(0)
    expect(progress.at(-1)).toBe(1)
    let prev = 0
    for (const w of r.words) {
      expect(w.start).toBeGreaterThanOrEqual(prev - 1e-6)
      expect(w.end).toBeGreaterThan(w.start)
      expect(w.end).toBeLessThanOrEqual(r.duration + 1e-6)
      prev = w.end
    }
    // Nearly every word falls inside (or right next to) a detected speech region.
    const inside = r.words.filter((w) =>
      r.speech.some(([s, e]) => w.start >= s - 0.5 && w.end <= e + 0.5),
    )
    expect(inside.length / r.words.length).toBeGreaterThan(0.95)
  }, 300_000)

  it('detects speech alone, without loading Parakeet (D-025)', async () => {
    const engine = new SherpaEngine({
      models: transcriptionModelPaths(modelsDir!),
      vad: { minSilenceSeconds: 0.15 },
    })
    const r = await engine.detectSpeech({ wavPath: wav!, language: 'pt' })
    expect(r.words).toEqual([])
    expect(r.speech.length).toBeGreaterThan(0)
    let prev = 0
    for (const [s, e] of r.speech) {
      expect(s).toBeGreaterThanOrEqual(prev)
      expect(e).toBeGreaterThan(s)
      prev = e
    }
    expect(r.stats.speechSeconds).toBeGreaterThan(0)
  }, 300_000)

  it('stops when cancelled', async () => {
    const engine = new SherpaEngine({ models: transcriptionModelPaths(modelsDir!), threads: 2 })
    const controller = new AbortController()
    controller.abort()
    await expect(
      engine.transcribe({ wavPath: wav!, language: 'pt' }, { signal: controller.signal }),
    ).rejects.toThrow(/cancelled/)
  }, 300_000)
})
