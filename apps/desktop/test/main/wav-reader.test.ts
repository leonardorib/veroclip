import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assertMono16k,
  readWavChunks,
  readWavInfo,
  WavFormatError,
} from '../../src/main/transcription/wav-reader'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-wav Área '))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function wav(
  samples: number[],
  o: { rate?: number; channels?: number; extraChunk?: boolean; dataSize?: number } = {},
) {
  const rate = o.rate ?? 16000
  const channels = o.channels ?? 1
  const data = Buffer.alloc(samples.length * 2)
  samples.forEach((s, i) => {
    data.writeInt16LE(s, i * 2)
  })
  const fmt = Buffer.alloc(24)
  fmt.write('fmt ', 0, 'ascii')
  fmt.writeUInt32LE(16, 4)
  fmt.writeUInt16LE(1, 8)
  fmt.writeUInt16LE(channels, 10)
  fmt.writeUInt32LE(rate, 12)
  fmt.writeUInt32LE(rate * channels * 2, 16)
  fmt.writeUInt16LE(channels * 2, 20)
  fmt.writeUInt16LE(16, 22)
  const list = Buffer.from('LIST\x05\x00\x00\x00abcde\x00', 'binary') // odd size + pad byte
  const dataHeader = Buffer.alloc(8)
  dataHeader.write('data', 0, 'ascii')
  dataHeader.writeUInt32LE(o.dataSize ?? data.length, 4)
  const body = Buffer.concat([
    Buffer.from('WAVE', 'ascii'),
    fmt,
    ...(o.extraChunk ? [list] : []),
    dataHeader,
    data,
  ])
  const riff = Buffer.alloc(8)
  riff.write('RIFF', 0, 'ascii')
  riff.writeUInt32LE(body.length, 4)
  return Buffer.concat([riff, body])
}

describe('readWavInfo', () => {
  it('parses a mono 16 kHz file with an extra chunk before the data', async () => {
    const f = path.join(dir, 'áudio.wav')
    fs.writeFileSync(f, wav(new Array(32000).fill(0), { extraChunk: true }))
    const info = await readWavInfo(f)
    expect(info).toMatchObject({ sampleRate: 16000, channels: 1, frames: 32000, duration: 2 })
    expect(() => assertMono16k(info)).not.toThrow()
  })

  it('trusts the file size when the data size is a placeholder', async () => {
    const f = path.join(dir, 'stream.wav')
    fs.writeFileSync(f, wav(new Array(1600).fill(0), { dataSize: 0xffffffff }))
    expect((await readWavInfo(f)).frames).toBe(1600)
  })

  it('rejects stereo or other sample rates', async () => {
    const f = path.join(dir, 's.wav')
    fs.writeFileSync(f, wav(new Array(400).fill(0), { channels: 2, rate: 44100 }))
    await expect(readWavInfo(f).then(assertMono16k)).rejects.toBeInstanceOf(WavFormatError)
  })

  it('rejects files that are not WAV', async () => {
    const f = path.join(dir, 'x.wav')
    fs.writeFileSync(f, Buffer.from('not a wav file at all'))
    await expect(readWavInfo(f)).rejects.toBeInstanceOf(WavFormatError)
  })
})

describe('readWavChunks', () => {
  it('streams every sample as floats, in chunks', async () => {
    const f = path.join(dir, 'c.wav')
    const samples = Array.from({ length: 2500 }, (_, i) => ((i % 200) - 100) * 300)
    fs.writeFileSync(f, wav(samples))
    const info = await readWavInfo(f)
    const chunks: Float32Array[] = []
    for await (const c of readWavChunks(f, info, 1000)) chunks.push(c)
    expect(chunks.map((c) => c.length)).toEqual([1000, 1000, 500])
    const all = chunks.flatMap((c) => Array.from(c))
    expect(all).toHaveLength(2500)
    expect(all[0]).toBeCloseTo((-100 * 300) / 32768, 6)
    expect(all[2499]).toBeCloseTo((((2499 % 200) - 100) * 300) / 32768, 6)
  })
})
