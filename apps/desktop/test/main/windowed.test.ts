import { describe, expect, it } from 'vitest'
import {
  chooseCut,
  transcribeWindowed,
  type WindowRun,
} from '../../src/main/transcription/windowed'

/** A fake 0.4 s word every 0.5 s, with a 1.5 s pause every 20 words. */
function fakeWords(total: number) {
  const words: { text: string; start: number; end: number }[] = []
  let t = 0
  let n = 0
  while (t + 0.4 < total) {
    words.push({ text: `w${n}`, start: t, end: t + 0.4 })
    n++
    t += n % 20 === 0 ? 1.9 : 0.5
  }
  return words
}

function fakeRun(all: ReturnType<typeof fakeWords>, calls: WindowRun[]) {
  return async (w: WindowRun) => {
    calls.push(w)
    // Like the real engine: only words fully inside the window, plus a partial word at
    // the start that a fresh voice detector would mangle.
    const words = all.filter((x) => x.start >= w.startSec && x.end <= w.endSec)
    if (w.startSec > 0) words.unshift({ text: 'garbage', start: w.startSec, end: w.startSec + 0.2 })
    return {
      words,
      speech: words.length ? [[words[0]!.start, words.at(-1)!.end] as [number, number]] : [],
      duration: 9999,
      engine: { name: 'fake', model: 'fake' },
      stats: {
        loadSeconds: 1,
        transcribeSeconds: 1,
        audioSeconds: 1,
        speechSeconds: 1,
        chunks: 1,
        threads: 4,
      },
    }
  }
}

describe('windowed transcription', () => {
  it('cuts in the longest silence near the end', () => {
    const words = fakeWords(100)
    const cut = chooseCut(words, 50, 95)
    // The cut sits in one of the 1.5 s pauses, not between two close words.
    const before = words.filter((w) => w.end <= cut).at(-1)!
    const after = words.find((w) => w.start >= cut)!
    expect(after.start - before.end).toBeGreaterThan(1)
  })

  it('runs one window for short files', async () => {
    const calls: WindowRun[] = []
    const r = await transcribeWindowed(fakeRun(fakeWords(300), calls), { durationSec: 300 })
    expect(calls).toEqual([{ startSec: 0, endSec: 300 }])
    expect(r.words.length).toBeGreaterThan(0)
  })

  it('stitches long files with no lost or duplicated words', async () => {
    const all = fakeWords(2000)
    const calls: WindowRun[] = []
    const progress: number[] = []
    const r = await transcribeWindowed(fakeRun(all, calls), {
      durationSec: 2000,
      windowSec: 600,
      overlapSec: 30,
      onProgress: (f) => progress.push(f),
    })
    expect(calls.length).toBe(4)
    expect(r.words.map((w) => w.text)).toEqual(all.map((w) => w.text))
    // Windows overlap and only move forward.
    for (let i = 1; i < calls.length; i++) {
      expect(calls[i]!.startSec).toBeLessThan(calls[i - 1]!.endSec)
      expect(calls[i]!.startSec).toBeGreaterThan(calls[i - 1]!.startSec)
    }
    expect(Math.max(...progress)).toBeLessThanOrEqual(1)
    expect(r.stats.chunks).toBe(4)
  })
})
