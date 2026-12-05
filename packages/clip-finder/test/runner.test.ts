import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ClipFinderError } from '../src/errors'
import { createLanguageModel, normalizeConfig, resolveBaseUrl } from '../src/providers'
import { createDirectRunner, DEFAULT_CHUNK_TOKENS, hasLongCalls } from '../src/runner'
import { json, makeLines, scriptedModel } from './helpers'

describe('config validation', () => {
  it('requires a key for cloud providers', () => {
    for (const provider of ['openai', 'anthropic', 'google', 'openrouter'] as const) {
      expect(() => createDirectRunner({ provider, model: 'x' })).toThrow(
        expect.objectContaining({ kind: 'missing-key' }),
      )
    }
  })

  it('never falls back to API keys or base URLs from the environment', () => {
    const saved = { key: process.env.OPENAI_API_KEY, url: process.env.OPENAI_BASE_URL }
    process.env.OPENAI_API_KEY = 'sk-from-env-should-not-be-used'
    process.env.OPENAI_BASE_URL = 'https://evil.example.com/v1'
    try {
      expect(() => createDirectRunner({ provider: 'openai', model: 'gpt-x' })).toThrow(
        ClipFinderError,
      )
      expect(normalizeConfig({ provider: 'openai', model: 'gpt-x', apiKey: 'k' }).baseUrl).toBe(
        'https://api.openai.com/v1',
      )
    } finally {
      process.env.OPENAI_API_KEY = saved.key
      process.env.OPENAI_BASE_URL = saved.url
      if (saved.key === undefined) delete process.env.OPENAI_API_KEY
      if (saved.url === undefined) delete process.env.OPENAI_BASE_URL
    }
  })

  it('needs a valid base URL for custom endpoints and a model ID', () => {
    expect(() => createDirectRunner({ provider: 'openai-compatible', model: 'x' })).toThrow(
      expect.objectContaining({ kind: 'invalid-config' }),
    )
    expect(() =>
      createDirectRunner({ provider: 'openai-compatible', model: 'x', baseUrl: 'ftp://nope' }),
    ).toThrow(expect.objectContaining({ kind: 'invalid-config' }))
    expect(() => createDirectRunner({ provider: 'ollama', model: '  ' })).toThrow(
      expect.objectContaining({ kind: 'invalid-config' }),
    )
  })

  it('lets Ollama run without a key, on localhost by default', () => {
    const runner = createDirectRunner({ provider: 'ollama', model: 'qwen3.5:4b' })
    expect(runner.info).toEqual({ provider: 'ollama', model: 'qwen3.5:4b', promptVersion: 'v1' })
    expect(resolveBaseUrl({ provider: 'ollama' })).toBe('http://localhost:11434/v1')
    expect(resolveBaseUrl({ provider: 'ollama', baseUrl: 'http://10.0.0.5:11434/v1/' })).toBe(
      'http://10.0.0.5:11434/v1',
    )
  })

  it('builds a model for every provider', () => {
    for (const provider of ['openai', 'anthropic', 'google', 'openrouter', 'ollama'] as const) {
      const model = createLanguageModel({ provider, model: 'm', apiKey: 'k' })
      expect(typeof model).toBe('object')
    }
    const custom = createLanguageModel({
      provider: 'openai-compatible',
      model: 'm',
      baseUrl: 'http://localhost:1234/v1',
    })
    expect(typeof custom).toBe('object')
  })

  it('treats local models as slow: long calls, given to a custom fetch when one is passed', async () => {
    expect(hasLongCalls('ollama')).toBe(true)
    expect(hasLongCalls('openai-compatible')).toBe(true)
    for (const provider of ['openai', 'anthropic', 'google', 'openrouter'] as const) {
      expect(hasLongCalls(provider)).toBe(false)
    }
    const seen: string[] = []
    const runner = createDirectRunner(
      { provider: 'ollama', model: 'qwen3.5:4b', baseUrl: 'http://127.0.0.1:9/v1' },
      {
        retry: { maxAttempts: 1 },
        fetch: async (input) => {
          seen.push(String(input instanceof Request ? input.url : input))
          return new Response(
            JSON.stringify({
              id: 'x',
              object: 'chat.completion',
              created: 0,
              model: 'm',
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: json({ clips: [] }) },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        },
      },
    )
    await runner.find({ lines: makeLines(5), language: 'en' })
    expect(seen).toEqual(['http://127.0.0.1:9/v1/chat/completions'])
  })

  it('uses small windows for Ollama', () => {
    expect(DEFAULT_CHUNK_TOKENS.ollama).toBeLessThan(4096)
    expect(DEFAULT_CHUNK_TOKENS.openai).toBeGreaterThan(20_000)
  })
})

describe('direct runner with an injected model', () => {
  it('runs the finder and reports who ran it', async () => {
    const model = scriptedModel(() =>
      json({
        clips: [
          {
            startLine: 1,
            endLine: 6,
            score: 81,
            title: 'T',
            hook: 'H',
            reason: 'R',
            keywords: [],
          },
        ],
      }),
    )
    const runner = createDirectRunner(
      { provider: 'anthropic', model: 'claude-x' },
      { languageModel: model, promptVersion: 'v1' },
    )
    const result = await runner.find({ lines: makeLines(30), language: 'en' })
    expect(runner.info.provider).toBe('anthropic')
    expect(result.clips).toHaveLength(1)
  })
})

// ─── Real HTTP, against a local fake server (offline) ───────────────────────────

describe('provider errors over HTTP', () => {
  let server: Server
  let base = ''
  let handler: (path: string) => { status: number; body: string; headers?: Record<string, string> }
  let hits = 0

  beforeAll(async () => {
    server = createServer((req, res) => {
      hits++
      const r = handler(req.url ?? '')
      res.writeHead(r.status, { 'content-type': 'application/json', ...r.headers })
      res.end(r.body)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  })
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))
  afterEach(() => {
    hits = 0
  })

  const request = { lines: makeLines(20), language: 'en' }
  const fast = { retry: { sleep: async () => {}, maxAttempts: 3 } }

  it('maps 401 to key-rejected without retrying and without leaking the key', async () => {
    handler = () => ({
      status: 401,
      body: '{"error":{"message":"Incorrect API key provided: sk-test-12345678"}}',
    })
    const runner = createDirectRunner(
      { provider: 'openai', model: 'gpt-x', apiKey: 'sk-test-12345678', baseUrl: base },
      fast,
    )
    const error = await runner.find(request).catch((e) => e)
    expect(error).toMatchObject({ kind: 'key-rejected', status: 401 })
    expect(JSON.stringify([error.message, error.detail])).not.toContain('sk-test-12345678')
    expect(hits).toBe(1)
  })

  it('maps Ollama "model not found"', async () => {
    handler = () => ({
      status: 404,
      body: '{"error":{"message":"model \\"llama9\\" not found, try pulling it first"}}',
    })
    const runner = createDirectRunner({ provider: 'ollama', model: 'llama9', baseUrl: base }, fast)
    await expect(runner.find(request)).rejects.toMatchObject({ kind: 'model-not-found' })
  })

  it('retries 429 then succeeds', async () => {
    let n = 0
    handler = () => {
      n++
      if (n === 1)
        return {
          status: 429,
          body: '{"error":{"message":"slow down"}}',
          headers: { 'retry-after': '0' },
        }
      return {
        status: 200,
        body: JSON.stringify({
          id: 'x',
          object: 'chat.completion',
          created: 0,
          model: 'm',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: json({ clips: [] }) },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
      }
    }
    const runner = createDirectRunner({ provider: 'ollama', model: 'm', baseUrl: base }, fast)
    const result = await runner.find(request)
    expect(result.clips).toEqual([])
    expect(result.usage.inputTokens).toBe(10)
    expect(hits).toBe(2)
  })

  it('flags a base URL that answers with a web page instead of an AI API', async () => {
    handler = () => ({
      status: 200,
      body: '<html>Welcome</html>',
      headers: { 'content-type': 'text/html' },
    })
    const runner = createDirectRunner({ provider: 'ollama', model: 'm', baseUrl: base }, fast)
    await expect(runner.find(request)).rejects.toMatchObject({ kind: 'invalid-config' })
  })

  it('reports Ollama not running when nothing listens on the port', async () => {
    // Grab a free port, then close it so the connection is refused.
    const probe = createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
    const port = (probe.address() as AddressInfo).port
    await new Promise<void>((resolve) => probe.close(() => resolve()))
    const runner = createDirectRunner(
      { provider: 'ollama', model: 'm', baseUrl: `http://127.0.0.1:${port}/v1` },
      { retry: { maxAttempts: 1 } },
    )
    await expect(runner.find(request)).rejects.toMatchObject({ kind: 'ollama-not-running' })
  })
})

describe('reasoning effort over HTTP', () => {
  let server: Server
  let base = ''
  const bodies: Record<string, unknown>[] = []

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = ''
      req.on('data', (chunk) => {
        raw += chunk
      })
      req.on('end', () => {
        bodies.push(JSON.parse(raw))
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            id: 'x',
            object: 'chat.completion',
            created: 0,
            model: 'm',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: json({ clips: [] }) },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
        )
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  })
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))
  afterEach(() => {
    bodies.length = 0
  })

  const request = { lines: makeLines(20), language: 'en' }

  it('turns thinking off for Ollama by default (Qwen 3.5 otherwise thinks for minutes)', async () => {
    const runner = createDirectRunner({ provider: 'ollama', model: 'qwen3.5:4b', baseUrl: base })
    await runner.find(request)
    expect(bodies.length).toBeGreaterThan(0)
    for (const body of bodies) expect(body.reasoning_effort).toBe('none')
  })

  it("leaves other providers on the provider's default", async () => {
    const runner = createDirectRunner({
      provider: 'openrouter',
      model: 'm',
      apiKey: 'k',
      baseUrl: base,
    })
    await runner.find(request)
    expect(bodies.length).toBeGreaterThan(0)
    for (const body of bodies) expect(body).not.toHaveProperty('reasoning_effort')
  })

  it('lets the caller choose a reasoning effort for Ollama', async () => {
    const runner = createDirectRunner(
      { provider: 'ollama', model: 'qwen3.5:4b', baseUrl: base },
      { reasoning: 'low' },
    )
    await runner.find(request)
    for (const body of bodies) expect(body.reasoning_effort).toBe('low')
  })
})
