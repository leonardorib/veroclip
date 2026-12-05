/** Transcribes a WAV through the utility process, in windows for long files (windowed.ts). */
import type { z } from 'zod'
import type { Logger } from '../logging/logger'
import { startTranscription } from './client'
import type { EngineResultSchema } from './protocol'
import { readWavInfo } from './wav-reader'
import { transcribeWindowed } from './windowed'

export async function transcribeFile(
  req: {
    wavPath: string
    language: string
    modelsRoot: string
    threads?: number
    /** Only this part of the file (D-025). */
    startSec?: number
    endSec?: number
  },
  o: { signal?: AbortSignal; onProgress?(fraction: number): void; log?: Logger } = {},
): Promise<z.infer<typeof EngineResultSchema>> {
  const info = await readWavInfo(req.wavPath)
  const { startSec, endSec, ...base } = req
  return transcribeWindowed(
    async (w, onProgress) => {
      const job = startTranscription(
        { ...base, startSec: w.startSec, endSec: w.endSec },
        {
          ...(o.signal ? { signal: o.signal } : {}),
          ...(o.log ? { log: o.log } : {}),
          onProgress: (p) => onProgress(p.fraction),
        },
      )
      return (await job.result).result
    },
    {
      durationSec: info.duration,
      ...(startSec !== undefined ? { fromSec: startSec } : {}),
      ...(endSec !== undefined ? { toSec: endSec } : {}),
      ...(o.onProgress ? { onProgress: o.onProgress } : {}),
    },
  )
}
