/**
 * Streams a 16-bit PCM WAV file as Float32 chunks, so a 3-hour file never sits in
 * memory (a 3-hour 16 kHz mono file is 345 MB as int16, 690 MB as float). Ingest
 * produces 16 kHz mono 16-bit WAV (PLAN.md §4); anything else is rejected.
 */
import fs from 'node:fs'

export interface WavInfo {
  sampleRate: number
  channels: number
  bitsPerSample: number
  /** Byte offset of the sample data. */
  dataOffset: number
  /** Bytes of sample data actually present in the file. */
  dataBytes: number
  /** Total samples per channel. */
  frames: number
  /** Seconds. */
  duration: number
}

export class WavFormatError extends Error {
  override name = 'WavFormatError'
}

const PCM = 1
const EXTENSIBLE = 0xfffe

/** Parses the RIFF header. Tolerates extra chunks (LIST…) and a wrong data size. */
export async function readWavInfo(file: string): Promise<WavInfo> {
  const handle = await fs.promises.open(file, 'r')
  try {
    const { size } = await handle.stat()
    const header = Buffer.alloc(Math.min(size, 64 * 1024))
    await handle.read(header, 0, header.length, 0)
    if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE')
      throw new WavFormatError('not a RIFF/WAVE file')
    let pos = 12
    let fmt: { format: number; channels: number; sampleRate: number; bits: number } | null = null
    while (pos + 8 <= header.length) {
      const id = header.toString('ascii', pos, pos + 4)
      const len = header.readUInt32LE(pos + 4)
      const body = pos + 8
      if (id === 'fmt ') {
        let format = header.readUInt16LE(body)
        if (format === EXTENSIBLE && len >= 26) format = header.readUInt16LE(body + 24)
        fmt = {
          format,
          channels: header.readUInt16LE(body + 2),
          sampleRate: header.readUInt32LE(body + 4),
          bits: header.readUInt16LE(body + 14),
        }
      } else if (id === 'data') {
        if (!fmt) throw new WavFormatError('data chunk before fmt chunk')
        if (fmt.format !== PCM || fmt.bits !== 16)
          throw new WavFormatError(
            `unsupported WAV encoding (format ${fmt.format}, ${fmt.bits} bit)`,
          )
        // Streamed writers leave 0 or 0xFFFFFFFF here; trust the file size instead.
        const available = size - body
        const declared = len === 0 || len === 0xffffffff ? available : len
        const blockAlign = fmt.channels * 2
        const dataBytes = Math.floor(Math.min(declared, available) / blockAlign) * blockAlign
        const frames = dataBytes / blockAlign
        return {
          sampleRate: fmt.sampleRate,
          channels: fmt.channels,
          bitsPerSample: fmt.bits,
          dataOffset: body,
          dataBytes,
          frames,
          duration: frames / fmt.sampleRate,
        }
      }
      pos = body + len + (len % 2)
    }
    throw new WavFormatError('no data chunk found')
  } finally {
    await handle.close()
  }
}

/** Throws unless the file is what the engine expects. */
export function assertMono16k(info: WavInfo, sampleRate = 16000): void {
  if (info.channels !== 1 || info.sampleRate !== sampleRate)
    throw new WavFormatError(
      `expected ${sampleRate} Hz mono, got ${info.sampleRate} Hz with ${info.channels} channels`,
    )
}

/**
 * Yields mono Float32 samples in [-1, 1), `chunkFrames` at a time (the last chunk may
 * be shorter). Each yielded array is a fresh copy the caller may keep.
 */
export async function* readWavChunks(
  file: string,
  info: WavInfo,
  chunkFrames = 16000 * 10,
  /** Optional frame range [startFrame, endFrame) to read (windowed transcription). */
  startFrame = 0,
  endFrame = Number.POSITIVE_INFINITY,
): AsyncGenerator<Float32Array> {
  if (info.channels !== 1) throw new WavFormatError('only mono WAV can be streamed')
  const handle = await fs.promises.open(file, 'r')
  try {
    const buf = Buffer.alloc(chunkFrames * 2)
    let offset = Math.max(0, Math.floor(startFrame)) * 2
    const stop = Math.min(
      info.dataBytes,
      Number.isFinite(endFrame) ? Math.floor(endFrame) * 2 : info.dataBytes,
    )
    while (offset < stop) {
      const want = Math.min(buf.length, stop - offset)
      const { bytesRead } = await handle.read(buf, 0, want, info.dataOffset + offset)
      if (bytesRead <= 0) break
      const usable = bytesRead - (bytesRead % 2)
      const out = new Float32Array(usable / 2)
      for (let i = 0; i < out.length; i++) out[i] = buf.readInt16LE(i * 2) / 32768
      offset += usable
      yield out
      if (usable === 0) break
    }
  } finally {
    await handle.close()
  }
}
