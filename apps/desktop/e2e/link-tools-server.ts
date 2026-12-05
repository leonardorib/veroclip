/**
 * A local stand-in for GitHub's releases, for the link-import add-on's e2e tests (D-028).
 *
 * It serves fake yt-dlp and Deno zips (shell scripts that answer `--version` the way the real
 * tools do; the fake yt-dlp fails every import the way an outdated one does) and a fake
 * "latest release" API for update checks. The app is pointed at it with
 * the test-only variables `VEROCLIP_LINK_TOOLS_PINS`, `VEROCLIP_LINK_TOOLS_API` and
 * `VEROCLIP_LINK_TOOLS_DOWNLOADS`, and gets a fresh tools folder (`VEROCLIP_TOOLS_DIR`).
 * The scripts only run on POSIX, so success paths are skipped on Windows; failures aren't.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'

export const PINNED_YTDLP = '2026.10.26'
export const PINNED_DENO = '2.9.8'

const isWindows = process.platform === 'win32'
const YTDLP_ASSET = isWindows ? 'yt-dlp_win.zip' : 'yt-dlp_macos.zip'
const YTDLP_EXE_IN_ZIP = isWindows ? 'yt-dlp.exe' : 'yt-dlp_macos'
const DENO_ASSET = 'deno.zip'

/** How the pinned downloads answer: normally, with an error, or half a file then nothing. */
export type ServeMode = 'ok' | 'error500' | 'notFound' | 'stall'

export interface ToolsServer {
  url: string
  /** Pass to `launchApp({ env })`. */
  env: Record<string, string>
  toolsDir: string
  mode: ServeMode
  /** Request paths, in order. */
  hits: string[]
  /** Makes `version` the latest yt-dlp release the update check finds. */
  publishLatest(version: string): void
  /** The yt-dlp version each import ran with, in order (`--version` checks aren't counted). */
  runs(): string[]
  close(): Promise<void>
}

/** Where the fake yt-dlp notes its runs: the tools folder (it lives in `link-import/yt-dlp/`). */
const RUNS_LOG = 'ytdlp-runs.log'

/**
 * A fake yt-dlp: answers `--version`; anything else (an import) notes its version in the runs
 * log, then fails with the message an outdated yt-dlp prints when YouTube changed.
 */
function ytdlpScript(version: string): string {
  return [
    '#!/bin/sh',
    `for a in "$@"; do [ "$a" = "--version" ] && { echo ${version}; exit 0; }; done`,
    `echo ${version} >> "$(dirname "$0")/../../${RUNS_LOG}"`,
    'echo "ERROR: [youtube] abc: Unable to extract nsig function code" >&2',
    'exit 1',
    '',
  ].join('\n')
}

function ytdlpZip(version: string): Buffer {
  return Buffer.from(
    zipSync({
      [YTDLP_EXE_IN_ZIP]: strToU8(ytdlpScript(version)),
      '_internal/x.txt': strToU8('x'),
    }),
  )
}

function denoZip(version: string): Buffer {
  return Buffer.from(
    zipSync({
      [isWindows ? 'deno.exe' : 'deno']: strToU8(`#!/bin/sh\necho "deno ${version} (stable)"\n`),
    }),
  )
}

const sha256 = (data: Buffer | string) => crypto.createHash('sha256').update(data).digest('hex')

/** Serves `data`, honoring a `Range: bytes=N-` request as the downloader resumes. */
function sendFile(req: http.IncomingMessage, res: http.ServerResponse, data: Buffer): void {
  const m = /^bytes=(\d+)-$/.exec(req.headers.range ?? '')
  const from = m ? Number(m[1]) : 0
  if (m && from < data.length) {
    res.writeHead(206, {
      'Content-Length': data.length - from,
      'Content-Range': `bytes ${from}-${data.length - 1}/${data.length}`,
    })
    res.end(data.subarray(from))
    return
  }
  res.writeHead(200, { 'Content-Length': data.length })
  res.end(data)
}

export async function startToolsServer(): Promise<ToolsServer> {
  const pinned = { ytdlp: ytdlpZip(PINNED_YTDLP), deno: denoZip(PINNED_DENO) }
  let latest = PINNED_YTDLP
  const releases = new Map<string, Buffer>([[PINNED_YTDLP, pinned.ytdlp]])

  const state = { mode: 'ok' as ServeMode, hits: [] as string[] }
  /** This server's address, once it listens. */
  let url = ''
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost')
    state.hits.push(pathname)
    const pinnedFile =
      pathname === `/files/${YTDLP_ASSET}`
        ? pinned.ytdlp
        : pathname === `/files/${DENO_ASSET}`
          ? pinned.deno
          : null
    if (pinnedFile) {
      if (state.mode === 'error500') return void res.writeHead(500).end('server error')
      if (state.mode === 'notFound') return void res.writeHead(404).end('not found')
      if (state.mode === 'stall') {
        // Half the file, then silence: the download stays in progress until cancelled.
        res.writeHead(200, { 'Content-Length': pinnedFile.length })
        res.write(pinnedFile.subarray(0, Math.floor(pinnedFile.length / 2)))
        return
      }
      return sendFile(req, res, pinnedFile)
    }
    if (pathname === '/repos/yt-dlp/yt-dlp/releases/latest') {
      const zip = releases.get(latest)!
      const sums = `${sha256(zip)}  ${YTDLP_ASSET}\n`
      const base = `${url}/releases/${latest}`
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          tag_name: latest,
          assets: [
            {
              name: YTDLP_ASSET,
              size: zip.length,
              browser_download_url: `${base}/${YTDLP_ASSET}`,
              digest: `sha256:${sha256(zip)}`,
            },
            {
              name: 'SHA2-256SUMS',
              size: Buffer.byteLength(sums),
              browser_download_url: `${base}/SHA2-256SUMS`,
            },
          ],
        }),
      )
      return
    }
    const release = /^\/releases\/([^/]+)\/(.+)$/.exec(pathname)
    const zip = release ? releases.get(release[1]!) : undefined
    if (release && zip) {
      if (release[2] === 'SHA2-256SUMS')
        return void res.writeHead(200).end(`${sha256(zip)}  ${YTDLP_ASSET}\n`)
      if (release[2] === YTDLP_ASSET) return sendFile(req, res, zip)
    }
    res.writeHead(404).end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  // A tools folder with an accent and a space, like a Windows user folder (CLAUDE.md).
  const toolsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-tools é '))
  const pinsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-pins-'))
  const pinsFile = path.join(pinsDir, 'pins.json')
  const asset = (version: string, name: string, data: Buffer) => ({
    version,
    asset: name,
    url: `${url}/files/${name}`,
    sha256: sha256(data),
    size: data.length,
  })
  fs.writeFileSync(
    pinsFile,
    JSON.stringify({
      ytdlpExeInZip: YTDLP_EXE_IN_ZIP,
      ytdlp: asset(PINNED_YTDLP, YTDLP_ASSET, pinned.ytdlp),
      deno: asset(PINNED_DENO, DENO_ASSET, pinned.deno),
    }),
  )

  return {
    url,
    env: {
      VEROCLIP_TOOLS_DIR: toolsDir,
      VEROCLIP_LINK_TOOLS_PINS: pinsFile,
      VEROCLIP_LINK_TOOLS_API: url,
      VEROCLIP_LINK_TOOLS_DOWNLOADS: `${url}/releases/`,
    },
    toolsDir,
    get mode() {
      return state.mode
    },
    set mode(m: ServeMode) {
      state.mode = m
    },
    hits: state.hits,
    publishLatest(version) {
      releases.set(version, ytdlpZip(version))
      latest = version
    },
    runs() {
      const log = path.join(toolsDir, RUNS_LOG)
      return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []
    },
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(toolsDir, { recursive: true, force: true })
      fs.rmSync(pinsDir, { recursive: true, force: true })
    },
  }
}

/**
 * A fake installed add-on, as the app lays it out (for screenshots of the installed state).
 * The files are placeholders: nothing runs them.
 */
export function writeFakeAddon(toolsDir: string): void {
  const dir = path.join(toolsDir, 'link-import')
  const exe = (name: string) => (isWindows ? `${name}.exe` : name)
  fs.mkdirSync(path.join(dir, 'yt-dlp', '_internal'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'yt-dlp', exe('yt-dlp')), '')
  fs.writeFileSync(path.join(dir, exe('deno')), '')
  const tool = (version: string, asset: string) => ({ version, asset, sha256: '0'.repeat(64) })
  fs.writeFileSync(
    path.join(dir, 'installed.json'),
    JSON.stringify({
      schemaVersion: 1,
      platform: isWindows ? 'win32-x64' : 'darwin-arm64',
      ytdlp: tool(PINNED_YTDLP, YTDLP_ASSET),
      deno: tool(PINNED_DENO, 'deno.zip'),
      installedAt: '2026-12-01T00:00:00.000Z',
    }),
  )
}

export function removeFakeAddon(toolsDir: string): void {
  fs.rmSync(path.join(toolsDir, 'link-import'), { recursive: true, force: true })
}
