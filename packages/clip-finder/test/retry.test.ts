import { APICallError } from 'ai'
import { describe, expect, it } from 'vitest'
import { ClipFinderError } from '../src/errors'
import { withRetries } from '../src/retry'

const ctx = { provider: 'openai' }

function httpError(statusCode: number, headers: Record<string, string> = {}) {
  return new APICallError({
    message: `HTTP ${statusCode}`,
    url: 'https://api.example.com',
    requestBodyValues: {},
    statusCode,
    responseHeaders: headers,
  })
}

function recorder() {
  const delays: number[] = []
  return {
    delays,
    sleep: async (ms: number) => {
      delays.push(ms)
    },
  }
}

describe('withRetries', () => {
  it('retries 429 and 5xx with exponential backoff, then succeeds', async () => {
    const { delays, sleep } = recorder()
    let calls = 0
    const result = await withRetries(
      async () => {
        calls++
        if (calls === 1) throw httpError(429)
        if (calls === 2) throw httpError(503)
        return 'ok'
      },
      ctx,
      { sleep, random: () => 0.5, baseDelayMs: 1000 },
    )
    expect(result).toBe('ok')
    expect(calls).toBe(3)
    expect(delays).toEqual([1000, 2000])
  })

  it('does not retry a rejected key', async () => {
    const { delays, sleep } = recorder()
    let calls = 0
    await expect(
      withRetries(
        async () => {
          calls++
          throw httpError(401)
        },
        ctx,
        { sleep },
      ),
    ).rejects.toMatchObject({ kind: 'key-rejected' })
    expect(calls).toBe(1)
    expect(delays).toEqual([])
  })

  it('gives up after maxAttempts with the last error', async () => {
    const { delays, sleep } = recorder()
    await expect(
      withRetries(
        async () => {
          throw httpError(500)
        },
        ctx,
        { sleep, maxAttempts: 3, random: () => 0.5, maxDelayMs: 1500 },
      ),
    ).rejects.toMatchObject({ kind: 'server-error' })
    expect(delays).toEqual([1000, 1500])
  })

  it('honours retry-after, and fails fast when it is far away', async () => {
    const { delays, sleep } = recorder()
    let calls = 0
    await withRetries(
      async () => {
        if (calls++ === 0) throw httpError(429, { 'retry-after': '5' })
        return 'ok'
      },
      ctx,
      { sleep, random: () => 0.5 },
    )
    expect(delays).toEqual([5000])

    await expect(
      withRetries(
        async () => {
          throw httpError(429, { 'retry-after': '3600' })
        },
        ctx,
        { sleep },
      ),
    ).rejects.toMatchObject({ kind: 'rate-limited', retryAfterMs: 3_600_000 })
  })

  it('times out each attempt and retries timeouts', async () => {
    const { delays, sleep } = recorder()
    let calls = 0
    await expect(
      withRetries(
        (signal) =>
          new Promise((_, reject) => {
            calls++
            signal.addEventListener('abort', () =>
              reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
            )
          }),
        ctx,
        { sleep, timeoutMs: 20, maxAttempts: 2 },
      ),
    ).rejects.toMatchObject({ kind: 'timeout' })
    expect(calls).toBe(2)
    expect(delays).toHaveLength(1)
  })

  it("doesn't retry a timeout when asked not to (local models), but still retries other errors", async () => {
    const { sleep } = recorder()
    let calls = 0
    await expect(
      withRetries(
        (signal) =>
          new Promise((_, reject) => {
            calls++
            signal.addEventListener('abort', () =>
              reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
            )
          }),
        ctx,
        { sleep, timeoutMs: 20, maxAttempts: 4, retryTimeouts: false },
      ),
    ).rejects.toMatchObject({ kind: 'timeout' })
    expect(calls).toBe(1)

    let n = 0
    const value = await withRetries(
      async () => {
        n++
        if (n === 1) throw httpError(503)
        return 'ok'
      },
      ctx,
      { sleep, maxAttempts: 4, retryTimeouts: false },
    )
    expect(value).toBe('ok')
    expect(n).toBe(2)
  })

  it('stops at once when the caller cancels', async () => {
    const controller = new AbortController()
    const promise = withRetries(
      (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          )
          setTimeout(() => controller.abort(), 5)
        }),
      { ...ctx, signal: controller.signal },
      { timeoutMs: 10_000 },
    )
    await expect(promise).rejects.toBeInstanceOf(ClipFinderError)
    await expect(promise).rejects.toMatchObject({ kind: 'cancelled' })
  })

  it('does not start when already cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    let calls = 0
    await expect(
      withRetries(
        async () => {
          calls++
          return 1
        },
        { ...ctx, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ kind: 'cancelled' })
    expect(calls).toBe(0)
  })

  it('cancels during a backoff wait (default sleep)', async () => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 20)
    const started = Date.now()
    await expect(
      withRetries(
        async () => {
          throw httpError(503)
        },
        { ...ctx, signal: controller.signal },
        { baseDelayMs: 10_000 },
      ),
    ).rejects.toMatchObject({ kind: 'cancelled' })
    expect(Date.now() - started).toBeLessThan(2000)
  })
})
