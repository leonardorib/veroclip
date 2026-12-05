import { describe, expect, it } from 'vitest'
import { dispatch, type Handlers, serializeError } from '../../src/main/ipc/dispatch'
import { LogHub } from '../../src/main/logging/logger'
import { Scrubber } from '../../src/main/logging/scrub'
import { AppError } from '../../src/shared/errors'

const log = new LogHub(new Scrubber(null)).logger('test')

const handlers = {
  'projects:rename': async ({ id, name }: { id: string; name: string }) => ({ id, name }),
  'projects:delete': async () => {
    throw new AppError('fileNotFound')
  },
  'projects:get': async () => {
    throw new Error('boom /Users/secret')
  },
} as unknown as Handlers

describe('dispatch', () => {
  it('validates input before calling the handler', async () => {
    expect(await dispatch(handlers, 'projects:rename', { id: 'abc', name: '  ok ' }, log)).toEqual({
      ok: true,
      value: { id: 'abc', name: 'ok' },
    })
    const bad = await dispatch(handlers, 'projects:rename', { id: 'abc', name: '' }, log)
    expect(bad.ok).toBe(false)
  })
  it('turns errors into codes without leaking messages', async () => {
    expect(await dispatch(handlers, 'projects:delete', { id: 'a' }, log)).toEqual({
      ok: false,
      error: { code: 'fileNotFound', detail: 'fileNotFound' },
    })
    expect(await dispatch(handlers, 'projects:get', { id: 'a' }, log)).toEqual({
      ok: false,
      error: { code: 'generic' },
    })
  })
  it('maps common filesystem errors', () => {
    expect(serializeError(Object.assign(new Error('x'), { code: 'ENOSPC' })).code).toBe('diskFull')
    expect(serializeError(Object.assign(new Error('x'), { code: 'ENOENT' })).code).toBe(
      'fileNotFound',
    )
  })
})
