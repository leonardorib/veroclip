/**
 * Validates and runs one bridge call (D-019). Kept free of Electron imports so it can
 * be unit-tested; `register.ts` wires it to ipcMain.
 */
import { AppError, type Envelope, type SerializedError } from '@shared/errors'
import { type Channel, type ChannelOutput, channels } from '@shared/ipc'
import type { z } from 'zod'
import type { Logger } from '../logging/logger'
import { isDiskFullError } from '../storage/db'

export type Handler<C extends Channel> = (
  input: z.output<(typeof channels)[C]>,
) => Promise<ChannelOutput<C>> | ChannelOutput<C>

export type Handlers = { [C in Channel]: Handler<C> }

export function serializeError(err: unknown): SerializedError {
  if (err instanceof AppError) return { code: err.code, detail: err.message }
  const code = (err as NodeJS.ErrnoException | null)?.code
  if (code === 'ENOENT') return { code: 'fileNotFound' }
  // ENOSPC from the file system, or SQLITE_FULL from the index database.
  if (isDiskFullError(err)) return { code: 'diskFull' }
  return { code: 'generic' }
}

export async function dispatch<C extends Channel>(
  handlers: Handlers,
  channel: C,
  raw: unknown,
  log: Logger,
): Promise<Envelope<ChannelOutput<C>>> {
  const schema = channels[channel]
  if (!schema) return { ok: false, error: { code: 'notAllowed', detail: 'unknown channel' } }
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    log.warn('rejected invalid bridge input', { channel })
    return { ok: false, error: { code: 'generic', detail: 'invalid input' } }
  }
  try {
    const value = await (handlers[channel] as Handler<C>)(
      parsed.data as z.output<(typeof channels)[C]>,
    )
    return { ok: true, value }
  } catch (err) {
    const error = serializeError(err)
    log.error('bridge handler failed', err, { channel, code: error.code })
    return { ok: false, error }
  }
}
