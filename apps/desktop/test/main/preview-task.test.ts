import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {}, safeStorage: {}, utilityProcess: {} }))

const { previewTask } = await import('../../src/main/jobs/app-stages')

function fakeEncode() {
  let report: (f: number) => void = () => {}
  let finish: () => void = () => {}
  const run = vi.fn(
    (
      _ctx: unknown,
      _id: string,
      _signal?: AbortSignal,
      onProgress?: (s: string, f: number) => void,
    ) => {
      report = (f) => onProgress?.('preview', f)
      return new Promise<string>((r) => {
        finish = () => r('preview.mp4')
      })
    },
  )
  return { run, report: (f: number) => report(f), finish: () => finish() }
}

const signal = new AbortController().signal

describe('previewTask', () => {
  it('runs the encode once and lets the waiting stage pick up its progress', async () => {
    const enc = fakeEncode()
    const task = previewTask({} as never, enc.run as never)
    task.start('p', signal)
    enc.report(0.4)
    const seen: number[] = []
    const waiting = task.wait('p', signal, (f) => seen.push(f))
    enc.report(0.8)
    enc.finish()
    await waiting
    expect(enc.run).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([0.4, 0.8])
  })

  it('starts the encode itself when clip finding was skipped (resumed job)', async () => {
    const enc = fakeEncode()
    const task = previewTask({} as never, enc.run as never)
    const waiting = task.wait('p', signal, () => {})
    enc.finish()
    await waiting
    expect(enc.run).toHaveBeenCalledTimes(1)
  })

  it('reports a failed encode to the waiting stage, and not as an unhandled rejection', async () => {
    const run = vi.fn(async () => {
      throw new Error('encode failed')
    })
    const task = previewTask({} as never, run as never)
    task.start('p', signal)
    await expect(task.wait('p', signal, () => {})).rejects.toThrow('encode failed')
  })
})
