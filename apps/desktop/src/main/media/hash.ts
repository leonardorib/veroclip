/**
 * The source hash: the cache key for every pipeline stage. Hashing a whole multi-GB
 * file on a laptop disk or a network drive is slow, so `vch1` hashes the size plus
 * 1 MiB samples spread evenly through the file (the whole file when it's small).
 * Changing the scheme means a new prefix.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'

const SAMPLE = 1024 * 1024
const SAMPLES = 16

export async function sourceHash(file: string): Promise<{ hash: string; sizeBytes: number }> {
  const handle = await fs.promises.open(file, 'r')
  try {
    const { size } = await handle.stat()
    const h = createHash('sha256')
    h.update(`vch1:${size}:`)
    if (size <= SAMPLE * SAMPLES * 2) {
      for await (const chunk of handle.createReadStream({ start: 0, autoClose: false }))
        h.update(chunk as Buffer)
    } else {
      const buf = Buffer.alloc(SAMPLE)
      for (let i = 0; i < SAMPLES; i++) {
        const pos = Math.floor(((size - SAMPLE) * i) / (SAMPLES - 1))
        const { bytesRead } = await handle.read(buf, 0, SAMPLE, pos)
        h.update(buf.subarray(0, bytesRead))
      }
    }
    return { hash: `vch1-${h.digest('hex').slice(0, 32)}`, sizeBytes: size }
  } finally {
    await handle.close()
  }
}
