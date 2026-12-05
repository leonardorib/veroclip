/**
 * Installing, checking and removing the link-import add-on on disk (D-028).
 *
 * Layout under the tools folder (`AppPaths.toolsRoot`):
 *
 *   link-import/              the installed add-on: yt-dlp/ (onedir), deno[.exe], installed.json
 *   link-import.staging/      a new install being assembled (never used by anything else)
 *   link-import.old/          the previous install, during the swap
 *   link-import.lock          one install, update or removal at a time, across processes
 *   downloads/                the release zips and their `.part` files (resumable)
 *
 * A new copy is downloaded (checksums), extracted, then **run** (`--version`) before it
 * replaces the current one with two renames. Any failure leaves the current install as it
 * was; leftovers are cleaned up by `recoverLinkTools` at the next start.
 */
import fs from 'node:fs'
import { AppError } from '@shared/errors'
import { unzipSync } from 'fflate'
import { z } from 'zod'
import { DownloadError, downloadFile } from '../downloads/downloader'
import { sha256File } from '../downloads/manifest'
import { CancelledError, runProcess } from '../media/process'
import { ensureFreeSpace } from '../media/ytdlp'
import { exeName, pathApi } from '../paths'
import { readJson, removeDir, withFsRetry, writeJsonAtomic } from '../storage/atomic'
import type { LinkToolsPlatform, PlatformPins, ToolAsset } from './pins'

export const ADDON_DIR = 'link-import'

export function addonPaths(root: string, platform: NodeJS.Platform = process.platform) {
  const p = pathApi(platform)
  const dir = p.join(root, ADDON_DIR)
  return {
    dir,
    ytdlpDir: p.join(dir, 'yt-dlp'),
    ytdlp: p.join(dir, 'yt-dlp', exeName(platform, 'yt-dlp')),
    internal: p.join(dir, 'yt-dlp', '_internal'),
    deno: p.join(dir, exeName(platform, 'deno')),
    marker: p.join(dir, 'installed.json'),
    staging: p.join(root, `${ADDON_DIR}.staging`),
    old: p.join(root, `${ADDON_DIR}.old`),
    lock: p.join(root, `${ADDON_DIR}.lock`),
    downloads: p.join(root, 'downloads'),
  }
}
export type AddonPaths = ReturnType<typeof addonPaths>

const ToolInfoSchema = z.object({ version: z.string(), asset: z.string(), sha256: z.string() })
export const InstalledInfoSchema = z.object({
  schemaVersion: z.literal(1),
  platform: z.string(),
  ytdlp: ToolInfoSchema,
  deno: ToolInfoSchema,
  installedAt: z.string(),
})
export type InstalledInfo = z.infer<typeof InstalledInfoSchema>

export type AddonState = 'missing' | 'installed' | 'damaged'

/** What's on disk: an intact install, nothing, or something an antivirus or a crash broke. */
export async function inspectAddon(
  root: string,
  platform: NodeJS.Platform = process.platform,
): Promise<{ state: AddonState; info: InstalledInfo | null }> {
  const p = addonPaths(root, platform)
  let info: InstalledInfo | null = null
  try {
    info = await readJson(p.marker, InstalledInfoSchema)
  } catch {
    return { state: 'damaged', info: null }
  }
  const exists = (f: string) => fs.existsSync(f)
  if (!info) return { state: exists(p.dir) ? 'damaged' : 'missing', info: null }
  const ok = exists(p.ytdlp) && exists(p.internal) && exists(p.deno)
  return { state: ok ? 'installed' : 'damaged', info }
}

// ─── Lock ───────────────────────────────────────────────────────────────────────────

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Takes the add-on lock, or returns null when another live process holds it. A lock left by a
 * process that died is taken over.
 */
export async function tryLockAddon(root: string): Promise<(() => Promise<void>) | null> {
  const file = addonPaths(root).lock
  await fs.promises.mkdir(root, { recursive: true })
  for (let i = 0; i < 2; i++) {
    try {
      await fs.promises.writeFile(file, String(process.pid), { flag: 'wx' })
      return async () => {
        await fs.promises.rm(file, { force: true }).catch(() => {})
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      const owner = Number((await fs.promises.readFile(file, 'utf8').catch(() => '')).trim())
      if (owner && owner !== process.pid && pidAlive(owner)) return null
      await fs.promises.rm(file, { force: true }).catch(() => {})
    }
  }
  return null
}

/**
 * Cleans up after a crash or a kill: puts back a previous install a swap had moved aside,
 * and removes half-built copies. Never throws.
 */
export async function recoverLinkTools(root: string): Promise<void> {
  const release = await tryLockAddon(root).catch(() => null)
  if (!release) return
  const p = addonPaths(root)
  try {
    if (!fs.existsSync(p.dir) && fs.existsSync(p.old))
      await withFsRetry(() => fs.promises.rename(p.old, p.dir)).catch(() => {})
    await removeDir(p.old).catch(() => {})
    await removeDir(p.staging).catch(() => {})
  } finally {
    await release()
  }
}

// ─── Extraction ─────────────────────────────────────────────────────────────────────

/** The system's bsdtar: on macOS always, on Windows 10 (1803) and later. */
export function systemTar(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (platform === 'darwin') return '/usr/bin/tar'
  if (platform === 'win32')
    return pathApi('win32').join(
      env.SystemRoot ?? env.windir ?? 'C:\\Windows',
      'System32',
      'tar.exe',
    )
  return null
}

/** A zip entry's target inside `dest`, or null for names that would escape it. */
export function safeEntryPath(
  dest: string,
  name: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const clean = name.replace(/\\/g, '/')
  if (clean.startsWith('/') || /^[a-zA-Z]:/.test(clean)) return null
  const parts = clean.split('/').filter((s) => s && s !== '.')
  if (!parts.length || parts.some((s) => s === '..')) return null
  return pathApi(platform).join(dest, ...parts)
}

/**
 * Extracts a zip with fflate, one entry at a time (the zip is in memory, plus one file).
 * Used on Windows when tar.exe is missing or fails; Windows' zips carry no symlinks or
 * permissions that this would lose.
 */
export async function extractZipInProcess(
  zipFile: string,
  dest: string,
  signal?: AbortSignal,
): Promise<void> {
  const data = new Uint8Array(await fs.promises.readFile(zipFile))
  const names: string[] = []
  unzipSync(data, {
    filter: (f) => {
      names.push(f.name)
      return false
    },
  })
  for (const name of names) {
    if (signal?.aborted) throw new CancelledError()
    const target = safeEntryPath(dest, name)
    if (!target) throw new Error(`unsafe path in archive: ${name}`)
    if (name.endsWith('/') || name.endsWith('\\')) {
      await fs.promises.mkdir(target, { recursive: true })
      continue
    }
    const out = unzipSync(data, { filter: (f) => f.name === name })[name]
    if (!out) throw new Error(`could not read ${name} from the archive`)
    await fs.promises.mkdir(pathApi(process.platform).dirname(target), { recursive: true })
    await fs.promises.writeFile(target, out)
  }
}

export async function extractZip(
  zipFile: string,
  dest: string,
  signal?: AbortSignal,
): Promise<void> {
  await fs.promises.mkdir(dest, { recursive: true })
  const tar = systemTar()
  if (tar && fs.existsSync(tar)) {
    try {
      const r = await runProcess(tar, ['-xf', zipFile, '-C', dest], { signal })
      if (r.code === 0) return
      if (process.platform !== 'win32')
        throw new Error(`tar exited with ${r.code}: ${r.stderrTail.slice(-300)}`)
    } catch (err) {
      if (err instanceof CancelledError || process.platform !== 'win32') throw err
    }
    // Windows: fall through to the in-process extractor, from a clean folder.
    await removeDir(dest)
    await fs.promises.mkdir(dest, { recursive: true })
  } else if (process.platform !== 'win32') {
    throw new Error('no tar to extract the add-on with')
  }
  await extractZipInProcess(zipFile, dest, signal)
}

// ─── Verification ───────────────────────────────────────────────────────────────────

/** Runs a tool's `--version`. Returns its first line, or throws `linkToolsBlocked`. */
async function runVersion(exe: string, signal: AbortSignal | undefined, timeoutMs: number) {
  const signals = [AbortSignal.timeout(timeoutMs)]
  if (signal) signals.push(signal)
  try {
    const r = await runProcess(exe, ['--version'], { signal: AbortSignal.any(signals) })
    const first = r.stdout.trim().split(/\r?\n/)[0] ?? ''
    if (r.code !== 0)
      throw new AppError('linkToolsBlocked', `exit ${r.code}: ${r.stderrTail.slice(-200)}`)
    return first
  } catch (err) {
    if (err instanceof AppError) throw err
    if (err instanceof CancelledError) {
      if (signal?.aborted) throw new AppError('cancelled')
      throw new AppError('linkToolsBlocked', `no answer within ${timeoutMs} ms`)
    }
    throw new AppError('linkToolsBlocked', (err as NodeJS.ErrnoException).code ?? 'spawn failed')
  }
}

/**
 * The tools start and report the expected versions. A first launch can be slow while an
 * antivirus scans them, hence the generous timeout.
 */
export async function verifyTools(
  tools: { ytdlp: string; deno: string },
  expected: { ytdlp: string; deno: string },
  o: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<void> {
  const timeoutMs = o.timeoutMs ?? 120_000
  const y = await runVersion(tools.ytdlp, o.signal, timeoutMs)
  if (y !== expected.ytdlp)
    throw new AppError('linkToolsBlocked', `yt-dlp reported "${y.slice(0, 40)}"`)
  const d = await runVersion(tools.deno, o.signal, timeoutMs)
  if (!d.startsWith(`deno ${expected.deno}`))
    throw new AppError('linkToolsBlocked', `deno reported "${d.slice(0, 40)}"`)
}

// ─── Install ────────────────────────────────────────────────────────────────────────

export interface InstallPlan {
  platform: LinkToolsPlatform
  pins: PlatformPins
  /** An installed Deno of the pinned version, copied instead of downloaded again. */
  reuseDeno?: string
}

export type InstallPhase = 'download' | 'extract' | 'verify'

export interface InstallOptions {
  signal?: AbortSignal
  onProgress?: (phase: InstallPhase, fraction: number | null) => void
  fetchImpl?: typeof fetch
  /** For tests: download retries and backoff. */
  attempts?: number
  backoffMs?: number
  verifyTimeoutMs?: number
}

/** The cached zip for an asset; the version is in the name, so updates never resume the wrong file. */
function zipPath(p: AddonPaths, tool: 'yt-dlp' | 'deno', a: ToolAsset): string {
  return pathApi(process.platform).join(p.downloads, `${tool}-${a.version}-${a.asset}`)
}

async function alreadyDownloaded(file: string, a: ToolAsset): Promise<boolean> {
  try {
    const st = await fs.promises.stat(file)
    return st.size === a.size && (await sha256File(file)) === a.sha256
  } catch {
    return false
  }
}

/** Turns anything an install throws into an AppError the UI can explain. */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err
  if (err instanceof CancelledError) return new AppError('cancelled')
  if (err instanceof DownloadError) {
    if (err.code === 'disk-full') return new AppError('diskFull')
    if (err.code === 'aborted') return new AppError('cancelled')
    return new AppError('linkToolsDownloadFailed', err.code)
  }
  const code = (err as NodeJS.ErrnoException).code
  if (code === 'ENOSPC' || code === 'EDQUOT') return new AppError('diskFull')
  if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES')
    return new AppError('linkToolsBusy', code)
  return new AppError('linkToolsDownloadFailed', (err as Error)?.message?.slice(0, 200))
}

/**
 * Downloads, extracts, verifies and swaps in a new copy of the add-on. The caller holds the
 * lock and makes sure no link import is using the current copy. Throws an `AppError`.
 */
export async function installLinkTools(
  root: string,
  plan: InstallPlan,
  o: InstallOptions = {},
): Promise<InstalledInfo> {
  const p = addonPaths(root)
  const path = pathApi(process.platform)
  const { ytdlp, deno } = plan.pins
  try {
    await fs.promises.mkdir(p.downloads, { recursive: true })
    const toDownload: ['yt-dlp' | 'deno', ToolAsset][] = [['yt-dlp', ytdlp]]
    if (!plan.reuseDeno) toDownload.push(['deno', deno])
    const downloadBytes = toDownload.reduce((n, [, a]) => n + a.size, 0)
    // The zips, the unpacked copy (about 2.5×) and some headroom.
    await ensureFreeSpace(root, Math.ceil(downloadBytes * 3.5) + 100 * 1024 * 1024)

    // 1. Download (resumable; a finished zip from an earlier attempt is reused).
    let done = 0
    o.onProgress?.('download', 0)
    for (const [tool, asset] of toDownload) {
      const dest = zipPath(p, tool, asset)
      if (!(await alreadyDownloaded(dest, asset))) {
        await fs.promises.rm(dest, { force: true })
        const before = done
        await downloadFile({
          url: asset.url,
          dest,
          size: asset.size,
          sha256: asset.sha256,
          signal: o.signal,
          fetchImpl: o.fetchImpl,
          attempts: o.attempts,
          backoffMs: o.backoffMs,
          onProgress: (d) => o.onProgress?.('download', (before + d.bytes) / downloadBytes),
        })
      }
      done += asset.size
      o.onProgress?.('download', done / downloadBytes)
    }

    // 2. Extract into a fresh staging folder.
    o.onProgress?.('extract', null)
    await removeDir(p.staging)
    const stagingYtdlp = path.join(p.staging, 'yt-dlp')
    await extractZip(zipPath(p, 'yt-dlp', ytdlp), stagingYtdlp, o.signal)
    const exeInZip = path.join(stagingYtdlp, plan.pins.ytdlpExeInZip)
    const exe = path.join(stagingYtdlp, exeName(process.platform, 'yt-dlp'))
    if (!fs.existsSync(exeInZip) || !fs.existsSync(path.join(stagingYtdlp, '_internal')))
      throw new AppError('linkToolsDownloadFailed', 'unexpected yt-dlp archive layout')
    if (exeInZip !== exe) await withFsRetry(() => fs.promises.rename(exeInZip, exe))
    const stagingDeno = path.join(p.staging, exeName(process.platform, 'deno'))
    if (plan.reuseDeno) {
      await fs.promises.copyFile(plan.reuseDeno, stagingDeno)
    } else {
      const unpack = path.join(p.staging, 'deno-unpack')
      await extractZip(zipPath(p, 'deno', deno), unpack, o.signal)
      const found = path.join(unpack, exeName(process.platform, 'deno'))
      if (!fs.existsSync(found))
        throw new AppError('linkToolsDownloadFailed', 'unexpected Deno archive layout')
      await withFsRetry(() => fs.promises.rename(found, stagingDeno))
      await removeDir(unpack)
    }
    if (process.platform !== 'win32') {
      await fs.promises.chmod(exe, 0o755)
      await fs.promises.chmod(stagingDeno, 0o755)
    }

    // 3. Run them: a copy that can't start (blocked, quarantined, wrong build) never goes live.
    o.onProgress?.('verify', null)
    await verifyTools(
      { ytdlp: exe, deno: stagingDeno },
      { ytdlp: ytdlp.version, deno: deno.version },
      { signal: o.signal, timeoutMs: o.verifyTimeoutMs },
    )
    const info: InstalledInfo = {
      schemaVersion: 1,
      platform: plan.platform,
      ytdlp: { version: ytdlp.version, asset: ytdlp.asset, sha256: ytdlp.sha256 },
      deno: { version: deno.version, asset: deno.asset, sha256: deno.sha256 },
      installedAt: new Date().toISOString(),
    }
    await writeJsonAtomic(path.join(p.staging, 'installed.json'), info)

    // 4. Swap: current → old, staging → current (and back if the second rename fails).
    await removeDir(p.old)
    const hadCurrent = fs.existsSync(p.dir)
    if (hadCurrent) await withFsRetry(() => fs.promises.rename(p.dir, p.old))
    try {
      await withFsRetry(() => fs.promises.rename(p.staging, p.dir))
    } catch (err) {
      if (hadCurrent) await withFsRetry(() => fs.promises.rename(p.old, p.dir)).catch(() => {})
      throw err
    }

    // 5. Tidy up (best effort; `recoverLinkTools` catches what's left).
    await removeDir(p.old).catch(() => {})
    for (const [tool, asset] of toDownload)
      await fs.promises.rm(zipPath(p, tool, asset), { force: true }).catch(() => {})
    return info
  } catch (err) {
    await removeDir(p.staging).catch(() => {})
    throw toAppError(err)
  }
}

/** Removes the add-on. Throws `linkToolsBusy` when a file is in use (Windows). */
export async function removeLinkTools(root: string): Promise<void> {
  const p = addonPaths(root)
  try {
    await removeDir(p.old)
    if (fs.existsSync(p.dir)) await withFsRetry(() => fs.promises.rename(p.dir, p.old))
  } catch (err) {
    throw toAppError(err)
  }
  await removeDir(p.old).catch(() => {})
  await removeDir(p.downloads).catch(() => {})
}
