import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DownloadError, downloadFile, partPath } from '../../src/main/downloads/downloader'
import {
  entryFilePath,
  installEntry,
  isInstalled,
  type ManifestEntry,
  ManifestEntrySchema,
} from '../../src/main/downloads/manifest'

const body = randomBytes(256 * 1024 + 123)
const sha = createHash('sha256').update(body).digest('hex')

interface ServerState {
  rangeSupport: boolean
  /** Respond 500 to this many requests first. */
  failFirst: number
  /** Close the connection after sending this many bytes (once). */
  dropAfter: number | null
  /** Serve different bytes. */
  corrupt: boolean
  requests: { range?: string }[]
}

let server: http.Server
let base: string
const state: ServerState = {
  rangeSupport: true,
  failFirst: 0,
  dropAfter: null,
  corrupt: false,
  requests: [],
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    state.requests.push({ range: req.headers.range })
    if (state.failFirst > 0) {
      state.failFirst--
      res.writeHead(500).end('boom')
      return
    }
    if (!req.url?.startsWith('/files/')) {
      res.writeHead(404).end()
      return
    }
    let data = state.corrupt ? Buffer.from(body).fill(7, 0, 10) : body
    let status = 200
    const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' }
    const m = /^bytes=(\d+)-$/.exec(req.headers.range ?? '')
    if (m && state.rangeSupport) {
      const from = Number(m[1])
      if (from >= data.length) {
        res.writeHead(416).end()
        return
      }
      headers['Content-Range'] = `bytes ${from}-${data.length - 1}/${data.length}`
      data = data.subarray(from)
      status = 206
    }
    headers['Content-Length'] = String(data.length)
    res.writeHead(status, headers)
    if (state.dropAfter !== null) {
      const n = state.dropAfter
      state.dropAfter = null
      res.write(data.subarray(0, n), () => res.destroy())
      return
    }
    res.end(data)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise((r) => server.close(r))
})

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-dl João '))
  Object.assign(state, {
    rangeSupport: true,
    failFirst: 0,
    dropAfter: null,
    corrupt: false,
    requests: [],
  })
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const opts = (dest: string) => ({
  url: `${base}/files/model.onnx`,
  dest,
  size: body.length,
  sha256: sha,
  backoffMs: 1,
})

describe('downloadFile', () => {
  it('downloads, verifies and renames into place', async () => {
    const dest = path.join(dir, 'Modelos', 'model.onnx')
    fs.mkdirSync(path.dirname(dest))
    const seen: number[] = []
    await downloadFile({ ...opts(dest), onProgress: (p) => seen.push(p.bytes) })
    expect(fs.readFileSync(dest).equals(body)).toBe(true)
    expect(fs.existsSync(partPath(dest))).toBe(false)
    expect(seen.at(-1)).toBe(body.length)
  })

  it('resumes a partial file with a Range request', async () => {
    const dest = path.join(dir, 'model.onnx')
    fs.writeFileSync(partPath(dest), body.subarray(0, 100_000))
    await downloadFile(opts(dest))
    expect(state.requests[0]!.range).toBe('bytes=100000-')
    expect(fs.readFileSync(dest).equals(body)).toBe(true)
  })

  it('resumes after the connection drops mid-file', async () => {
    const dest = path.join(dir, 'model.onnx')
    state.dropAfter = 50_000
    await downloadFile(opts(dest))
    // The second request resumes from whatever reached the disk (possibly nothing).
    expect(state.requests).toHaveLength(2)
    expect(fs.readFileSync(dest).equals(body)).toBe(true)
  })

  it('starts over when the server ignores Range', async () => {
    const dest = path.join(dir, 'model.onnx')
    state.rangeSupport = false
    fs.writeFileSync(partPath(dest), body.subarray(0, 100_000))
    await downloadFile(opts(dest))
    expect(fs.readFileSync(dest).equals(body)).toBe(true)
  })

  it('verifies an already complete part file without downloading', async () => {
    const dest = path.join(dir, 'model.onnx')
    fs.writeFileSync(partPath(dest), body)
    await downloadFile(opts(dest))
    expect(state.requests).toHaveLength(0)
    expect(fs.existsSync(dest)).toBe(true)
  })

  it('retries server errors with backoff', async () => {
    const dest = path.join(dir, 'model.onnx')
    state.failFirst = 2
    await downloadFile(opts(dest))
    expect(state.requests).toHaveLength(3)
  })

  it('fails with a checksum error and leaves nothing behind', async () => {
    const dest = path.join(dir, 'model.onnx')
    state.corrupt = true
    const err = await downloadFile(opts(dest)).catch((e) => e)
    expect(err).toBeInstanceOf(DownloadError)
    expect(err.code).toBe('checksum')
    expect(state.requests).toHaveLength(2) // one fresh retry
    expect(fs.existsSync(dest)).toBe(false)
    expect(fs.existsSync(partPath(dest))).toBe(false)
  })

  it('does not retry a 404', async () => {
    const err = await downloadFile({
      ...opts(path.join(dir, 'x')),
      url: `${base}/missing`,
    }).catch((e) => e)
    expect(err.code).toBe('http')
    expect(err.status).toBe(404)
    expect(state.requests).toHaveLength(1)
  })

  it('keeps the part file when aborted, for a later resume', async () => {
    const dest = path.join(dir, 'model.onnx')
    const controller = new AbortController()
    let aborted = false
    const err = await downloadFile({
      ...opts(dest),
      signal: controller.signal,
      onProgress: (p) => {
        if (p.bytes > 0 && !aborted) {
          aborted = true
          controller.abort()
        }
      },
    }).catch((e) => e)
    expect(err.code).toBe('aborted')
    expect(fs.existsSync(dest)).toBe(false)
    await downloadFile(opts(dest))
    expect(fs.readFileSync(dest).equals(body)).toBe(true)
  })

  it('rejects a body larger than expected', async () => {
    const err = await downloadFile({ ...opts(path.join(dir, 'm')), size: 1000 }).catch((e) => e)
    expect(err).toBeInstanceOf(DownloadError)
    expect(err.code).toBe('size')
  })
})

describe('manifest entries', () => {
  const entry = (): ManifestEntry => ({
    id: 'test-model',
    baseUrl: `${base}/files/`,
    files: [
      { path: 'model.onnx', size: body.length, sha256: sha },
      { path: 'sub/tokens.onnx', size: body.length, sha256: sha },
    ],
  })

  it('installs every file under <root>/<id>/ and records it', async () => {
    const e = entry()
    expect(await isInstalled(dir, e)).toBe(false)
    let last = 0
    await installEntry(dir, e, { backoffMs: 1, onProgress: (p) => (last = p.bytes) })
    expect(last).toBe(body.length * 2)
    expect(fs.readFileSync(path.join(dir, 'test-model', 'sub', 'tokens.onnx')).equals(body)).toBe(
      true,
    )
    expect(await isInstalled(dir, e)).toBe(true)
    // A second call does nothing.
    const before = state.requests.length
    await installEntry(dir, e)
    expect(state.requests.length).toBe(before)
  })

  it('is not installed when a file changed size or the manifest changed', async () => {
    const e = entry()
    await installEntry(dir, e, { backoffMs: 1 })
    fs.truncateSync(entryFilePath(dir, e, e.files[0]!), 10)
    expect(await isInstalled(dir, e)).toBe(false)
    await installEntry(dir, e, { backoffMs: 1 })
    expect(await isInstalled(dir, e)).toBe(true)
    const changed = { ...e, files: [{ ...e.files[0]!, sha256: 'a'.repeat(64) }] }
    expect(await isInstalled(dir, changed)).toBe(false)
  })

  it('rejects paths that escape the entry folder', () => {
    for (const bad of ['../x', '/etc/x', 'a/../../x', 'C:/x', 'a\\b']) {
      const r = ManifestEntrySchema.safeParse({
        ...entry(),
        files: [{ ...entry().files[0], path: bad }],
      })
      expect(r.success, bad).toBe(false)
    }
  })
})
