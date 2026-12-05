import { CHANNEL_NAMES, type EventName, type EventPayloads } from '@shared/ipc'
import { BrowserWindow, ipcMain } from 'electron'
import type { Logger } from '../logging/logger'
import { dispatch, type Handlers } from './dispatch'

/** Registers every channel. Calls from frames that aren't our renderer are refused. */
export function registerIpc(
  handlers: Handlers,
  log: Logger,
  isTrustedUrl: (url: string) => boolean,
): void {
  for (const channel of CHANNEL_NAMES) {
    ipcMain.handle(`veroclip:${channel}`, (event, raw) => {
      const url = event.senderFrame?.url ?? ''
      if (!isTrustedUrl(url)) {
        log.warn('refused bridge call from an untrusted frame', { channel })
        return { ok: false, error: { code: 'notAllowed' } }
      }
      return dispatch(handlers, channel, raw, log)
    })
  }
}

export function broadcast<E extends EventName>(event: E, payload: EventPayloads[E]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(`veroclip:event:${event}`, payload)
  }
}
