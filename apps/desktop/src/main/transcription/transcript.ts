/**
 * Turns an engine result into the project's `transcript.json` (a core `Transcript`,
 * validated on write) and into readable text for checking accuracy by hand.
 */
import { SCHEMA_VERSION, type Transcript, TranscriptSchema, type Word } from '@veroclip/core'
import { writeJsonAtomic } from '../storage/atomic'
import type { EngineResult } from './engine'

export function buildTranscript(
  result: Pick<EngineResult, 'words' | 'speech' | 'duration' | 'engine'>,
  meta: { language: string; sourceHash: string },
): Transcript {
  return TranscriptSchema.parse({
    version: SCHEMA_VERSION,
    language: meta.language,
    engine: result.engine,
    sourceHash: meta.sourceHash,
    duration: result.duration,
    speech: result.speech,
    words: result.words,
  })
}

export async function writeTranscript(file: string, transcript: Transcript): Promise<void> {
  await writeJsonAtomic(file, TranscriptSchema.parse(transcript))
}

function clock(t: number): string {
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const s = t % 60
  const ss = s.toFixed(1).padStart(4, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${String(m).padStart(2, '0')}:${ss}`
}

/**
 * One line per sentence (or per long pause), prefixed with its start time:
 * `[12:31.4] sentence text`. Times are shifted by `offset` (for excerpts).
 */
export function transcriptToText(words: Word[], options: { offset?: number } = {}): string {
  const offset = options.offset ?? 0
  const lines: string[] = []
  let line: Word[] = []
  const flush = () => {
    if (!line.length) return
    lines.push(`[${clock(line[0]!.start + offset)}] ${line.map((w) => w.text).join(' ')}`)
    line = []
  }
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!
    const prev = words[i - 1]
    if (prev && w.start - prev.end > 1.5) flush()
    line.push(w)
    if (/[.!?…]["'”»)]*$/.test(w.text)) flush()
  }
  flush()
  return `${lines.join('\n')}\n`
}
