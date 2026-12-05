import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { AppError } from '@shared/errors'
import { zipSync } from 'fflate'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  addonPaths,
  extractZip,
  extractZipInProcess,
  inspectAddon,
  installLinkTools,
  recoverLinkTools,
  safeEntryPath,
  tryLockAddon,
} from '../../src/main/link-tools/install'
import {
  type LatestError,
  parseSha256Sums,
  resolveLatestYtdlp,
} from '../../src/main/link-tools/latest'
import {
  compareVersions,
  LINK_TOOLS_PINS,
  linkToolsPlatform,
  type PlatformPins,
} from '../../src/main/link-tools/pins'
import { LinkToolsService } from '../../src/main/link-tools/service'
import { acquireLinkTools } from '../../src/main/link-tools/usage'
import { LogHub } from '../../src/main/logging/logger'
import { Scrubber } from '../../src/main/logging/scrub'

const log = new LogHub(new Scrubber(null)).logger('test')
const posix = process.platform !== 'win32'
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const enc = (s: string) => new TextEncoder().encode(s)
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-lt-'))

/** Expects a promise to reject with an AppError of this code. */
async function rejectsWith(p: Promise<unknown>, code: string): Promise<AppError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err, `expected ${code}`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
  return err as AppError
}

// ─── Pure pieces ──────────────────────────────────────────────────────────────────────

describe('pins', () => {
  it('orders yt-dlp and Deno versions numerically', () => {
    expect(compareVersions('2026.11.23', '2026.10.26')).toBeGreaterThan(0)
    expect(compareVersions('2026.10.26', '2026.10.26.1')).toBeLessThan(0)
    expect(compareVersions('2.10.0', '2.9.8')).toBeGreaterThan(0)
    expect(compareVersions('2026.10.26', '2026.10.26')).toBe(0)
  })

  it('maps this machine to a pin, and Windows on ARM to the x64 builds', () => {
    expect(linkToolsPlatform('darwin', 'arm64')).toBe('darwin-arm64')
    expect(linkToolsPlatform('win32', 'arm64')).toBe('win32-x64')
    expect(linkToolsPlatform('linux', 'x64')).toBeNull()
  })

  it('pins only official GitHub release downloads, with real checksums and sizes', () => {
    for (const pins of Object.values(LINK_TOOLS_PINS))
      for (const a of [pins.ytdlp, pins.deno]) {
        expect(a.url).toMatch(
          /^https:\/\/github\.com\/(yt-dlp\/yt-dlp|denoland\/deno)\/releases\/download\//,
        )
        expect(a.url.endsWith(`/${a.asset}`)).toBe(true)
        expect(a.sha256).toMatch(/^[0-9a-f]{64}$/)
        expect(a.size).toBeGreaterThan(1_000_000)
      }
  })
})

describe('SHA2-256SUMS', () => {
  it('reads yt-dlp checksum lines and ignores the rest', () => {
    const a = 'a'.repeat(64)
    const b = 'B'.repeat(64)
    const sums = parseSha256Sums(`${a}  yt-dlp_macos.zip\r\n${b} *yt-dlp_win.zip\nnot a line\n`)
    expect(sums.get('yt-dlp_macos.zip')).toBe(a)
    expect(sums.get('yt-dlp_win.zip')).toBe('b'.repeat(64))
    expect(sums.size).toBe(2)
  })
})

describe('resolveLatestYtdlp', () => {
  const zipSha = 'c'.repeat(64)
  const release = (over: Record<string, unknown> = {}) => ({
    tag_name: '2026.11.23',
    assets: [
      {
        name: 'yt-dlp_macos.zip',
        size: 1234,
        browser_download_url:
          'https://github.com/yt-dlp/yt-dlp/releases/download/2026.11.23/yt-dlp_macos.zip',
        digest: `sha256:${zipSha}`,
      },
      {
        name: 'SHA2-256SUMS',
        size: 99,
        browser_download_url:
          'https://github.com/yt-dlp/yt-dlp/releases/download/2026.11.23/SHA2-256SUMS',
      },
    ],
    ...over,
  })
  const fakeFetch =
    (json: unknown, sums: string, status = 200): typeof fetch =>
    async (url) =>
      String(url).includes('/releases/latest')
        ? new Response(JSON.stringify(json), { status })
        : new Response(sums, { status: 200 })

  it('returns the asset with the checksum from SHA2-256SUMS', async () => {
    const a = await resolveLatestYtdlp({
      assetName: 'yt-dlp_macos.zip',
      fetchImpl: fakeFetch(release(), `${zipSha}  yt-dlp_macos.zip\n`),
    })
    expect(a).toMatchObject({ version: '2026.11.23', sha256: zipSha, size: 1234 })
  })

  it('refuses a checksum that disagrees with GitHub’s digest', async () => {
    const err = await resolveLatestYtdlp({
      assetName: 'yt-dlp_macos.zip',
      fetchImpl: fakeFetch(release(), `${'d'.repeat(64)}  yt-dlp_macos.zip\n`),
    }).catch((e: unknown) => e)
    expect((err as LatestError).reason).toBe('invalid')
  })

  it('names why it failed: offline, rate-limited, missing asset, odd data, foreign URL', async () => {
    const reason = (o: Parameters<typeof resolveLatestYtdlp>[0]) =>
      resolveLatestYtdlp(o).then(
        () => 'ok',
        (e: LatestError) => e.reason,
      )
    const assetName = 'yt-dlp_macos.zip'
    expect(
      await reason({
        assetName,
        fetchImpl: async () => {
          throw new TypeError('fetch failed')
        },
      }),
    ).toBe('offline')
    expect(await reason({ assetName, fetchImpl: fakeFetch({}, '', 403) })).toBe('rate-limited')
    expect(
      await reason({ assetName: 'yt-dlp_linux.zip', fetchImpl: fakeFetch(release(), '') }),
    ).toBe('unavailable')
    expect(
      await reason({ assetName, fetchImpl: fakeFetch(release({ tag_name: 'nightly' }), '') }),
    ).toBe('invalid')
    const elsewhere = release()
    ;(elsewhere.assets as { browser_download_url: string }[])[0]!.browser_download_url =
      'https://example.com/yt-dlp_macos.zip'
    expect(
      await reason({ assetName, fetchImpl: fakeFetch(elsewhere, `${zipSha}  yt-dlp_macos.zip`) }),
    ).toBe('invalid')
  })
})

describe('zip entries', () => {
  it('keep their folders and never escape the target', () => {
    expect(safeEntryPath('/t', 'yt-dlp/_internal/a.so', 'darwin')).toBe('/t/yt-dlp/_internal/a.so')
    for (const bad of ['../x', '/etc/x', 'a/../../x', 'C:\\x', '..\\x'])
      expect(safeEntryPath('/t', bad, 'darwin'), bad).toBeNull()
    expect(safeEntryPath('C:\\Users\\João\\Tools', '_internal\\b.pyd', 'win32')).toBe(
      'C:\\Users\\João\\Tools\\_internal\\b.pyd',
    )
  })

  it('extracts in process (the Windows fallback), folders included', async () => {
    const dir = tmp()
    const zip = path.join(dir, 'a.zip')
    fs.writeFileSync(
      zip,
      zipSync({ 'yt-dlp.exe': enc('exe'), _internal: { 'lib.pyd': enc('lib') } }),
    )
    await extractZipInProcess(zip, path.join(dir, 'out'))
    expect(fs.readFileSync(path.join(dir, 'out', '_internal', 'lib.pyd'), 'utf8')).toBe('lib')
    expect(fs.readFileSync(path.join(dir, 'out', 'yt-dlp.exe'), 'utf8')).toBe('exe')
  })

  it('refuses an archive that tries to write outside its folder', async () => {
    const dir = tmp()
    const zip = path.join(dir, 'evil.zip')
    fs.writeFileSync(zip, zipSync({ '../evil.txt': enc('x') }))
    await expect(extractZipInProcess(zip, path.join(dir, 'out'))).rejects.toThrow(/unsafe/)
    expect(fs.existsSync(path.join(dir, 'evil.txt'))).toBe(false)
  })

  it.skipIf(!posix)('extracts with the system tar on macOS', async () => {
    const dir = tmp()
    const zip = path.join(dir, 'a.zip')
    fs.writeFileSync(zip, zipSync({ a: { 'b.txt': enc('ok') } }))
    await extractZip(zip, path.join(dir, 'out'))
    expect(fs.readFileSync(path.join(dir, 'out', 'a', 'b.txt'), 'utf8')).toBe('ok')
  })
})

// ─── Installing, against a fake release server ───────────────────────────────────────

const files = new Map<string, Uint8Array>()
const failPaths = new Map<string, number>()
const requests: string[] = []
let server: http.Server
let base = ''

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = req.url ?? ''
    requests.push(url)
    if (failPaths.has(url)) {
      res.writeHead(failPaths.get(url)!).end('nope')
      return
    }
    const body = files.get(url)
    if (!body) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'Content-Length': String(body.length) }).end(Buffer.from(body))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise<void>((r) => server.close(() => r())))
beforeEach(() => {
  files.clear()
  failPaths.clear()
  requests.length = 0
})

/** Serves a fake release and returns its pins. `ytdlpScript` replaces the working one. */
function release(
  o: { version?: string; deno?: string; ytdlpScript?: string; noInternal?: boolean } = {},
) {
  const version = o.version ?? '2026.10.26'
  const deno = o.deno ?? '2.9.8'
  const ytdlpZip = zipSync({
    yt_dlp_test: enc(o.ytdlpScript ?? `#!/bin/sh\necho ${version}\n`),
    ...(o.noInternal ? {} : { _internal: { 'base_library.zip': enc('lib') } }),
  })
  const denoZip = zipSync({ deno: enc(`#!/bin/sh\necho "deno ${deno} (stable, release)"\n`) })
  const yPath = `/dl/${version}/yt-dlp_test.zip`
  const dPath = `/deno/v${deno}/deno_test.zip`
  files.set(yPath, ytdlpZip)
  files.set(dPath, denoZip)
  const pins: PlatformPins = {
    ytdlpExeInZip: 'yt_dlp_test',
    ytdlp: {
      version,
      asset: 'yt-dlp_test.zip',
      url: base + yPath,
      sha256: sha(ytdlpZip),
      size: ytdlpZip.length,
    },
    deno: {
      version: deno,
      asset: 'deno_test.zip',
      url: base + dPath,
      sha256: sha(denoZip),
      size: denoZip.length,
    },
  }
  return pins
}

const fast = { attempts: 2, backoffMs: 10, verifyTimeoutMs: 10_000 }

describe.skipIf(!posix)('installLinkTools', () => {
  it('downloads, checks that both tools run, swaps the copy in and cleans up', async () => {
    const root = tmp()
    const phases: string[] = []
    const info = await installLinkTools(
      root,
      { platform: 'darwin-arm64', pins: release() },
      {
        ...fast,
        onProgress: (ph) => phases.push(ph),
      },
    )
    expect(info.ytdlp.version).toBe('2026.10.26')
    expect((await inspectAddon(root)).state).toBe('installed')
    const p = addonPaths(root)
    expect(fs.existsSync(p.staging) || fs.existsSync(p.old)).toBe(false)
    expect(fs.readdirSync(p.downloads)).toEqual([])
    expect(new Set(phases)).toEqual(new Set(['download', 'extract', 'verify']))
  })

  it('keeps the working copy when a new one cannot run', async () => {
    const root = tmp()
    await installLinkTools(root, { platform: 'darwin-arm64', pins: release() }, fast)
    const broken = release({ version: '2026.11.23', ytdlpScript: '#!/bin/sh\nexit 3\n' })
    await rejectsWith(
      installLinkTools(root, { platform: 'darwin-arm64', pins: broken }, fast),
      'linkToolsBlocked',
    )
    const after = await inspectAddon(root)
    expect(after.state).toBe('installed')
    expect(after.info?.ytdlp.version).toBe('2026.10.26')
    expect(fs.existsSync(addonPaths(root).staging)).toBe(false)
  })

  it('refuses a download whose checksum is wrong, and keeps the working copy', async () => {
    const root = tmp()
    await installLinkTools(root, { platform: 'darwin-arm64', pins: release() }, fast)
    const next = release({ version: '2026.11.23' })
    next.ytdlp.sha256 = 'e'.repeat(64)
    const err = await rejectsWith(
      installLinkTools(root, { platform: 'darwin-arm64', pins: next }, fast),
      'linkToolsDownloadFailed',
    )
    expect(err.message).toBe('checksum')
    expect((await inspectAddon(root)).info?.ytdlp.version).toBe('2026.10.26')
  })

  it('reports a failed download, then resumes on the next try', async () => {
    const root = tmp()
    const pins = release()
    failPaths.set(new URL(pins.deno.url).pathname, 503)
    await rejectsWith(
      installLinkTools(root, { platform: 'darwin-arm64', pins }, fast),
      'linkToolsDownloadFailed',
    )
    expect((await inspectAddon(root)).state).toBe('missing')
    // The finished yt-dlp zip is kept, so the retry only fetches Deno.
    failPaths.clear()
    requests.length = 0
    await installLinkTools(root, { platform: 'darwin-arm64', pins }, fast)
    expect(requests).toEqual([new URL(pins.deno.url).pathname])
    expect((await inspectAddon(root)).state).toBe('installed')
  })

  it('refuses an archive without yt-dlp’s onedir layout', async () => {
    const root = tmp()
    await rejectsWith(
      installLinkTools(
        root,
        { platform: 'darwin-arm64', pins: release({ noInternal: true }) },
        fast,
      ),
      'linkToolsDownloadFailed',
    )
    expect((await inspectAddon(root)).state).toBe('missing')
  })

  it('stops when cancelled and leaves nothing half-installed', async () => {
    const root = tmp()
    const controller = new AbortController()
    controller.abort()
    await rejectsWith(
      installLinkTools(
        root,
        { platform: 'darwin-arm64', pins: release() },
        { ...fast, signal: controller.signal },
      ),
      'cancelled',
    )
    expect((await inspectAddon(root)).state).toBe('missing')
    expect(fs.existsSync(addonPaths(root).staging)).toBe(false)
  })

  it('sees a copy an antivirus emptied as damaged', async () => {
    const root = tmp()
    await installLinkTools(root, { platform: 'darwin-arm64', pins: release() }, fast)
    fs.rmSync(addonPaths(root).deno)
    expect((await inspectAddon(root)).state).toBe('damaged')
  })
})

describe('recovery and the lock', () => {
  it('puts back a copy a crash left mid-swap, and removes half-built ones', async () => {
    const root = tmp()
    const p = addonPaths(root)
    fs.mkdirSync(path.join(p.old, 'yt-dlp'), { recursive: true })
    fs.writeFileSync(path.join(p.old, 'installed.json'), '{}')
    fs.mkdirSync(p.staging, { recursive: true })
    await recoverLinkTools(root)
    expect(fs.existsSync(path.join(p.dir, 'installed.json'))).toBe(true)
    expect(fs.existsSync(p.old) || fs.existsSync(p.staging)).toBe(false)
  })

  it('belongs to one live process; a dead owner’s lock is taken over', async () => {
    const root = tmp()
    const lock = addonPaths(root).lock
    fs.writeFileSync(lock, String(process.ppid))
    expect(await tryLockAddon(root)).toBeNull()
    fs.writeFileSync(lock, '2147483646')
    const release = await tryLockAddon(root)
    expect(release).not.toBeNull()
    await release?.()
    expect(fs.existsSync(lock)).toBe(false)
  })
})

// ─── The service ─────────────────────────────────────────────────────────────────────

/** A fake GitHub API for the latest release, with SHA2-256SUMS. */
function latestRelease(pins: PlatformPins) {
  const tag = pins.ytdlp.version
  files.set(`/dl/${tag}/SHA2-256SUMS`, enc(`${pins.ytdlp.sha256}  ${pins.ytdlp.asset}\n`))
  files.set(
    '/api/repos/yt-dlp/yt-dlp/releases/latest',
    enc(
      JSON.stringify({
        tag_name: tag,
        assets: [
          { name: pins.ytdlp.asset, size: pins.ytdlp.size, browser_download_url: pins.ytdlp.url },
          {
            name: 'SHA2-256SUMS',
            size: 99,
            browser_download_url: `${base}/dl/${tag}/SHA2-256SUMS`,
          },
        ],
      }),
    ),
  )
}

function service(root: string, pins: PlatformPins | null, onChange?: (s: unknown) => void) {
  let changed = 0
  const s = new LinkToolsService(
    {
      root,
      platform: pins ? 'darwin-arm64' : null,
      pins,
      apiBase: `${base}/api`,
      downloadsBase: `${base}/dl/`,
      install: fast,
      onToolsChanged: () => changed++,
    },
    log,
    onChange,
  )
  return { s, changed: () => changed }
}

describe('LinkToolsService', () => {
  it('says when the add-on isn’t offered on this system', async () => {
    const { s } = service(tmp(), null)
    expect((await s.status()).state).toBe('unsupported')
    await rejectsWith(s.install(), 'linkToolsDownloadFailed')
  })

  it.skipIf(!posix)(
    'installs once, joins a second request, and refuses a removal meanwhile',
    async () => {
      const seen: { busy: unknown; phase: unknown }[] = []
      const { s, changed } = service(tmp(), release(), (st) => seen.push(st as never))
      const a = s.install()
      const b = s.install()
      expect(b).toBe(a)
      await rejectsWith(s.remove(), 'linkToolsBusy')
      await a
      const st = await s.status()
      expect(st).toMatchObject({
        state: 'installed',
        ytdlpVersion: '2026.10.26',
        busy: null,
        error: null,
      })
      expect(seen.some((x) => x.busy === 'install' && x.phase === 'download')).toBe(true)
      expect(changed()).toBeGreaterThan(0)
    },
  )

  it.skipIf(!posix)('updates yt-dlp to the latest release and keeps Deno', async () => {
    const root = tmp()
    const pins = release()
    const { s } = service(root, pins)
    await s.install()
    latestRelease(release({ version: '2026.11.23' }))
    requests.length = 0
    expect(await s.update()).toEqual({ updated: true, ytdlpVersion: '2026.11.23' })
    expect(requests.some((r) => r.startsWith('/deno/'))).toBe(false)
    expect((await s.status()).latestVersion).toBe('2026.11.23')
    expect(await s.update()).toEqual({ updated: false, ytdlpVersion: '2026.11.23' })
  })

  it.skipIf(!posix)('keeps the working copy when the update check fails', async () => {
    const root = tmp()
    const { s } = service(root, release())
    await s.install()
    failPaths.set('/api/repos/yt-dlp/yt-dlp/releases/latest', 500)
    await rejectsWith(s.update(), 'linkToolsDownloadFailed')
    const st = await s.status()
    expect(st).toMatchObject({
      state: 'installed',
      ytdlpVersion: '2026.10.26',
      error: 'linkToolsDownloadFailed',
    })
  })

  it.skipIf(!posix)('never updates or removes while a link import is using it', async () => {
    const { s } = service(tmp(), release())
    await s.install()
    const release_ = acquireLinkTools()
    try {
      await rejectsWith(s.update(), 'linkToolsBusy')
      await rejectsWith(s.remove(), 'linkToolsBusy')
    } finally {
      release_()
    }
    await s.remove()
    expect((await s.status()).state).toBe('missing')
  })
})
