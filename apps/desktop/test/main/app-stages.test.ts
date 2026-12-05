import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {}, safeStorage: {}, utilityProcess: {} }))

const { createStagesFor, PENDING_HASH } = await import('../../src/main/jobs/app-stages')

function ctxWith(source: Record<string, unknown>) {
  return {
    projects: { manifest: async () => ({ language: 'pt', source }) },
  } as never
}

describe('app stages', () => {
  it('downloads first for a link whose download has not finished', async () => {
    const stages = await createStagesFor(
      ctxWith({ kind: 'link', url: 'https://x', hash: PENDING_HASH, path: '' }),
      {},
    )('p')
    expect(stages.map((s) => s.name)).toEqual([
      'download',
      'prepare',
      'transcribe',
      'findClips',
      'preview',
    ])
  })
  it('skips the download once the link is in, and for files', async () => {
    const link = await createStagesFor(
      ctxWith({ kind: 'link', url: 'https://x', hash: 'vch1-abc', path: 'source/v.mkv' }),
      {},
    )('p')
    expect(link[0]!.name).toBe('prepare')
    const file = await createStagesFor(
      ctxWith({ kind: 'file', hash: 'vch1-abc', path: '/v.mp4' }),
      {},
    )('p')
    expect(file.map((s) => s.name)).toEqual(['prepare', 'transcribe', 'findClips', 'preview'])
  })
  it('adds face analysis when the analysis module provides it', async () => {
    const stages = await createStagesFor(ctxWith({ kind: 'file', hash: 'h', path: '/v.mp4' }), {
      analyzeFaces: async () => {},
    })('p')
    expect(stages.at(-1)!.name).toBe('analyzeFaces')
  })
})
