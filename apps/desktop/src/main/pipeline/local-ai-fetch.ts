/**
 * The fetch for slow AI servers: Ollama and other OpenAI-compatible servers, usually on
 * this computer (`hasLongCalls` in the clip finder).
 *
 * Node's built-in fetch gives up when an answer's headers take more than 300 s (undici's
 * `headersTimeout`), and a local model on a modest laptop can take longer than that to
 * answer one transcript window. This fetch has no such limit; the clip finder's own
 * per-call limit (10 minutes for these providers) is the only one.
 */
import type { FetchFunction } from '@veroclip/clip-finder'
import { Agent, fetch as undiciFetch } from 'undici'

export function createLongWaitFetch(options: { headersTimeoutMs?: number } = {}): FetchFunction {
  const dispatcher = new Agent({
    headersTimeout: options.headersTimeoutMs ?? 0,
    // Between two chunks of a streamed answer; the per-call limit covers the whole call.
    bodyTimeout: 0,
  })
  return ((input: Parameters<FetchFunction>[0], init?: Parameters<FetchFunction>[1]) =>
    undiciFetch(input as Parameters<typeof undiciFetch>[0], {
      ...(init as Parameters<typeof undiciFetch>[1]),
      dispatcher,
    })) as unknown as FetchFunction
}

let shared: FetchFunction | undefined

/** One long-wait fetch for the app, so connections to the local server are reused. */
export function longWaitFetch(): FetchFunction {
  shared ??= createLongWaitFetch()
  return shared
}
