import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseWavHeader, wavePeaks } from '../../src/main/media/waveform'

function wav(samples: Int16Array, rate = 16000): Buffer {
  const data = Buffer.from(samples.buffer)
  const h = Buffer.alloc(44)
  h.write('RIFF', 0)
  h.writeUInt32LE(36 + data.length, 4)
  h.write('WAVE', 8)
  h.write('fmt ', 12)
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36)
  h.writeUInt32LE(data.length, 40)
  return Buffer.concat([h, data])
}

describe('waveform', () => {
  it('parses the header and computes peaks per bucket for a time window', async () => {
    // 3 s: silence, a half-amplitude second, a full-amplitude second.
    const s = new Int16Array(48000)
    for (let i = 16000; i < 32000; i++) s[i] = i % 2 ? 16384 : -16384
    for (let i = 32000; i < 48000; i++) s[i] = i % 2 ? 32767 : -32768
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-wave ')), 'audio.wav')
    fs.writeFileSync(file, wav(s))
    expect(parseWavHeader(fs.readFileSync(file).subarray(0, 64))).toMatchObject({
      sampleRate: 16000,
      channels: 1,
      dataOffset: 44,
    })
    expect(await wavePeaks(file, 0, 3, 3)).toEqual([0, 0.5, 1])
    expect(await wavePeaks(file, 1, 2, 2)).toEqual([0.5, 0.5])
    expect(await wavePeaks(file, 10, 20, 4)).toEqual([0, 0, 0, 0])
  })
})
