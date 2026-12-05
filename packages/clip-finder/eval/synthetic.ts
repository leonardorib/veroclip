/**
 * Synthetic transcripts for dry runs when a test video's real transcript isn't cached
 * yet: deterministic words, sentences and pauses with the video's length and language.
 */
import type { Transcript, Word } from '@veroclip/core'
import { hash } from './mock-models'
import type { TestVideo } from './types'

const VOCAB: Record<string, string[]> = {
  en: 'the people money business story idea really never always because think know life work time first world problem best truth market brain learn change'.split(
    ' ',
  ),
  pt: 'a gente dinheiro empresa história ideia nunca sempre porque acho sabe vida trabalho tempo primeiro mundo problema melhor verdade mercado cérebro aprender mudar'.split(
    ' ',
  ),
}

/** A small seeded PRNG (mulberry32). */
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function syntheticTranscript(video: TestVideo): Transcript {
  const rand = prng(hash(video.id))
  const vocab = VOCAB[video.language] ?? VOCAB.en!
  const words: Word[] = []
  let t = 1 + rand() * 2
  while (t < video.durationSec - 5) {
    const length = 6 + Math.floor(rand() * 20)
    for (let i = 0; i < length && t < video.durationSec - 2; i++) {
      const duration = 0.2 + rand() * 0.25
      let text = vocab[Math.floor(rand() * vocab.length)]!
      if (i === length - 1) text += rand() < 0.15 ? '?' : '.'
      else if (rand() < 0.08) text += ','
      words.push({ text, start: t, end: t + duration })
      t += duration + 0.04 + rand() * 0.1
    }
    t += rand() < 0.2 ? 0.8 + rand() * 1.2 : 0.15 + rand() * 0.4
  }
  return {
    version: 1,
    language: video.language,
    engine: { name: 'synthetic', model: 'dry-run' },
    sourceHash: `synthetic-${hash(video.id).toString(16)}`,
    duration: video.durationSec,
    speech: [],
    words,
  }
}
