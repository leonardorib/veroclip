import { AppError } from '@shared/errors'
import { describe, expect, it, vi } from 'vitest'
import { nextWorkingEncoder } from '../../src/main/media/detect'
import type { VideoEncoder } from '../../src/main/media/encoders'
import { CancelledError } from '../../src/main/media/process'
import { renderWithFallback } from '../../src/main/render/fallback'
import { RenderFailedError } from '../../src/main/render/run'

// When an encoder fails or hangs on a real clip, the export tries the next one (D-012);
// when none works, the error says why, and on Windows N editions how to fix it.

vi.mock('electron', () => ({ app: { isPackaged: false } }))
const { noEncoderError } = await import('../../src/main/pipeline/media')

describe('renderWithFallback', () => {
  it('renders once when the encoder works', async () => {
    const fallback = vi.fn()
    const out = await renderWithFallback({
      encoder: 'h264_nvenc',
      render: async (e) => `file by ${e}`,
      fallback,
    })
    expect(out).toEqual({ result: 'file by h264_nvenc', encoder: 'h264_nvenc' })
    expect(fallback).not.toHaveBeenCalled()
  })

  it('tries the next encoder after a render failure, passing every one that failed', async () => {
    const render = vi.fn(async (e: VideoEncoder) => {
      if (e !== 'h264_mf') throw new RenderFailedError(`render failed with ${e}`)
      return 'ok'
    })
    const fallback = vi.fn(async (failed: readonly VideoEncoder[]) =>
      failed.length === 1 ? ('h264_qsv' as const) : ('h264_mf' as const),
    )
    const onRetry = vi.fn()
    const out = await renderWithFallback({ encoder: 'h264_nvenc', render, fallback, onRetry })
    expect(out).toEqual({ result: 'ok', encoder: 'h264_mf' })
    expect(fallback.mock.calls.map((c) => [...c[0]])).toEqual([
      ['h264_nvenc'],
      ['h264_nvenc', 'h264_qsv'],
    ])
    expect(onRetry.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['h264_nvenc', 'h264_qsv'],
      ['h264_qsv', 'h264_mf'],
    ])
  })

  it('throws the last failure when no encoder is left, or one comes back', async () => {
    const fail = async (e: VideoEncoder): Promise<string> => {
      throw new RenderFailedError(`render failed with ${e}`)
    }
    await expect(
      renderWithFallback({ encoder: 'h264_amf', render: fail, fallback: async () => null }),
    ).rejects.toThrow('render failed with h264_amf')
    await expect(
      renderWithFallback({ encoder: 'h264_amf', render: fail, fallback: async () => 'h264_amf' }),
    ).rejects.toThrow('render failed with h264_amf')
  })

  it("doesn't retry other errors or a cancelled export", async () => {
    const fallback = vi.fn(async () => 'h264_mf' as const)
    await expect(
      renderWithFallback({
        encoder: 'h264_nvenc',
        render: async () => {
          throw new AppError('diskFull')
        },
        fallback,
      }),
    ).rejects.toMatchObject({ code: 'diskFull' })
    await expect(
      renderWithFallback({
        encoder: 'h264_nvenc',
        render: async () => {
          throw new CancelledError()
        },
        fallback,
      }),
    ).rejects.toBeInstanceOf(CancelledError)
    const aborted = new AbortController()
    aborted.abort()
    await expect(
      renderWithFallback({
        encoder: 'h264_nvenc',
        signal: aborted.signal,
        render: async () => {
          throw new RenderFailedError('killed')
        },
        fallback,
      }),
    ).rejects.toBeInstanceOf(RenderFailedError)
    expect(fallback).not.toHaveBeenCalled()
  })
})

describe('nextWorkingEncoder', () => {
  const windows: VideoEncoder[] = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf']

  it('takes the first candidate, in order, that has not failed and passes the test', async () => {
    const works = vi.fn(async (e: VideoEncoder) => e !== 'h264_qsv')
    expect(await nextWorkingEncoder(windows, ['h264_nvenc'], works)).toBe('h264_amf')
    expect(works.mock.calls.map((c) => c[0])).toEqual(['h264_qsv', 'h264_amf'])
  })

  it('returns null when nothing is left', async () => {
    expect(await nextWorkingEncoder(windows, windows, async () => true)).toBeNull()
    expect(await nextWorkingEncoder(windows, [], async () => false)).toBeNull()
  })
})

describe('noEncoderError', () => {
  it('points Windows N editions (no mfplat.dll) to the Media Feature Pack', () => {
    const exists = vi.fn(() => false)
    const err = noEncoderError('win32', { SystemRoot: 'D:\\Windows' }, exists)
    expect(err.code).toBe('mediaFeaturePackMissing')
    expect(exists).toHaveBeenCalledWith('D:\\Windows\\System32\\mfplat.dll')
  })

  it('is the general error elsewhere', () => {
    expect(noEncoderError('win32', {}, () => true).code).toBe('noEncoder')
    const exists = vi.fn(() => false)
    expect(noEncoderError('darwin', {}, exists).code).toBe('noEncoder')
    expect(exists).not.toHaveBeenCalled()
  })
})
