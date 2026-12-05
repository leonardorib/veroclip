/**
 * The link-import add-on's pinned downloads (D-028): yt-dlp's official "onedir" build and
 * the Deno runtime it needs for YouTube, straight from their GitHub releases.
 *
 * sha256 values were computed after downloading on 2026-11-08 and match the digests GitHub
 * shows for the release assets. To update a pin: change the version, download each asset
 * once, and put the new sha256 and size here. The add-on's "Update" can also fetch a newer
 * yt-dlp than this pin (latest.ts); Deno only changes with an app release.
 *
 * Why onedir and why Deno (measured 2026-11-08, plans/research/url-import.md): a single-file
 * PyInstaller build unpacks itself on every launch (about 5 s per call against 1 s), and yt-dlp
 * needed 5.5 s per YouTube call with Deno against 19 s with QuickJS-ng.
 */

export interface ToolAsset {
  /** yt-dlp's release tag (`2026.10.26`) or Deno's version without the `v` (`2.9.8`). */
  version: string
  /** The release asset's file name (a zip). */
  asset: string
  url: string
  sha256: string
  size: number
}

export interface PlatformPins {
  /** The yt-dlp executable's name inside its zip (installed as `yt-dlp/yt-dlp[.exe]`). */
  ytdlpExeInZip: string
  ytdlp: ToolAsset
  deno: ToolAsset
}

export type LinkToolsPlatform = 'darwin-arm64' | 'darwin-x64' | 'win32-x64'

export const YTDLP_VERSION = '2026.10.26'
export const DENO_VERSION = '2.9.8'

const YTDLP_BASE = `https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}`
const DENO_BASE = `https://github.com/denoland/deno/releases/download/v${DENO_VERSION}`

const YTDLP_MACOS: ToolAsset = {
  version: YTDLP_VERSION,
  asset: 'yt-dlp_macos.zip',
  url: `${YTDLP_BASE}/yt-dlp_macos.zip`,
  sha256: '20d98fa608998eff87d1d35a6e9fb65e4b874639a6cc89addc19da3becde3ef1',
  size: 54165284,
}

export const LINK_TOOLS_PINS: Readonly<Record<LinkToolsPlatform, PlatformPins>> = {
  'darwin-arm64': {
    ytdlpExeInZip: 'yt-dlp_macos',
    ytdlp: YTDLP_MACOS,
    deno: {
      version: DENO_VERSION,
      asset: 'deno-aarch64-apple-darwin.zip',
      url: `${DENO_BASE}/deno-aarch64-apple-darwin.zip`,
      sha256: '9f0bf660393da2eaff044cdc7444cb08c73f235849b61d224d825a194ce7c98e',
      size: 38770795,
    },
  },
  'darwin-x64': {
    ytdlpExeInZip: 'yt-dlp_macos',
    ytdlp: YTDLP_MACOS,
    deno: {
      version: DENO_VERSION,
      asset: 'deno-x86_64-apple-darwin.zip',
      url: `${DENO_BASE}/deno-x86_64-apple-darwin.zip`,
      sha256: '4b2f5edd2639b7470f034238b321d7002d8dfb4726d8558f52c17afac370eb2c',
      size: 42797031,
    },
  },
  'win32-x64': {
    ytdlpExeInZip: 'yt-dlp.exe',
    ytdlp: {
      version: YTDLP_VERSION,
      asset: 'yt-dlp_win.zip',
      url: `${YTDLP_BASE}/yt-dlp_win.zip`,
      sha256: 'fd51b212cf8380c7a52ee08c0d6be7f3c59b2f2c832eaf7b45acfae6eab57419',
      size: 23885596,
    },
    deno: {
      version: DENO_VERSION,
      asset: 'deno-x86_64-pc-windows-msvc.zip',
      url: `${DENO_BASE}/deno-x86_64-pc-windows-msvc.zip`,
      sha256: 'cba84b26e0df5ae7f74fc66b86a95b866872a86292ebd84fa1e959927edd93bf',
      size: 42917472,
    },
  },
}

/**
 * The pins for this machine, or null where the add-on isn't offered. Windows on ARM runs the
 * x64 builds under emulation.
 */
export function linkToolsPlatform(platform: string, arch: string): LinkToolsPlatform | null {
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64'
  if (platform === 'darwin' && arch === 'x64') return 'darwin-x64'
  if (platform === 'win32' && (arch === 'x64' || arch === 'arm64')) return 'win32-x64'
  return null
}

/**
 * Compares yt-dlp versions (`2026.10.26`, `2026.10.26.1`) or Deno versions (`2.9.8`) by their
 * numeric parts. Returns < 0, 0 or > 0. Anything that isn't numbers sorts as 0 there.
 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => Number.parseInt(x, 10) || 0)
  const pb = b.split('.').map((x) => Number.parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}
