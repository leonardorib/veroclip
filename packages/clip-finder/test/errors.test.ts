import { APICallError, RetryError } from 'ai'
import { describe, expect, it } from 'vitest'
import { ClipFinderError, classifyError, parseRetryAfter, redact } from '../src/errors'

const ctx = { provider: 'openai', baseUrl: 'https://api.openai.com/v1' }

function apiError(
  statusCode: number | undefined,
  responseBody = '',
  extra: Partial<ConstructorParameters<typeof APICallError>[0]> = {},
) {
  return new APICallError({
    message: statusCode ? `HTTP ${statusCode}` : 'Cannot connect to API',
    url: 'https://api.openai.com/v1/responses',
    requestBodyValues: { input: 'THE WHOLE TRANSCRIPT' },
    ...(statusCode !== undefined ? { statusCode } : {}),
    responseBody,
    ...extra,
  })
}

describe('classifyError', () => {
  it.each([
    [401, '{"error":{"message":"Incorrect API key provided"}}', 'key-rejected'],
    [403, '{"error":"forbidden"}', 'key-rejected'],
    [
      400,
      '{"error":{"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}',
      'key-rejected',
    ],
    [
      404,
      '{"error":{"message":"The model `gpt-x` does not exist","code":"model_not_found"}}',
      'model-not-found',
    ],
    [404, '{"error":"model \\"llama9\\" not found, try pulling it first"}', 'model-not-found'],
    [400, '{"error":{"message":"foo/bar is not a valid model ID"}}', 'model-not-found'],
    [404, '<html>Not Found</html>', 'invalid-config'],
    [429, '{"error":{"message":"Rate limit reached for requests"}}', 'rate-limited'],
    [
      429,
      '{"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}',
      'quota-exceeded',
    ],
    [402, '{"error":{"message":"Insufficient credits"}}', 'quota-exceeded'],
    [
      400,
      '{"error":{"message":"Your credit balance is too low to access the Anthropic API."}}',
      'quota-exceeded',
    ],
    [
      400,
      '{"error":{"message":"This model\'s maximum context length is 8192 tokens"}}',
      'context-too-long',
    ],
    [408, '', 'timeout'],
    [500, 'oops', 'server-error'],
    [529, '{"type":"error","error":{"type":"overloaded_error"}}', 'server-error'],
    [418, 'teapot', 'unknown'],
    [200, '<html>a web page</html>', 'invalid-config'],
  ])('maps HTTP %i to %s', (status, body, kind) => {
    expect(classifyError(apiError(status, body), ctx).kind).toBe(kind)
  })

  it('reads retry-after on 429', () => {
    const e = classifyError(apiError(429, '', { responseHeaders: { 'Retry-After': '7' } }), ctx)
    expect(e.kind).toBe('rate-limited')
    expect(e.retryAfterMs).toBe(7000)
    expect(e.retryable).toBe(true)
  })

  it('tells "Ollama not running" from other network failures', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), {
      code: 'ECONNREFUSED',
    })
    const local = apiError(undefined, '', {
      url: 'http://localhost:11434/v1/chat/completions',
      cause: refused,
    })
    expect(
      classifyError(local, { provider: 'ollama', baseUrl: 'http://localhost:11434/v1' }).kind,
    ).toBe('ollama-not-running')
    const dns = Object.assign(new Error('getaddrinfo ENOTFOUND api.openai.com'), {
      code: 'ENOTFOUND',
    })
    expect(classifyError(apiError(undefined, '', { cause: dns }), ctx).kind).toBe('network')
    const slow = Object.assign(new Error('timeout'), { code: 'UND_ERR_CONNECT_TIMEOUT' })
    expect(classifyError(apiError(undefined, '', { cause: slow }), ctx).kind).toBe('timeout')
  })

  it('unwraps the AI SDK retry error', () => {
    const retry = new RetryError({
      message: 'failed',
      reason: 'maxRetriesExceeded',
      errors: [apiError(500), apiError(401)],
    })
    expect(classifyError(retry, ctx).kind).toBe('key-rejected')
  })

  it('maps aborts and plain fetch failures', () => {
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' })
    expect(classifyError(abort, ctx).kind).toBe('cancelled')
    expect(classifyError(new TypeError('fetch failed'), ctx).kind).toBe('network')
    expect(classifyError('weird', ctx).kind).toBe('unknown')
  })

  it('passes ClipFinderErrors through', () => {
    const e = new ClipFinderError('timeout', 'x')
    expect(classifyError(e, ctx)).toBe(e)
  })

  it('never keeps the transcript or the key', () => {
    const key = 'sk-proj-SECRETSECRETSECRET1234'
    const e = classifyError(
      apiError(401, `{"error":{"message":"Incorrect API key provided: ${key}"}}`),
      { ...ctx, secrets: [key] },
    )
    expect(e.cause).toBeUndefined()
    const all = JSON.stringify({ message: e.message, detail: e.detail })
    expect(all).not.toContain('TRANSCRIPT')
    expect(all).not.toContain(key)
  })
})

describe('redact', () => {
  it('removes given secrets and key-shaped strings', () => {
    expect(redact('key mykey123456 here', ['mykey123456'])).toBe('key [redacted] here')
    expect(redact('AIzaSyA1234567890abcdefghijk and sk-ant-api03-abcdefghij')).toBe(
      '[redacted] and [redacted]',
    )
  })
})

describe('parseRetryAfter', () => {
  it('reads seconds, milliseconds and HTTP dates', () => {
    expect(parseRetryAfter({ 'retry-after': '2.5' })).toBe(2500)
    expect(parseRetryAfter({ 'retry-after-ms': '300' })).toBe(300)
    const now = Date.parse('2026-11-08T12:00:00Z')
    expect(parseRetryAfter({ 'retry-after': 'Sun, 08 Nov 2026 12:00:10 GMT' }, now)).toBe(10_000)
    expect(parseRetryAfter({})).toBeUndefined()
    expect(parseRetryAfter(undefined)).toBeUndefined()
  })
})
