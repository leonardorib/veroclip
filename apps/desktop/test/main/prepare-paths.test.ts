import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Electron's app.setPath throws on a relative path; a relative VEROCLIP_DATA_DIR once made the
// packaged app quit at start (the release workflow's first dry run).
const setPath = vi.fn((_name: string, p: string) => {
  if (!path.isAbsolute(p)) throw new Error(`Path must be absolute: ${p}`)
})
vi.mock('electron', () => ({ app: { setPath } }))

const { preparePathsEarly } = await import('../../src/main/context')

describe('preparePathsEarly', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    setPath.mockClear()
  })

  it('puts Chromium inside an absolute data folder, even when given a relative one', () => {
    vi.stubEnv('VEROCLIP_DATA_DIR', path.join('.artifacts', 'check', 'data'))
    expect(() => preparePathsEarly()).not.toThrow()
    expect(setPath).toHaveBeenCalledWith(
      'userData',
      path.join(process.cwd(), '.artifacts', 'check', 'data', 'chromium'),
    )
  })

  it('leaves the default folder alone without the variable', () => {
    vi.stubEnv('VEROCLIP_DATA_DIR', '')
    preparePathsEarly()
    expect(setPath).not.toHaveBeenCalled()
  })
})
