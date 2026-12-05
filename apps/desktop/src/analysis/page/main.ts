/**
 * The hidden face-analysis page (M3, D-026). It decodes the preview copy with WebCodecs
 * on the analyzed ranges only, samples frames at the job's rate, finds the faces with the
 * job's detector (YuNet for Everyone, MediaPipe Face Landmarker for Speaker clips) and
 * streams them back to the main process. Runtimes and models are bundled next to this
 * page, so it works offline.
 */
import type { FaceFrame } from '@veroclip/core'
import { type FaceJobSpec, type FaceJobStats, NO_WEBGL_MESSAGE } from '../messages'
import type { FrameAnalyzer } from './frame-analyzer'
import { closeLandmarkers, mediaPipeAnalyzer } from './mediapipe'
import { fetchRange, openVideoTrack, type VideoTrack } from './mp4'
import { byteSpan, decodeSpan, FrameSampler, gopChunks, sortedRanges } from './sampling'
import { yunetAnalyzer } from './yunet'

interface AnalysisBridge {
  send(channel: string, payload?: unknown): void
  on(channel: string, listener: (payload: unknown) => void): () => void
}

const bridge = (window as unknown as { veroclipAnalysis: AnalysisBridge }).veroclipAnalysis

const BATCH = 40
const CHUNK_BYTES = 4 * 1024 * 1024
const MAX_DECODE_QUEUE = 12
/** Sampled frames waiting for the detector, at most (each holds a decoded frame). */
const MAX_WAITING = 3

let cancelled: string | null = null

let gpuName: string | null | undefined
/**
 * The GPU WebGL (and so MediaPipe's GPU delegate) runs on, for the log: on Windows it
 * tells an integrated GPU from a discrete one, or a software fallback. Read once.
 */
function gpuRenderer(): string | undefined {
  if (gpuName === undefined) {
    gpuName = null
    try {
      const gl = new OffscreenCanvas(1, 1).getContext('webgl2')
      if (gl) {
        const info = gl.getExtension('WEBGL_debug_renderer_info')
        const name: unknown = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)
        if (typeof name === 'string') gpuName = name.slice(0, 200)
        gl.getExtension('WEBGL_lose_context')?.loseContext()
      }
    } catch {
      // No WebGL: the log just won't name a GPU.
    }
  }
  return gpuName ?? undefined
}

let webgl: boolean | undefined
/** Whether this page can get a WebGL context at all (MediaPipe needs one). Read once. */
function hasWebGL(): boolean {
  if (webgl === undefined) {
    webgl = false
    try {
      const canvas = new OffscreenCanvas(1, 1)
      const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
      if (gl) {
        webgl = true
        gl.getExtension('WEBGL_lose_context')?.loseContext()
      }
    } catch {
      // No WebGL.
    }
  }
  return webgl
}

async function runJob(job: FaceJobSpec): Promise<void> {
  const t0 = performance.now()
  const ranges = sortedRanges(job.ranges)
  if (job.detector === 'mediapipe' && !hasWebGL()) throw new Error(NO_WEBGL_MESSAGE)
  const detector: FrameAnalyzer =
    job.detector === 'yunet'
      ? await yunetAnalyzer()
      : await mediaPipeAnalyzer(job, ranges[0]?.[0] ?? 0)
  const track = await openVideoTrack(job.url)
  const decoderSetup = await decoderConfig(track)
  const setupMs = performance.now() - t0
  const total = ranges.reduce((a, [s, e]) => a + (e - s), 0) || 1

  let pending: FaceFrame[] = []
  let done = 0
  let analyzed = 0
  let decoded = 0
  // Sampled frames go through the detector in order, one at a time, while decoding goes
  // on (YuNet's runtime is async). `stop` lets queued frames skip the work after a failure.
  let queue: Promise<void> = Promise.resolve()
  let waiting = 0
  let failure: unknown = null
  let stop = false
  const flush = (progress: number) => {
    if (pending.length === 0) return
    bridge.send('veroclip-analysis:frames', { jobId: job.jobId, frames: pending, progress })
    pending = []
  }
  const backpressure = async () => {
    while (waiting >= MAX_WAITING) await queue
    if (failure) throw failure
  }

  try {
    for (const [start, end] of ranges) {
      if (cancelled === job.jobId) throw new Error('cancelled')
      const sampler = new FrameSampler(start, end, job.fps, track.frameDuration)
      const onFrame = (frame: VideoFrame) => {
        decoded++
        const t = frame.timestamp / 1e6
        if (!sampler.take(t)) {
          frame.close()
          return
        }
        waiting++
        queue = queue.then(async () => {
          try {
            if (stop || failure) return
            const faces = await detector.analyze(frame, t)
            analyzed++
            pending.push({ t: Math.round(t * 1000) / 1000, faces })
            if (pending.length >= BATCH) flush(Math.min(1, (done + (t - start)) / total))
          } catch (err) {
            failure ??= err
          } finally {
            frame.close()
            waiting--
          }
        })
      }
      await decodeRange(
        track,
        decoderSetup,
        job.url,
        start,
        end,
        onFrame,
        () => cancelled === job.jobId,
        backpressure,
      )
      await queue
      if (failure) throw failure
      done += end - start
      flush(Math.min(1, done / total))
    }
  } finally {
    stop = true
  }
  flush(1)
  const stats: FaceJobStats = {
    frameSize: { width: track.width, height: track.height },
    ...detector.stats(),
    analyzedFrames: analyzed,
    decodedFrames: decoded,
    wallMs: Math.round(performance.now() - t0),
    setupMs: Math.round(setupMs),
    videoDecode: decoderSetup.hardwareAcceleration === 'prefer-hardware' ? 'hardware' : 'any',
  }
  const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
  if (mem) stats.heapMB = Math.round(mem.usedJSHeapSize / 1e5) / 10
  const gpu = gpuRenderer()
  if (gpu) stats.gpu = gpu
  bridge.send('veroclip-analysis:done', { jobId: job.jobId, stats })
}

/**
 * The decoder setup for a track. Chromium reads 'prefer-hardware' as hardware only, so on
 * a machine that can't decode this codec on its GPU (a virtual machine, a remote desktop
 * session, a broken driver) every job would fail with "Unsupported configuration", and
 * clips would silently keep the default framing. Ask first; otherwise let the browser
 * pick, which means a software decoder there.
 */
async function decoderConfig(track: VideoTrack): Promise<VideoDecoderConfig> {
  const base: VideoDecoderConfig = {
    codec: track.codec,
    codedWidth: track.width,
    codedHeight: track.height,
    description: track.description,
    optimizeForLatency: true,
  }
  const hardware: VideoDecoderConfig = { ...base, hardwareAcceleration: 'prefer-hardware' }
  const support = await VideoDecoder.isConfigSupported(hardware).catch(() => null)
  return support?.supported ? hardware : { ...base, hardwareAcceleration: 'no-preference' }
}

async function decodeRange(
  track: VideoTrack,
  config: VideoDecoderConfig,
  url: string,
  start: number,
  end: number,
  onFrame: (frame: VideoFrame) => void,
  isCancelled: () => boolean,
  /** Awaited before each sample is decoded: waits while the detector is behind. */
  backpressure: () => Promise<void>,
): Promise<void> {
  const span = decodeSpan(track.samples, start, end)
  if (!span) return
  let failure: unknown = null
  const decoder = new VideoDecoder({
    // An error thrown here would otherwise be uncaught and the job would "succeed" empty.
    output: (frame) => {
      try {
        onFrame(frame)
      } catch (err) {
        failure ??= err
      }
    },
    error: (e) => {
      failure = e
    },
  })
  decoder.configure(config)
  try {
    for (const chunk of gopChunks(track.samples, span, CHUNK_BYTES)) {
      if (isCancelled()) throw new Error('cancelled')
      const bytes = byteSpan(track.samples, chunk)
      const data = new Uint8Array(await fetchRange(url, bytes.start, bytes.end))
      for (let i = chunk.first; i < chunk.end; i++) {
        if (failure) throw failure
        await backpressure()
        const s = track.samples[i]!
        const rel = s.offset - bytes.start
        decoder.decode(
          new EncodedVideoChunk({
            type: s.is_sync ? 'key' : 'delta',
            timestamp: Math.round((s.cts / s.timescale) * 1e6),
            duration: Math.round(track.frameDuration * 1e6),
            data: data.subarray(rel, rel + s.size),
          }),
        )
        while (decoder.decodeQueueSize > MAX_DECODE_QUEUE) {
          await new Promise<void>((r) =>
            decoder.addEventListener('dequeue', () => r(), { once: true }),
          )
        }
      }
    }
    await decoder.flush()
    if (failure) throw failure
  } finally {
    if (decoder.state !== 'closed') decoder.close()
  }
}

bridge.on('veroclip-analysis:job', (payload) => {
  // The main process validated it with FaceJobSchema (defaults filled in).
  const job = payload as FaceJobSpec
  cancelled = null
  runJob(job).catch((err: unknown) => {
    // A landmarker that threw may be broken (MediaPipe's graph errors stick): start fresh.
    if (cancelled !== job.jobId && job.detector === 'mediapipe') closeLandmarkers()
    bridge.send('veroclip-analysis:error', {
      jobId: job.jobId,
      message: err instanceof Error ? err.message : String(err),
    })
  })
})
bridge.on('veroclip-analysis:cancel', (payload) => {
  cancelled = (payload as { jobId: string }).jobId
})
bridge.send('veroclip-analysis:ready')
