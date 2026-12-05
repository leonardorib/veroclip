/**
 * Retrying a render with another encoder (D-012). A hardware encoder can fail or hang
 * on a real clip although it passed the test encode at detection: a driver update, a GPU
 * busy with another app, a frame size it can't take. Windows has several candidates to
 * fall back on, down to Media Foundation's `h264_mf`.
 */
import type { VideoEncoder } from '../media/encoders'
import { RenderFailedError } from './run'

export interface FallbackOptions<R> {
  encoder: VideoEncoder
  render(encoder: VideoEncoder): Promise<R>
  /** The next encoder to try, given every one that failed for this clip so far, or null. */
  fallback(failed: readonly VideoEncoder[]): Promise<VideoEncoder | null>
  onRetry?(failed: VideoEncoder, next: VideoEncoder, err: RenderFailedError): void
  signal?: AbortSignal
}

/**
 * Renders with `encoder`. When ffmpeg fails or stalls (RenderFailedError), renders again
 * with the encoder `fallback` gives, until one works; then throws the last failure.
 * Cancellation and every other error pass through at once.
 */
export async function renderWithFallback<R>(
  o: FallbackOptions<R>,
): Promise<{ result: R; encoder: VideoEncoder }> {
  const failed: VideoEncoder[] = []
  let encoder = o.encoder
  for (;;) {
    try {
      return { result: await o.render(encoder), encoder }
    } catch (err) {
      if (!(err instanceof RenderFailedError) || o.signal?.aborted) throw err
      failed.push(encoder)
      const next = await o.fallback([...failed])
      if (!next || failed.includes(next)) throw err
      o.onRetry?.(encoder, next, err)
      encoder = next
    }
  }
}
