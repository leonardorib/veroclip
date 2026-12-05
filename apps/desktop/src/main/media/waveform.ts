/**
 * Waveform peaks for the editor timeline (design.md): read straight from the project's
 * 16 kHz mono 16-bit WAV at byte offsets, so a 3-hour file is never loaded whole.
 */
import fs from 'node:fs'

export interface WavInfo {
  sampleRate: number
  channels: number
  bitsPerSample: number
  dataOffset: number
  dataBytes: number
}

/** Parses a RIFF/WAVE header (PCM), walking chunks to find `fmt ` and `data`. */
export function parseWavHeader(buf: Buffer): WavInfo {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a WAV file')
  }
  let pos = 12
  let fmt: Omit<WavInfo, 'dataOffset' | 'dataBytes'> | null = null
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4)
    const size = buf.readUInt32LE(pos + 4)
    if (id === 'fmt ') {
      fmt = {
        channels: buf.readUInt16LE(pos + 10),
        sampleRate: buf.readUInt32LE(pos + 12),
        bitsPerSample: buf.readUInt16LE(pos + 22),
      }
    } else if (id === 'data') {
      if (!fmt) throw new Error('WAV data before fmt')
      // ffmpeg may write 0xFFFFFFFF sizes when streaming; the caller clamps to the file size.
      return { ...fmt, dataOffset: pos + 8, dataBytes: size }
    }
    pos += 8 + size + (size % 2)
  }
  throw new Error('WAV without a data chunk')
}

/** Peak absolute amplitude (0–1) per bucket for [start, end) seconds. */
export async function wavePeaks(
  file: string,
  start: number,
  end: number,
  buckets: number,
): Promise<number[]> {
  const handle = await fs.promises.open(file, 'r')
  try {
    const head = Buffer.alloc(4096)
    await handle.read(head, 0, head.length, 0)
    const info = parseWavHeader(head)
    if (info.bitsPerSample !== 16) throw new Error('only 16-bit WAV is supported')
    const frameBytes = 2 * info.channels
    const { size } = await handle.stat()
    const totalFrames = Math.floor(Math.min(info.dataBytes, size - info.dataOffset) / frameBytes)
    const first = Math.max(0, Math.floor(start * info.sampleRate))
    const last = Math.min(totalFrames, Math.ceil(end * info.sampleRate))
    const peaks = new Array<number>(buckets).fill(0)
    if (last <= first || buckets <= 0) return peaks
    const perBucket = (last - first) / buckets
    const chunkFrames = 1 << 16
    const buf = Buffer.alloc(chunkFrames * frameBytes)
    for (let f = first; f < last; f += chunkFrames) {
      const n = Math.min(chunkFrames, last - f)
      const { bytesRead } = await handle.read(
        buf,
        0,
        n * frameBytes,
        info.dataOffset + f * frameBytes,
      )
      const frames = Math.floor(bytesRead / frameBytes)
      for (let i = 0; i < frames; i++) {
        const v = Math.abs(buf.readInt16LE(i * frameBytes)) / 32768
        const b = Math.min(buckets - 1, Math.floor((f + i - first) / perBucket))
        if (v > peaks[b]!) peaks[b] = v
      }
    }
    return peaks.map((p) => Math.round(p * 1000) / 1000)
  } finally {
    await handle.close()
  }
}
