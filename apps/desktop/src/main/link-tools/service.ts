/**
 * The link-import add-on (D-028): yt-dlp and Deno, downloaded from their official releases the
 * first time someone imports a link, instead of bundled with the app.
 *
 * One operation at a time (install, update, remove), in this process and across processes
 * (the lock in install.ts). A failed operation never breaks a working copy: new copies are
 * built and checked beside it and swapped in only once they run. Every failure becomes an
 * `AppError` whose message says what to do next; the last one stays in `status().error`
 * until the next attempt. Progress is pushed through `onChange`.
 */
import fs from 'node:fs'
import { AppError, type ErrorCode } from '@shared/errors'
import type { LinkToolsStatus, LinkToolsUpdateResult } from '@shared/ipc'
import { z } from 'zod'
import type { Logger } from '../logging/logger'
import {
  addonPaths,
  type InstallOptions,
  type InstallPhase,
  inspectAddon,
  installLinkTools,
  recoverLinkTools,
  removeLinkTools,
  toAppError,
  tryLockAddon,
} from './install'
import { LatestError, resolveLatestYtdlp } from './latest'
import {
  compareVersions,
  LINK_TOOLS_PINS,
  type LinkToolsPlatform,
  linkToolsPlatform,
  type PlatformPins,
  type ToolAsset,
} from './pins'
import { linkToolsInUse } from './usage'

const AssetSchema = z.object({
  version: z.string(),
  asset: z.string(),
  url: z.string().url(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive(),
})
const PinsSchema = z.object({ ytdlpExeInZip: z.string(), ytdlp: AssetSchema, deno: AssetSchema })

export interface LinkToolsConfig {
  root: string
  platform: LinkToolsPlatform | null
  pins: PlatformPins | null
  apiBase?: string
  downloadsBase?: string
  fetchImpl?: typeof fetch
  install?: Pick<InstallOptions, 'attempts' | 'backoffMs' | 'verifyTimeoutMs'>
  /** Called after every operation, so cached tool paths are dropped (import-link.ts). */
  onToolsChanged?: () => void
}

/**
 * The configuration for this machine. Tests (`VEROCLIP_TEST=1`) can point the downloads at a
 * local server: `VEROCLIP_LINK_TOOLS_PINS` (a JSON file shaped like one platform's pins),
 * `VEROCLIP_LINK_TOOLS_API` (GitHub's API) and `VEROCLIP_LINK_TOOLS_DOWNLOADS` (release URLs).
 */
export function linkToolsConfig(root: string, isTest: boolean, env = process.env): LinkToolsConfig {
  const platform = linkToolsPlatform(process.platform, process.arch)
  let pins = platform ? LINK_TOOLS_PINS[platform] : null
  const cfg: LinkToolsConfig = { root, platform, pins }
  if (isTest && env.VEROCLIP_LINK_TOOLS_PINS) {
    pins = PinsSchema.parse(JSON.parse(fs.readFileSync(env.VEROCLIP_LINK_TOOLS_PINS, 'utf8')))
    cfg.pins = pins
    cfg.platform ??= 'darwin-arm64'
    cfg.install = { attempts: 2, backoffMs: 50, verifyTimeoutMs: 20_000 }
  }
  if (isTest && env.VEROCLIP_LINK_TOOLS_API) cfg.apiBase = env.VEROCLIP_LINK_TOOLS_API
  if (isTest && env.VEROCLIP_LINK_TOOLS_DOWNLOADS)
    cfg.downloadsBase = env.VEROCLIP_LINK_TOOLS_DOWNLOADS
  return cfg
}

type Op = 'install' | 'update' | 'remove'

function latestToAppError(err: LatestError): AppError {
  if (err.reason === 'aborted') return new AppError('cancelled')
  return new AppError('linkToolsDownloadFailed', `update check: ${err.reason}`)
}

export class LinkToolsService {
  private current: { op: Op; controller: AbortController; promise: Promise<unknown> } | null = null
  private phase: InstallPhase | null = null
  private progress: number | null = null
  private lastError: ErrorCode | null = null
  private latestVersion: string | null = null

  constructor(
    private readonly cfg: LinkToolsConfig,
    private readonly log: Logger,
    private readonly onChange: (s: LinkToolsStatus) => void = () => {},
  ) {}

  /** Cleans up after a crash (half-built copies, an interrupted swap). Never throws. */
  async init(): Promise<void> {
    await recoverLinkTools(this.cfg.root).catch((err) =>
      this.log.warn('link tools recovery failed', { error: String(err) }),
    )
  }

  async status(): Promise<LinkToolsStatus> {
    const pins = this.cfg.pins
    const base = {
      downloadBytes: pins ? pins.ytdlp.size + pins.deno.size : 0,
      busy: this.current?.op ?? null,
      phase: this.current ? this.phase : null,
      progress: this.current && this.phase === 'download' ? this.progress : null,
      error: this.lastError,
      latestVersion: this.latestVersion,
    }
    if (!pins) return { state: 'unsupported', ytdlpVersion: null, denoVersion: null, ...base }
    const { state, info } = await inspectAddon(this.cfg.root).catch(() => ({
      state: 'damaged' as const,
      info: null,
    }))
    return {
      state,
      ytdlpVersion: info?.ytdlp.version ?? null,
      denoVersion: info?.deno.version ?? null,
      ...base,
    }
  }

  /** Installs the pinned add-on unless it's already there. Resolves when done. */
  install(): Promise<void> {
    return this.run('install', async (signal) => {
      if ((await this.status()).state === 'installed') return
      await this.installWith(this.requirePins(), signal)
    })
  }

  /**
   * Updates yt-dlp to its latest release (and Deno to the app's pin), installing first if
   * needed. Resolves with whether anything changed.
   */
  update(): Promise<LinkToolsUpdateResult> {
    return this.run('update', async (signal) => {
      const pins = this.requirePins()
      let { state, info } = await inspectAddon(this.cfg.root)
      if (state !== 'installed' || !info) {
        await this.installWith(pins, signal)
        ;({ info } = await inspectAddon(this.cfg.root))
      }
      if (!info) throw new AppError('linkToolsDownloadFailed', 'install left no marker')
      let latest: ToolAsset
      try {
        latest = await resolveLatestYtdlp({
          assetName: pins.ytdlp.asset,
          apiBase: this.cfg.apiBase,
          downloadsBase: this.cfg.downloadsBase,
          fetchImpl: this.cfg.fetchImpl,
          signal,
        })
      } catch (err) {
        throw err instanceof LatestError ? latestToAppError(err) : toAppError(err)
      }
      this.latestVersion = latest.version
      const best = compareVersions(latest.version, pins.ytdlp.version) >= 0 ? latest : pins.ytdlp
      const newerYtdlp = compareVersions(best.version, info.ytdlp.version) > 0
      const denoChanged = info.deno.version !== pins.deno.version
      if (!newerYtdlp && !denoChanged) return { updated: false, ytdlpVersion: info.ytdlp.version }
      if (!newerYtdlp) {
        // Only Deno changes: reinstall the yt-dlp we have, if we still know where it came from.
        const same = [latest, pins.ytdlp].find((a) => a.version === info.ytdlp.version)
        if (!same) return { updated: false, ytdlpVersion: info.ytdlp.version }
        await this.installWith({ ...pins, ytdlp: same }, signal)
        return { updated: true, ytdlpVersion: same.version }
      }
      const reuseDeno = denoChanged ? undefined : addonPaths(this.cfg.root).deno
      await this.installWith({ ...pins, ytdlp: best }, signal, reuseDeno)
      return { updated: true, ytdlpVersion: best.version }
    })
  }

  remove(): Promise<void> {
    return this.run('remove', async () => {
      await removeLinkTools(this.cfg.root)
    })
  }

  cancel(): void {
    this.current?.controller.abort()
  }

  private requirePins(): PlatformPins {
    if (!this.cfg.pins || !this.cfg.platform)
      throw new AppError('linkToolsDownloadFailed', 'no builds for this platform')
    return this.cfg.pins
  }

  private async installWith(pins: PlatformPins, signal: AbortSignal, reuseDeno?: string) {
    await installLinkTools(
      this.cfg.root,
      { platform: this.cfg.platform ?? 'darwin-arm64', pins, reuseDeno },
      {
        ...this.cfg.install,
        signal,
        fetchImpl: this.cfg.fetchImpl,
        onProgress: (phase, fraction) => {
          this.phase = phase
          this.progress = fraction
          this.emit()
        },
      },
    )
  }

  /**
   * Runs one operation at a time. Asking for the running one joins it; asking for another
   * fails with `linkToolsBusy`. Updates and removals also wait for no link import to be using
   * the add-on, and every operation takes the cross-process lock.
   */
  private run<T>(op: Op, body: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.current) {
      if (this.current.op === op) return this.current.promise as Promise<T>
      return Promise.reject(new AppError('linkToolsBusy', `${this.current.op} running`))
    }
    const controller = new AbortController()
    this.lastError = null
    this.phase = null
    this.progress = null
    const promise = (async () => {
      if (op !== 'install' && linkToolsInUse()) throw new AppError('linkToolsBusy', 'in use')
      const release = await tryLockAddon(this.cfg.root).catch((err) => {
        throw toAppError(err)
      })
      if (!release) throw new AppError('linkToolsBusy', 'another process')
      try {
        const out = await body(controller.signal)
        this.log.info(`link tools ${op} done`, await this.versions())
        return out
      } finally {
        await release()
      }
    })()
      .catch((err: unknown) => {
        const e = toAppError(err)
        if (e.code !== 'cancelled') this.lastError = e.code
        this.log.warn(`link tools ${op} failed`, { code: e.code, detail: e.message })
        throw e
      })
      .finally(() => {
        this.current = null
        this.phase = null
        this.progress = null
        this.cfg.onToolsChanged?.()
        this.emit()
      })
    this.current = { op, controller, promise }
    this.emit()
    promise.catch(() => {})
    return promise
  }

  private async versions(): Promise<Record<string, string>> {
    const s = await this.status()
    return { ytdlp: s.ytdlpVersion ?? 'none', deno: s.denoVersion ?? 'none' }
  }

  private emit(): void {
    void this.status()
      .then(this.onChange)
      .catch(() => {})
  }
}
