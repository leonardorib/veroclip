import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createLongWaitFetch } from '../../src/main/pipeline/local-ai-fetch'

// A local model that thinks before it answers: the headers come after a pause.
let server: http.Server
let url = ''
// undici checks its timeouts about once a second, so the pause has to be longer than that.
const PAUSE_MS = 2_500

beforeAll(async () => {
  server = http.createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
    }, PAUSE_MS)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`
})
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

describe('long-wait fetch for local AI servers', () => {
  it('waits for slow headers (no 5-minute cut-off like the built-in fetch)', async () => {
    const res = await createLongWaitFetch()(url, { method: 'POST', body: '{}' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  })

  it('uses its own dispatcher: a short headers limit does cut the call', async () => {
    const error = await createLongWaitFetch({ headersTimeoutMs: 100 })(url, {
      method: 'POST',
      body: '{}',
    }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(TypeError)
    expect((error as { cause?: { code?: string } }).cause?.code).toBe('UND_ERR_HEADERS_TIMEOUT')
  })

  it("still stops when the caller's signal aborts (the clip finder's per-call limit)", async () => {
    const error = await createLongWaitFetch()(url, {
      method: 'POST',
      body: '{}',
      signal: AbortSignal.timeout(100),
    }).catch((e: unknown) => e)
    expect((error as Error).name).toMatch(/AbortError|TimeoutError/)
  })
})
