import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** A stand-in for Electron: hidden windows that record what they're sent, and ipcMain. */
const electron = vi.hoisted(() => {
  type Handler = (e: { sender: unknown }, payload?: unknown) => void
  const listeners = new Map<string, Handler[]>()
  class FakeWindow {
    static all: FakeWindow[] = []
    destroyed = false
    readonly sent: [string, unknown][] = []
    readonly webContents = {
      send: (channel: string, payload: unknown) => this.sent.push([channel, payload]),
      on: () => {},
      setWindowOpenHandler: () => {},
    }
    private closed: (() => void) | null = null
    constructor() {
      FakeWindow.all.push(this)
    }
    on(event: string, fn: () => void) {
      if (event === 'closed') this.closed = fn
    }
    loadFile() {
      return Promise.resolve()
    }
    loadURL() {
      return Promise.resolve()
    }
    isDestroyed() {
      return this.destroyed
    }
    destroy() {
      this.destroyed = true
      this.closed?.()
    }
  }
  return {
    FakeWindow,
    listeners,
    /** A message from a window's page to main. */
    fromPage(win: FakeWindow, channel: string, payload?: unknown) {
      for (const fn of listeners.get(channel) ?? []) fn({ sender: win.webContents }, payload)
    },
    module: {
      BrowserWindow: FakeWindow,
      ipcMain: {
        on: (channel: string, fn: Handler) =>
          listeners.set(channel, [...(listeners.get(channel) ?? []), fn]),
        removeListener: (channel: string, fn: Handler) =>
          listeners.set(
            channel,
            (listeners.get(channel) ?? []).filter((f) => f !== fn),
          ),
      },
      protocol: { isProtocolHandled: () => false },
    },
  }
})
vi.mock('electron', () => electron.module)

const { FaceAnalyzer, faceJobBudgetMs } = await import('../../src/main/analysis/face-window')
const { ANALYSIS_CHANNEL } = await import('../../src/analysis/messages')
const { AppError } = await import('../../src/shared/errors')

const log = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  child: () => log,
}
const stats = {
  frameSize: { width: 640, height: 360 },
  detector: 'yunet',
  delegate: 'CPU',
  analyzedFrames: 3,
  decodedFrames: 30,
  wallMs: 900,
  detectMs: 500,
  setupMs: 100,
}
const flush = () => new Promise((r) => setImmediate(r))

/** Starts a job over `sourceSec` seconds and waits until the page has it. */
async function startJob(analyzer: InstanceType<typeof FaceAnalyzer>, sourceSec: number) {
  const before = electron.FakeWindow.all.length
  const result = analyzer.analyze({
    url: 'veroclip-media://project/p/media/preview.mp4',
    ranges: [[100, 100 + sourceSec]],
    fps: 3,
    detector: 'yunet',
  })
  result.catch(() => {})
  await flush()
  const win = electron.FakeWindow.all.at(-1)!
  if (electron.FakeWindow.all.length > before) {
    electron.fromPage(win, ANALYSIS_CHANNEL.ready)
    await flush()
  }
  const job = win.sent.findLast(([c]) => c === ANALYSIS_CHANNEL.job)?.[1] as { jobId: string }
  return { result, win, jobId: job.jobId }
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => {
      throw new Error('expected a rejection')
    },
    (err: unknown) => err,
  )
}

describe('the face job time limit', () => {
  it('is 30 s plus 2 s per second of video', () => {
    expect(faceJobBudgetMs(0, {})).toBe(30_000)
    expect(faceJobBudgetMs(60, {})).toBe(150_000)
    expect(faceJobBudgetMs(92.3, {})).toBe(214_600)
  })

  it('leaves a wide margin over the low-end Windows laptop (0.16 s per second of clip)', () => {
    for (const sec of [10, 45, 92.3, 300]) {
      expect(faceJobBudgetMs(sec, {})).toBeGreaterThan(sec * 0.16 * 1000 * 10)
    }
  })

  it('can be shortened by tests only', () => {
    expect(faceJobBudgetMs(60, { VEROCLIP_TEST: '1', VEROCLIP_FACE_BUDGET_MS: '5' })).toBe(5)
    expect(faceJobBudgetMs(60, { VEROCLIP_FACE_BUDGET_MS: '5' })).toBe(150_000)
    expect(faceJobBudgetMs(60, { VEROCLIP_TEST: '1' })).toBe(150_000)
  })
})

describe('FaceAnalyzer', () => {
  let analyzer: InstanceType<typeof FaceAnalyzer>
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    electron.FakeWindow.all.length = 0
    analyzer = new FaceAnalyzer(log as never)
  })
  afterEach(() => {
    analyzer.dispose()
    vi.useRealTimers()
  })

  it('resolves with the frames when the page finishes in time, and stops its timers', async () => {
    const { result, win, jobId } = await startJob(analyzer, 10)
    electron.fromPage(win, ANALYSIS_CHANNEL.frames, {
      jobId,
      frames: [{ t: 100, faces: [] }],
      progress: 0.5,
    })
    electron.fromPage(win, ANALYSIS_CHANNEL.done, { jobId, stats })
    await expect(result).resolves.toMatchObject({ frames: [{ t: 100 }] })
    expect(vi.getTimerCount()).toBe(0)
    expect(win.destroyed).toBe(false)
  })

  it('gives up on a job that keeps progressing past its limit, and closes the page', async () => {
    // 40 s of video: a 110 s limit. Progress every 60 s keeps the stall timer quiet.
    const { result, win, jobId } = await startJob(analyzer, 40)
    vi.advanceTimersByTime(60_000)
    electron.fromPage(win, ANALYSIS_CHANNEL.frames, { jobId, frames: [], progress: 0.1 })
    vi.advanceTimersByTime(49_000)
    await flush()
    expect(win.destroyed).toBe(false)
    vi.advanceTimersByTime(1_001)
    const err = await rejection(result)
    expect(err).toBeInstanceOf(AppError)
    expect((err as InstanceType<typeof AppError>).code).toBe('faceAnalysisTooSlow')
    expect(win.destroyed).toBe(true)
  })

  it('gives up on a page that goes quiet for 90 s, the same way', async () => {
    const { result, win } = await startJob(analyzer, 300)
    vi.advanceTimersByTime(90_001)
    const err = await rejection(result)
    expect((err as InstanceType<typeof AppError>).code).toBe('faceAnalysisTooSlow')
    expect(win.destroyed).toBe(true)
  })

  it('runs the next job on a fresh page', async () => {
    const first = await startJob(analyzer, 10)
    vi.advanceTimersByTime(50_001)
    await rejection(first.result)
    const second = await startJob(analyzer, 10)
    expect(second.win).not.toBe(first.win)
    expect(electron.FakeWindow.all).toHaveLength(2)
    electron.fromPage(second.win, ANALYSIS_CHANNEL.done, { jobId: second.jobId, stats })
    await expect(second.result).resolves.toMatchObject({ frames: [] })
  })

  it('ignores a late answer from a page it gave up on', async () => {
    const first = await startJob(analyzer, 10)
    vi.advanceTimersByTime(50_001)
    await rejection(first.result)
    const second = await startJob(analyzer, 10)
    electron.fromPage(first.win, ANALYSIS_CHANNEL.done, { jobId: second.jobId, stats })
    await flush()
    let settled = false
    second.result.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    await flush()
    expect(settled).toBe(false)
  })
})
