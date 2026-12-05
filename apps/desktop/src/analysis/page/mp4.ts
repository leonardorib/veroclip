/**
 * Reads the preview copy's video track over HTTP Range requests (the `veroclip-media:`
 * protocol answers with 206): parse the `moov` with mp4box.js, then fetch only the
 * byte spans of the samples a job needs. The preview is written with `+faststart`, so
 * the `moov` is at the start of the file.
 */
import { createFile, DataStream, Endianness, MP4BoxBuffer } from 'mp4box'
import type { SampleInfo } from './sampling'

export interface VideoTrack {
  codec: string
  width: number
  height: number
  timescale: number
  /** Average frame duration in seconds. */
  frameDuration: number
  /** avcC (or similar) without its box header: the decoder description. */
  description: Uint8Array | undefined
  samples: SampleInfo[]
}

const HEAD_CHUNK = 2 * 1024 * 1024
const MAX_HEAD = 64 * 1024 * 1024

export async function fetchRange(url: string, start: number, end: number): Promise<ArrayBuffer> {
  const res = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` } })
  if (res.status !== 206 && res.status !== 200)
    throw new Error(`media request failed (${res.status})`)
  const buf = await res.arrayBuffer()
  if (res.status === 200) return buf.slice(start, end)
  return buf
}

export async function openVideoTrack(url: string): Promise<VideoTrack> {
  const file = createFile()
  let ready = false
  let error: string | null = null
  file.onReady = () => {
    ready = true
  }
  file.onError = (_module: string, message: string) => {
    error = message
  }
  let pos = 0
  while (!ready && !error && pos < MAX_HEAD) {
    const chunk = await fetchRange(url, pos, pos + HEAD_CHUNK)
    if (chunk.byteLength === 0) break
    const next = file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(chunk, pos))
    pos = next > pos ? next : pos + chunk.byteLength
    if (chunk.byteLength < HEAD_CHUNK && !ready) {
      file.flush()
      break
    }
  }
  if (error) throw new Error(`could not read the preview copy: ${error}`)
  if (!ready) throw new Error('could not read the preview copy: no moov box found')

  const info = file.getInfo()
  const track = info.videoTracks[0]
  if (!track) throw new Error('the preview copy has no video track')
  const samples = file.getTrackSamplesInfo(track.id).map((s) => ({
    cts: s.cts,
    dts: s.dts,
    timescale: s.timescale,
    is_sync: s.is_sync,
    offset: s.offset,
    size: s.size,
  }))
  const durationSec = track.duration / track.timescale
  return {
    codec: track.codec,
    width: track.video?.width ?? track.track_width,
    height: track.video?.height ?? track.track_height,
    timescale: track.timescale,
    frameDuration: samples.length > 0 ? durationSec / samples.length : 1 / 30,
    description: decoderDescription(file, track.id),
    samples,
  }
}

function decoderDescription(file: ReturnType<typeof createFile>, trackId: number) {
  const trak = file.getTrackById(trackId)
  for (const entry of trak.mdia.minf.stbl.stsd.entries) {
    const e = entry as unknown as Record<string, { write(stream: DataStream): void } | undefined>
    const box = e.avcC ?? e.hvcC ?? e.vpcC ?? e.av1C
    if (box) {
      const stream = new DataStream(undefined, 0, Endianness.BIG_ENDIAN)
      box.write(stream)
      // Drop the 8-byte box header.
      return new Uint8Array(stream.buffer as ArrayBuffer, 8)
    }
  }
  return undefined
}
