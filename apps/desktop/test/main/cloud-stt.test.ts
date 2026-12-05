import { describe, expect, it } from 'vitest'
import { CloudSttClient, CloudSttError } from '../../src/main/transcription/cloud/client'
import {
  availableAt,
  isFreePlan,
  parseDuration,
  parseQuotaHeaders,
  QuotaTracker,
  waitFor,
} from '../../src/main/transcription/cloud/quota'
import {
  clampWordsToSpeech,
  hasRepetitionLoop,
  mergeRegions,
  speechSecondsIn,
  tooFewWords,
  toSourceWords,
} from '../../src/main/transcription/cloud/words'

const headers = (h: Record<string, string>) => new Headers(h)

describe('quota headers', () => {
  it('parses the reset durations Groq sends', () => {
    expect(parseDuration('7.5s')).toBe(7.5)
    expect(parseDuration('2m30.5s')).toBe(150.5)
    expect(parseDuration('1m26.4s')).toBeCloseTo(86.4)
    expect(parseDuration('1h2m3s')).toBe(3723)
    expect(parseDuration('120ms')).toBeCloseTo(0.12)
    expect(parseDuration('42')).toBe(42)
    expect(parseDuration('soon')).toBeNull()
    expect(parseDuration('')).toBeNull()
    expect(parseDuration(null)).toBeNull()
  })

  it('reads the headers seen on 2026-11-10', () => {
    const q = parseQuotaHeaders(
      headers({
        'x-ratelimit-limit-audio-seconds': '7200',
        'x-ratelimit-remaining-audio-seconds': '7185',
        'x-ratelimit-reset-audio-seconds': '7.5s',
        'x-ratelimit-limit-requests': '2000',
        'x-ratelimit-remaining-requests': '1999',
        'x-ratelimit-reset-requests': '43.2s',
      }),
    )
    expect(q).toEqual({
      limitAudioSec: 7200,
      remainingAudioSec: 7185,
      resetAudioSec: 7.5,
      limitRequests: 2000,
      remainingRequests: 1999,
      resetRequestsSec: 43.2,
      retryAfterSec: null,
    })
    expect(isFreePlan(q.limitAudioSec)).toBe(true)
    expect(isFreePlan(400_000)).toBe(false)
    expect(isFreePlan(null)).toBeNull()
  })

  it('tolerates missing headers', () => {
    const q = parseQuotaHeaders(headers({}))
    expect(q.limitAudioSec).toBeNull()
    expect(q.remainingAudioSec).toBeNull()
  })
})

describe('allowance', () => {
  const snap = { limitAudioSec: 7200, remainingAudioSec: 3600, at: 0 }

  it('refills at limit/3600 per second, up to the limit', () => {
    expect(availableAt(snap, 0)).toBe(3600)
    expect(availableAt(snap, 10_000)).toBe(3620)
    expect(availableAt(snap, 10 * 3600_000)).toBe(7200)
  })

  it('computes the wait for a request that does not fit yet', () => {
    expect(waitFor(snap, 600, 0)).toBe(0)
    // 5400 s more than is left: 2700 s at 2 audio-s per second.
    expect(waitFor({ ...snap, remainingAudioSec: 0 }, 5400, 0)).toBe(2700)
  })

  it('reserves in-flight requests and takes the headers as truth', () => {
    let t = 0
    const q = new QuotaTracker(null, () => t)
    expect(q.waitBeforeSending(600)).toBe(0) // unknown: just try
    q.reserve(600)
    q.settle(
      600,
      parseQuotaHeaders(
        headers({
          'x-ratelimit-limit-audio-seconds': '7200',
          'x-ratelimit-remaining-audio-seconds': '300',
        }),
      ),
      true,
    )
    expect(q.limit).toBe(7200)
    expect(q.waitBeforeSending(600)).toBe(150)
    t = 150_000
    expect(q.waitBeforeSending(600)).toBeCloseTo(0)
    q.reserve(600)
    expect(q.current()!.remainingAudioSec).toBeCloseTo(0)
  })

  it('bills at least 10 seconds per request', () => {
    const q = new QuotaTracker({ limitAudioSec: 7200, remainingAudioSec: 5, at: 0 }, () => 0)
    expect(q.waitBeforeSending(1)).toBe(2.5)
  })
})

function fakeFetch(respond: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init?: RequestInit }[] = []
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    return respond(url, init)
  }) as typeof fetch
  return { f, calls }
}

const client = (f: typeof fetch) =>
  new CloudSttClient({
    baseUrl: 'https://api.example/openai/v1/',
    model: 'm',
    apiKey: 'k-123',
    fetch: f,
  })

const audio = {
  audio: new Uint8Array([1, 2, 3]),
  filename: 'w.m4a',
  mime: 'audio/mp4',
  language: 'pt',
}

describe('CloudSttClient', () => {
  it('sends an OpenAI-style multipart request and maps the words', async () => {
    const { f, calls } = fakeFetch(
      () =>
        new Response(
          JSON.stringify({
            text: 'Não é',
            duration: 15,
            words: [
              { word: ' Não', start: 0.72, end: 0.74 },
              { word: 'é', start: 0.74, end: 0.86 },
            ],
            segments: [],
          }),
          {
            headers: {
              'x-ratelimit-limit-audio-seconds': '7200',
              'x-ratelimit-remaining-audio-seconds': '7185',
            },
          },
        ),
    )
    const r = await client(f).transcribe(audio)
    expect(calls[0]!.url).toBe('https://api.example/openai/v1/audio/transcriptions')
    const init = calls[0]!.init!
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer k-123')
    const form = init.body as FormData
    // With `file` after `model`, Groq leaves out the audio allowance headers (2026-11-11).
    expect([...form.keys()][0]).toBe('file')
    expect(form.get('model')).toBe('m')
    expect(form.get('response_format')).toBe('verbose_json')
    expect(form.getAll('timestamp_granularities[]')).toEqual(['word'])
    expect(form.get('language')).toBe('pt')
    expect((form.get('file') as File).name).toBe('w.m4a')
    expect(r.words).toEqual([
      { text: 'Não', start: 0.72, end: 0.74 },
      { text: 'é', start: 0.74, end: 0.86 },
    ])
    expect(r.duration).toBe(15)
    expect(r.quota.remainingAudioSec).toBe(7185)
  })

  it.each([
    [401, {}, 'unauthorized'],
    [403, {}, 'unauthorized'],
    [413, {}, 'too-large'],
    [429, { 'retry-after': '120' }, 'rate-limited'],
    [498, {}, 'server'],
    [503, {}, 'server'],
    [400, {}, 'bad-request'],
  ] as const)('maps HTTP %i to %s', async (status, h, code) => {
    const { f } = fakeFetch(() => new Response('{"error":{"message":"x"}}', { status, headers: h }))
    const err = await client(f)
      .transcribe(audio)
      .catch((e) => e)
    expect(err).toBeInstanceOf(CloudSttError)
    expect(err.code).toBe(code)
    if (status === 429) expect(err.retryAfterSec).toBe(120)
  })

  it('recognizes the spend cap', async () => {
    const { f } = fakeFetch(
      () =>
        new Response(
          JSON.stringify({ error: { message: 'blocked', code: 'blocked_api_access' } }),
          {
            status: 400,
          },
        ),
    )
    const err = await client(f)
      .transcribe(audio)
      .catch((e) => e)
    expect(err.code).toBe('spend-cap')
  })

  it('rejects a response without word timings', async () => {
    const { f } = fakeFetch(() => new Response(JSON.stringify({ text: 'hi' })))
    const err = await client(f)
      .transcribe(audio)
      .catch((e) => e)
    expect(err.code).toBe('bad-response')
  })

  it('tells a network failure from a cancel', async () => {
    const { f } = fakeFetch(() => {
      throw new TypeError('fetch failed')
    })
    expect(
      (
        await client(f)
          .transcribe(audio)
          .catch((e) => e)
      ).code,
    ).toBe('network')
    const ac = new AbortController()
    ac.abort()
    const { f: f2 } = fakeFetch((_u, init) => {
      if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError')
      return new Response('{}')
    })
    expect(
      (
        await client(f2)
          .transcribe({ ...audio, signal: ac.signal })
          .catch((e) => e)
      ).code,
    ).toBe('cancelled')
  })

  it('checks a key against /models', async () => {
    const { f, calls } = fakeFetch(() => new Response('{"data":[]}'))
    await client(f).checkKey()
    expect(calls[0]!.url).toBe('https://api.example/openai/v1/models')
    const { f: bad } = fakeFetch(() => new Response('{}', { status: 401 }))
    expect(
      (
        await client(bad)
          .checkKey()
          .catch((e) => e)
      ).code,
    ).toBe('unauthorized')
  })
})

describe('word cleanup', () => {
  it('shifts window words to source seconds, drops empty ones, and never reorders them', () => {
    // Real Groq output (2026-11-11): "olhar" starts before "gente" ends… and before it starts.
    expect(
      toSourceWords(
        [
          { text: 'pra', start: 187.24, end: 187.46 },
          { text: 'gente', start: 187.46, end: 187.8 },
          { text: ' ', start: 187.8, end: 187.9 },
          { text: 'olhar', start: 187.3, end: 188.24 },
        ],
        600,
      ),
    ).toEqual([
      { text: 'pra', start: 787.24, end: 787.46 },
      { text: 'gente', start: 787.46, end: 787.8 },
      { text: 'olhar', start: 787.46, end: 788.24 },
    ])
  })

  it('merges close regions', () => {
    expect(
      mergeRegions(
        [
          [0, 1],
          [1.2, 2],
          [3, 4],
        ],
        0.3,
      ),
    ).toEqual([
      [0, 2],
      [3, 4],
    ])
  })

  it('clamps a word stretched over a pause to the region it overlaps most', () => {
    // "é[2.56-4.38]" from the 2026-11-10 test: speech until 2.9, then from 4.2.
    const regions: [number, number][] = [
      [1, 2.9],
      [4.2, 6],
    ]
    const [w] = clampWordsToSpeech([{ text: 'é', start: 2.56, end: 4.38 }], regions, 0.08)
    expect(w).toEqual({ text: 'é', start: 2.56, end: 2.98 })
    // A word that starts early, in the silence before a region.
    const [v] = clampWordsToSpeech([{ text: 'muito', start: 3.0, end: 4.98 }], regions, 0.08)
    expect(v).toEqual({ text: 'muito', start: 4.12, end: 4.98 })
    // No region at all: kept.
    const [u] = clampWordsToSpeech([{ text: 'x', start: 10, end: 10.5 }], regions, 0.08)
    expect(u).toEqual({ text: 'x', start: 10, end: 10.5 })
  })

  it('keeps starts in order after clamping', () => {
    const regions: [number, number][] = [
      [1, 2],
      [3, 5],
    ]
    const out = clampWordsToSpeech(
      [
        { text: 'a', start: 1.5, end: 4.5 }, // mostly in the second region: moves to 2.92
        { text: 'b', start: 2.5, end: 3.2 },
      ],
      regions,
      0.08,
    )
    expect(out.map((w) => w.text)).toEqual(['a', 'b'])
    expect(out[1]!.start).toBeGreaterThanOrEqual(out[0]!.start)
  })

  it('finds repetition loops but not normal repetition', () => {
    const words = (s: string) => s.split(' ').map((text, i) => ({ text, start: i, end: i + 0.5 }))
    expect(
      hasRepetitionLoop(words('Não é uma ideia tão nova. E aí E aí E aí E aí E aí E aí E aí')),
    ).toBe(true)
    expect(hasRepetitionLoop(words('não não não não, é isso mesmo, né? né.'))).toBe(false)
    expect(
      hasRepetitionLoop(
        words(
          'obrigado obrigado obrigado obrigado obrigado obrigado obrigado obrigado obrigado obrigado',
        ),
      ),
    ).toBe(true)
  })

  it('flags windows with far too few words for their speech', () => {
    expect(tooFewWords(28, 250)).toBe(true)
    expect(tooFewWords(679, 250)).toBe(false)
    expect(tooFewWords(3, 10)).toBe(false)
    expect(
      speechSecondsIn(
        [
          [0, 10],
          [20, 30],
        ],
        5,
        25,
      ),
    ).toBe(10)
  })
})
