/**
 * "Export diagnostics" (D-017): one zip with the logs, system information and the
 * install ID, for support emails. Logs are already scrubbed when written.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'

export interface DiagnosticsInfo {
  app: { version: string; buildDate: string; electron: string; chrome: string; node: string }
  installId: string
  os: { platform: string; release: string; arch: string; version: string }
  cpu: { model: string; cores: number }
  memory: { totalBytes: number; freeBytes: number }
  disk?: { dataRootFreeBytes: number | null }
  gpu?: unknown
  encoders?: unknown
  locale: string
}

export function collectSystemInfo(
  base: Pick<DiagnosticsInfo, 'app' | 'installId' | 'locale'>,
): DiagnosticsInfo {
  const cpus = os.cpus()
  return {
    ...base,
    os: {
      platform: process.platform,
      release: os.release(),
      arch: process.arch,
      version: os.version(),
    },
    cpu: { model: cpus[0]?.model ?? 'unknown', cores: cpus.length },
    memory: { totalBytes: os.totalmem(), freeBytes: os.freemem() },
  }
}

export async function freeDiskBytes(dir: string): Promise<number | null> {
  try {
    const s = await fs.promises.statfs(dir)
    return Number(s.bavail) * Number(s.bsize)
  } catch {
    return null
  }
}

/** Builds the zip in memory: system.json plus every *.log file in the logs folder. */
export async function buildDiagnosticsZip(
  logsDir: string,
  info: DiagnosticsInfo,
): Promise<Uint8Array> {
  const files: Record<string, Uint8Array> = {
    'system.json': strToU8(JSON.stringify(info, null, 2)),
  }
  try {
    for (const name of await fs.promises.readdir(logsDir)) {
      if (!name.endsWith('.log')) continue
      files[`logs/${name}`] = new Uint8Array(await fs.promises.readFile(path.join(logsDir, name)))
    }
  } catch {
    // No logs yet.
  }
  return zipSync(files, { level: 6 })
}

export function diagnosticsFileName(now = new Date()): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
  return `veroclip-diagnostics-${stamp}.zip`
}
