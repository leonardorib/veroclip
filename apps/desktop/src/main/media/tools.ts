/**
 * Locates the bundled tools. Packaged builds use only `resources/bin`. In development,
 * `apps/desktop/resources/bin/<platform>-<arch>` (filled by scripts/ffmpeg) comes first,
 * then `VEROCLIP_FFMPEG`/`VEROCLIP_FFPROBE`, then whatever is on PATH (which may be a GPL
 * build: our arguments never rely on GPL encoders, see encoders.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { exeName } from '../paths'

export interface ToolPaths {
  ffmpeg: string
  ffprobe: string
  source: 'bundled' | 'env' | 'path'
}

function onPath(name: string, env: NodeJS.ProcessEnv): string | null {
  const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean)
  for (const d of dirs) {
    const candidate = path.join(d, name)
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

export function locateFfmpeg(
  binDir: string,
  isPackaged: boolean,
  env: NodeJS.ProcessEnv = process.env,
): ToolPaths | null {
  const ff = exeName(process.platform, 'ffmpeg')
  const fp = exeName(process.platform, 'ffprobe')
  const bundled = { ffmpeg: path.join(binDir, ff), ffprobe: path.join(binDir, fp) }
  if (fs.existsSync(bundled.ffmpeg) && fs.existsSync(bundled.ffprobe))
    return { ...bundled, source: 'bundled' }
  if (isPackaged) return null
  if (env.VEROCLIP_FFMPEG && env.VEROCLIP_FFPROBE) {
    return { ffmpeg: env.VEROCLIP_FFMPEG, ffprobe: env.VEROCLIP_FFPROBE, source: 'env' }
  }
  const a = onPath(ff, env)
  const b = onPath(fp, env)
  return a && b ? { ffmpeg: a, ffprobe: b, source: 'path' } : null
}
