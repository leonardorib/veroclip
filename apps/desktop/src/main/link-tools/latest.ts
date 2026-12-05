/**
 * Finding yt-dlp's latest release, for the add-on's "Update" (D-028).
 *
 * GitHub's API gives the release tag and the asset's size; yt-dlp's own `SHA2-256SUMS` file in
 * the same release gives the checksum the download is verified against. When GitHub also lists
 * a digest for the asset, both must agree. Every failure becomes a `LatestError` with a reason
 * the service turns into a message; nothing here throws anything else.
 */
import { z } from 'zod'
import type { ToolAsset } from './pins'

export const GITHUB_API = 'https://api.github.com'
export const YTDLP_DOWNLOADS = 'https://github.com/yt-dlp/yt-dlp/releases/download/'

export type LatestFailure = 'offline' | 'rate-limited' | 'unavailable' | 'invalid' | 'aborted'

export class LatestError extends Error {
  override name = 'LatestError'
  constructor(
    readonly reason: LatestFailure,
    message: string,
  ) {
    super(message)
  }
}

const ReleaseSchema = z.object({
  tag_name: z.string().regex(/^\d{4}\.\d{1,2}\.\d{1,2}(\.\d+)?$/),
  assets: z.array(
    z.object({
      name: z.string(),
      size: z.number().int().positive(),
      browser_download_url: z.string().url(),
      digest: z.string().nullable().optional(),
    }),
  ),
})

/** `<sha256>  <file name>` lines (an optional `*` marks binary mode). */
export function parseSha256Sums(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(\S.*?)\s*$/.exec(line.trim())
    if (m) out.set(m[2]!, m[1]!.toLowerCase())
  }
  return out
}

export interface LatestOptions {
  /** The platform's yt-dlp asset (`yt-dlp_macos.zip`, `yt-dlp_win.zip`). */
  assetName: string
  fetchImpl?: typeof fetch
  apiBase?: string
  /** Download URLs must start with this (GitHub's release downloads for yt-dlp). */
  downloadsBase?: string
  signal?: AbortSignal
  timeoutMs?: number
}

async function get(url: string, o: LatestOptions, accept: string): Promise<Response> {
  const fetchImpl = o.fetchImpl ?? fetch
  const signals = [AbortSignal.timeout(o.timeoutMs ?? 20_000)]
  if (o.signal) signals.push(o.signal)
  let res: Response
  try {
    res = await fetchImpl(url, {
      headers: { Accept: accept, 'User-Agent': 'VeroClip', 'X-GitHub-Api-Version': '2022-11-28' },
      redirect: 'follow',
      signal: AbortSignal.any(signals),
    })
  } catch (err) {
    if (o.signal?.aborted) throw new LatestError('aborted', 'cancelled')
    throw new LatestError('offline', `request failed: ${(err as Error).message}`)
  }
  if (res.ok) return res
  await res.body?.cancel().catch(() => {})
  if (res.status === 403 || res.status === 429)
    throw new LatestError('rate-limited', `HTTP ${res.status}`)
  throw new LatestError('unavailable', `HTTP ${res.status}`)
}

/** The latest yt-dlp release's asset for this platform, with a verified-source checksum. */
export async function resolveLatestYtdlp(o: LatestOptions): Promise<ToolAsset> {
  const api = (o.apiBase ?? GITHUB_API).replace(/\/+$/, '')
  const downloadsBase = o.downloadsBase ?? YTDLP_DOWNLOADS
  const res = await get(
    `${api}/repos/yt-dlp/yt-dlp/releases/latest`,
    o,
    'application/vnd.github+json',
  )
  let release: z.infer<typeof ReleaseSchema>
  try {
    release = ReleaseSchema.parse(await res.json())
  } catch {
    throw new LatestError('invalid', 'unexpected release data')
  }
  const asset = release.assets.find((a) => a.name === o.assetName)
  const sums = release.assets.find((a) => a.name === 'SHA2-256SUMS')
  if (!asset || !sums)
    throw new LatestError('unavailable', `release lacks ${o.assetName} or SHA2-256SUMS`)
  for (const a of [asset, sums])
    if (!a.browser_download_url.startsWith(downloadsBase))
      throw new LatestError('invalid', 'download URL outside yt-dlp releases')

  const sumsRes = await get(sums.browser_download_url, o, 'text/plain, application/octet-stream')
  const text = await sumsRes.text().catch(() => '')
  if (text.length > 64 * 1024) throw new LatestError('invalid', 'SHA2-256SUMS too large')
  const sha256 = parseSha256Sums(text).get(o.assetName)
  if (!sha256) throw new LatestError('invalid', `SHA2-256SUMS lists no ${o.assetName}`)
  const digest = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? '')?.[1]?.toLowerCase()
  if (digest && digest !== sha256)
    throw new LatestError('invalid', 'GitHub digest and SHA2-256SUMS differ')

  return {
    version: release.tag_name,
    asset: o.assetName,
    url: asset.browser_download_url,
    sha256,
    size: asset.size,
  }
}
