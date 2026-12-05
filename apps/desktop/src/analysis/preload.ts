/**
 * Preload of the hidden face-analysis page: a tiny bridge limited to the analysis
 * channels. Payloads are validated in the main process.
 */
import { contextBridge, ipcRenderer } from 'electron'

const SEND = new Set([
  'veroclip-analysis:ready',
  'veroclip-analysis:frames',
  'veroclip-analysis:done',
  'veroclip-analysis:error',
])
const RECEIVE = new Set(['veroclip-analysis:job', 'veroclip-analysis:cancel'])

const bridge = {
  send(channel: string, payload?: unknown): void {
    if (SEND.has(channel)) ipcRenderer.send(channel, payload)
  },
  on(channel: string, listener: (payload: unknown) => void): () => void {
    if (!RECEIVE.has(channel)) return () => {}
    const wrapped = (_e: unknown, payload: unknown) => listener(payload)
    ipcRenderer.on(channel, wrapped)
    return () => {
      ipcRenderer.removeListener(channel, wrapped)
    }
  },
}

contextBridge.exposeInMainWorld('veroclipAnalysis', bridge)

export type AnalysisBridge = typeof bridge
