/**
 * The `veroclip-media:` protocol: streams files from inside the projects root to our
 * renderers (the editor preview, the face-analysis page), with HTTP Range support so
 * `<video>` can seek and the analysis page can read just the bytes it needs.
 *
 *   veroclip-media://project/<projectId>/<path inside the project folder>
 *   e.g. veroclip-media://project/20261108-31bd7e7d7f/media/preview.mp4
 *
 * Only files inside the projects root are served: `..`, absolute paths, drive letters,
 * backslashes and encoded separators are rejected, and the real path (after resolving
 * symlinks) must still be inside the root.
 *
 * The scheme itself must be registered as privileged before `app` is ready
 * ({@link MEDIA_SCHEME_PRIVILEGES}); `registerMediaProtocol` installs the handler after.
 */
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'

export const MEDIA_SCHEME = 'veroclip-media'
export const MEDIA_PROJECT_HOST = 'project'

/**
 * Privileges for `protocol.registerSchemesAsPrivileged` (which Electron allows only
 * once, so the app's single call includes this entry). `corsEnabled` lets pages served
 * from another scheme (`veroclip-app:`, or `file:` in development) `fetch()` media.
 */
export const MEDIA_SCHEME_PRIVILEGES = {
  scheme: MEDIA_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    stream: true,
    corsEnabled: true,
  },
} as const

const PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/
/** One path segment: no separators, no drive letters or streams (`:`), no control characters. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const BAD_SEGMENT = /[\\/:*?"<>|\u0000-\u001f]/

/** The URL of a file inside a project folder. */
export function mediaUrl(projectId: string, relativePath: string): string {
  const segments = relativePath
    .split(/[\\/]+/)
    .filter(Boolean)
    .map(encodeURIComponent)
  return `${MEDIA_SCHEME}://${MEDIA_PROJECT_HOST}/${encodeURIComponent(projectId)}/${segments.join('/')}`
}

/**
 * Resolves a media URL to an absolute file path inside `projectsRoot`, or null when the
 * URL is malformed or points outside. Pure (no file system), so it's tested with both
 * POSIX and Windows path rules.
 */
export function resolveMediaPath(
  projectsRoot: string,
  rawUrl: string,
  p: path.PlatformPath = path,
): string | null {
  // URL parsing would silently resolve dot segments; refuse them outright.
  if (/(^|\/)(\.|%2e){1,2}(\/|\?|#|$)/i.test(rawUrl)) return null
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (url.protocol !== `${MEDIA_SCHEME}:` || url.hostname !== MEDIA_PROJECT_HOST) return null
  if (url.username || url.password || url.port) return null
  // Split the raw (still encoded) path so an encoded `%2F` can't smuggle in a separator.
  const rawSegments = url.pathname.split('/').slice(1)
  if (rawSegments.length < 2) return null
  const segments: string[] = []
  for (const raw of rawSegments) {
    let seg: string
    try {
      seg = decodeURIComponent(raw)
    } catch {
      return null
    }
    if (seg === '' || seg === '.' || seg === '..' || BAD_SEGMENT.test(seg)) return null
    // Windows ignores trailing dots and spaces ("media. " is "media").
    if (/[. ]$/.test(seg)) return null
    segments.push(seg)
  }
  const [projectId, ...rest] = segments
  if (!projectId || !PROJECT_ID.test(projectId) || rest.length === 0) return null
  const root = p.resolve(projectsRoot)
  const file = p.resolve(root, projectId, ...rest)
  return isInside(root, file, p) ? file : null
}

/** True when `child` is strictly inside `parent` (both absolute). */
export function isInside(parent: string, child: string, p: path.PlatformPath = path): boolean {
  const rel = p.relative(parent, child)
  return rel !== '' && !rel.startsWith('..') && !p.isAbsolute(rel)
}

export type ByteRange = { start: number; end: number }

/**
 * Parses an HTTP `Range` header for a file of `size` bytes. Returns the inclusive byte
 * span, `null` when there's no usable header (serve the whole file), or
 * `'unsatisfiable'` (answer 416). Only single ranges are supported; a multi-range
 * request is answered with the whole file, which HTTP allows.
 */
export function parseRange(
  header: string | null | undefined,
  size: number,
): ByteRange | null | 'unsatisfiable' {
  if (!header) return null
  const m = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header)
  if (!m) return null
  const [, a, b] = m
  if (a === '' && b === '') return null
  if (size === 0) return 'unsatisfiable'
  if (a === '') {
    // Suffix range: the last N bytes.
    const n = Number(b)
    if (n === 0) return 'unsatisfiable'
    return { start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(a)
  if (start >= size) return 'unsatisfiable'
  const end = b === '' ? size - 1 : Math.min(Number(b), size - 1)
  if (end < start) return 'unsatisfiable'
  return { start, end }
}

const CONTENT_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json',
  '.ass': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
}

export function contentTypeFor(file: string): string {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

const BASE_HEADERS = {
  'Accept-Ranges': 'bytes',
  // Our own pages live on other schemes (veroclip-app:, file: in development).
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
  'Cache-Control': 'no-cache',
  'X-Content-Type-Options': 'nosniff',
}

function plain(status: number): Response {
  return new Response(null, { status, headers: BASE_HEADERS })
}

/**
 * Answers one request. Separate from Electron so it can be tested with plain
 * `Request` objects.
 */
export async function serveMedia(projectsRoot: string, request: Request): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...BASE_HEADERS,
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range',
      },
    })
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405)
  const file = resolveMediaPath(projectsRoot, request.url)
  if (!file) return plain(404)
  let real: string
  let size: number
  try {
    const rootReal = await fs.promises.realpath(projectsRoot)
    real = await fs.promises.realpath(file)
    if (!isInside(rootReal, real)) return plain(404)
    const st = await fs.promises.stat(real)
    if (!st.isFile()) return plain(404)
    size = st.size
  } catch {
    return plain(404)
  }
  const range = parseRange(request.headers.get('range'), size)
  if (range === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: { ...BASE_HEADERS, 'Content-Range': `bytes */${size}` },
    })
  }
  const span = range ?? { start: 0, end: size - 1 }
  const length = size === 0 ? 0 : span.end - span.start + 1
  const headers: Record<string, string> = {
    ...BASE_HEADERS,
    'Content-Type': contentTypeFor(real),
    'Content-Length': String(length),
  }
  if (range) headers['Content-Range'] = `bytes ${span.start}-${span.end}/${size}`
  const status = range ? 206 : 200
  if (request.method === 'HEAD' || length === 0) return new Response(null, { status, headers })
  const stream = fs.createReadStream(real, { start: span.start, end: span.end })
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, headers })
}

/** Installs the handler (after `app` is ready). The scheme must already be privileged. */
export async function registerMediaProtocol(projectsRoot: string): Promise<void> {
  const { protocol } = await import('electron')
  if (protocol.isProtocolHandled(MEDIA_SCHEME)) return
  protocol.handle(MEDIA_SCHEME, (request) => serveMedia(projectsRoot, request))
}
