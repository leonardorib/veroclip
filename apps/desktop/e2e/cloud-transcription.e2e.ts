/**
 * M7 (D-025): cloud transcription through the UI, against a local fake of Groq's API
 * (no real calls). Needs the speech models (VEROCLIP_MODELS_DIR) for voice detection and
 * for Parakeet taking over; skipped without them. Clip finding uses the offline sample
 * runner.
 */
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { type Launched, launchApp, navigate, REPO_ROOT } from './launch'

const MODELS = process.env.VEROCLIP_MODELS_DIR
const FIXTURE = path.join(REPO_ROOT, 'fixtures', 'talk-en-16x9.mp4')
const GOOD_KEY = 'gsk_test_good_key'

test.skip(
  !MODELS || !fs.existsSync(MODELS),
  'set VEROCLIP_MODELS_DIR to a folder with the speech models',
)
test.setTimeout(300_000)

/** Words every 0.4 s over the fixture's ~38 s, in short sentences. */
function fakeWords() {
  const words: { word: string; start: number; end: number }[] = []
  let t = 0.5
  for (let i = 0; t < 37; i++) {
    const last = i % 8 === 7
    words.push({ word: last ? `word${i}.` : `word${i}`, start: t, end: t + 0.3 })
    t += last ? 0.9 : 0.4
  }
  return words
}

interface FakeGroq {
  url: string
  transcriptions: number
  /** Answer transcriptions after the first with this (the first is the key check). */
  afterFirst: 'ok' | 'rate-limited'
  close(): Promise<void>
}

async function startFakeGroq(afterFirst: FakeGroq['afterFirst']): Promise<FakeGroq> {
  const state = { transcriptions: 0 }
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const authorized = req.headers.authorization === `Bearer ${GOOD_KEY}`
      const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers })
        res.end(JSON.stringify(body))
      }
      if (!authorized) return json(401, { error: { message: 'Invalid API Key' } })
      const quota = {
        'x-ratelimit-limit-audio-seconds': '7200',
        'x-ratelimit-remaining-audio-seconds': '7000',
        'x-ratelimit-reset-audio-seconds': '1m40s',
      }
      if (req.method === 'GET' && req.url?.endsWith('/models')) return json(200, { data: [] })
      if (req.method === 'POST' && req.url?.endsWith('/audio/transcriptions')) {
        state.transcriptions++
        if (state.transcriptions > 1 && afterFirst === 'rate-limited') {
          return json(
            429,
            { error: { message: 'Rate limit reached for audio seconds per hour' } },
            { ...quota, 'x-ratelimit-remaining-audio-seconds': '0', 'retry-after': '600' },
          )
        }
        const words = fakeWords()
        return json(
          200,
          { task: 'transcribe', language: 'english', duration: 38, text: '', words, segments: [] },
          quota,
        )
      }
      json(404, { error: { message: 'not found' } })
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}/openai/v1`,
    get transcriptions() {
      return state.transcriptions
    },
    afterFirst,
    close: () => new Promise<void>((r) => server.close(() => r())),
  }
}

async function launch(groq: FakeGroq): Promise<Launched> {
  const app = await launchApp({
    osLocale: 'en-US',
    env: {
      VEROCLIP_MODELS_DIR: MODELS!,
      VEROCLIP_SAMPLE_AI: '1',
      VEROCLIP_E2E_PICK_FILE: FIXTURE,
      VEROCLIP_GROQ_BASE_URL: groq.url,
    },
  })
  const { page } = app
  for (let i = 0; i < 3; i++) await page.getByTestId('first-run-next').click()
  await page.getByTestId('first-run-finish').click()
  return app
}

/** Settings → Transcription: Groq, with a key (checked by the fake before it's saved). */
async function chooseGroq(app: Launched, key: string) {
  const { page } = app
  await navigate(page, '/settings')
  await page.getByTestId('engine-groq').click()
  await page.getByTestId('groq-key-input').fill(key)
  await page.getByRole('button', { name: 'Save key' }).nth(1).click()
}

async function importFixture(app: Launched) {
  const { page } = app
  await navigate(page, '/')
  await page.getByTestId('choose-file').click()
  await expect(page.getByTestId('import-estimate')).toBeVisible()
  await page.getByTestId('video-language').click()
  await page.getByRole('option', { name: 'English' }).click()
  await page.getByTestId('find-clips').click()
  await expect(page.getByTestId('screen-clips')).toBeVisible({ timeout: 240_000 })
}

function readTranscript(dataDir: string) {
  const root = path.join(dataDir, 'Projects')
  const [id] = fs.readdirSync(root).filter((d) => !d.startsWith('.'))
  return JSON.parse(fs.readFileSync(path.join(root, id!, 'transcript.json'), 'utf8')) as {
    engine: { name: string }
    words: { text: string; start: number; end: number }[]
    parts?: { engine: string }[]
  }
}

test('a rejected Groq key is not saved', async () => {
  const groq = await startFakeGroq('ok')
  const app = await launch(groq)
  try {
    await chooseGroq(app, 'gsk_wrong_key_123')
    await expect(app.page.getByText('Groq rejected the transcription key')).toBeVisible()
    await expect(app.page.getByTestId('groq-key-saved')).toHaveCount(0)
  } finally {
    await app.close()
    await groq.close()
  }
})

test('with a Groq key, the video is transcribed by Groq', async () => {
  const groq = await startFakeGroq('ok')
  const app = await launch(groq)
  try {
    await chooseGroq(app, GOOD_KEY)
    await expect(app.page.getByTestId('groq-key-saved')).toBeVisible()
    // The key check read the plan from the headers.
    await expect(app.page.getByTestId('groq-plan')).toContainText(
      '2 h of audio per hour (free plan)',
    )
    await importFixture(app)
    const t = readTranscript(app.dataDir)
    expect(t.engine.name).toBe('groq')
    expect(t.parts?.map((p) => p.engine)).toEqual(['cloud'])
    expect(t.words.length).toBeGreaterThan(50)
    expect(groq.transcriptions).toBe(2) // the key check, then the video
  } finally {
    await app.close()
    await groq.close()
  }
})

test('when Groq’s allowance runs out, Parakeet finishes the video', async () => {
  const groq = await startFakeGroq('rate-limited')
  const app = await launch(groq)
  try {
    await chooseGroq(app, GOOD_KEY)
    await expect(app.page.getByTestId('groq-key-saved')).toBeVisible()
    await importFixture(app)
    const t = readTranscript(app.dataDir)
    expect(t.engine.name).toBe('sherpa-onnx')
    expect(t.parts?.map((p) => p.engine)).toEqual(['local'])
    expect(t.words.length).toBeGreaterThan(20)
  } finally {
    await app.close()
    await groq.close()
  }
})
