/**
 * The renderer's typed view of the bridge (D-019). The preload exposes a generic
 * `invoke`; this wrapper adds the channel types from shared/ipc.ts and turns error
 * envelopes into `BridgeError`s carrying a translatable error code.
 */
import type { Envelope, ErrorCode } from '@shared/errors'
import type { Channel, ChannelInput, ChannelOutput, EventName, EventPayloads } from '@shared/ipc'

interface Bridge {
  invoke(channel: string, input?: unknown): Promise<unknown>
  on(event: string, listener: (payload: unknown) => void): () => void
  pathForFile(file: File): string
}

declare global {
  interface Window {
    veroclip: Bridge
  }
}

export class BridgeError extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode, detail?: string) {
    super(detail ?? code)
    this.name = 'BridgeError'
    this.code = code
  }
}

type Args<C extends Channel> =
  undefined extends ChannelInput<C> ? [input?: ChannelInput<C>] : [input: ChannelInput<C>]

export async function call<C extends Channel>(
  channel: C,
  ...args: Args<C>
): Promise<ChannelOutput<C>> {
  const envelope = (await window.veroclip.invoke(channel, args[0])) as Envelope<ChannelOutput<C>>
  if (envelope.ok) return envelope.value
  throw new BridgeError(envelope.error.code, envelope.error.detail)
}

export function subscribe<E extends EventName>(
  event: E,
  listener: (payload: EventPayloads[E]) => void,
): () => void {
  return window.veroclip.on(event, listener as (p: unknown) => void)
}

export function pathForFile(file: File): string {
  return window.veroclip.pathForFile(file)
}

/** The translation key for an error, for `t(errorKey(err))`. */
export function errorKey(err: unknown): `errors.${ErrorCode}` {
  return `errors.${err instanceof BridgeError ? err.code : 'generic'}`
}

/** Sends a renderer log line to the main process (scrubbed there). */
export function logToMain(level: 'debug' | 'info' | 'warn' | 'error', message: string): void {
  void call('log:renderer', { level, message }).catch(() => {})
}
