/**
 * The preload exposes a minimal, generic bridge. Validation happens in the main
 * process (D-019); the renderer's typed wrapper lives in src/renderer/src/lib/api.ts.
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron'

const bridge = {
  invoke: (channel: string, input?: unknown): Promise<unknown> =>
    ipcRenderer.invoke(`veroclip:${channel}`, input),
  on: (event: string, listener: (payload: unknown) => void): (() => void) => {
    const wrapped = (_e: unknown, payload: unknown) => listener(payload)
    ipcRenderer.on(`veroclip:event:${event}`, wrapped)
    return () => {
      ipcRenderer.removeListener(`veroclip:event:${event}`, wrapped)
    }
  },
  /** The path of a dropped file (Electron removed File.path). */
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
}

contextBridge.exposeInMainWorld('veroclip', bridge)

export type VeroclipBridge = typeof bridge
