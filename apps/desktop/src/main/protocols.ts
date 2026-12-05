/**
 * Custom schemes. Electron allows `registerSchemesAsPrivileged` only once, before
 * `ready`, so every scheme is registered here.
 *
 * - `veroclip-app://renderer/…` serves the built renderer. Packaged builds turn off the
 *   `grantFileProtocolExtraPrivileges` fuse (v0.md §3), so the UI is not loaded from
 *   file:// (Electron security guideline: "prefer custom protocols").
 * - `veroclip-media://project/<id>/…` serves project media (preview copy, thumbnails)
 *   with Range support; see media-protocol.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { protocol } from 'electron'

export const APP_SCHEME = 'veroclip-app'
export const APP_ORIGIN = `${APP_SCHEME}://renderer`
export const MEDIA_SCHEME = 'veroclip-media'

export function registerPrivilegedSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true },
    },
    {
      // corsEnabled: the analysis page fetches media from the app scheme (mp4box over Range).
      scheme: MEDIA_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        corsEnabled: true,
      },
    },
  ])
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
}

export function mimeType(file: string): string {
  return MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

/**
 * Resolves a request path inside `root`, or null if it would escape it. Pure, so it
 * can be tested with both POSIX and Windows path rules.
 */
export function resolveInside(
  root: string,
  requestPath: string,
  p: path.PlatformPath = path,
): string | null {
  let rel: string
  try {
    rel = decodeURIComponent(requestPath)
  } catch {
    return null
  }
  if (rel.includes('\0')) return null
  rel = rel.replace(/^\/+/, '') || 'index.html'
  const resolved = p.resolve(root, rel)
  const base = p.resolve(root)
  return resolved === base || resolved.startsWith(base + p.sep) ? resolved : null
}

/** Serves the built renderer (out/renderer, inside app.asar when packaged). */
export function handleAppProtocol(rendererDir: string): void {
  protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url)
    if (url.host !== 'renderer') return new Response('Not found', { status: 404 })
    const file = resolveInside(rendererDir, url.pathname)
    if (!file) return new Response('Forbidden', { status: 403 })
    try {
      const data = await fs.promises.readFile(file)
      return new Response(new Uint8Array(data), { headers: { 'content-type': mimeType(file) } })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
}
