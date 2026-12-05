import { describe, expect, it } from 'vitest'
import { formatSize } from '../../src/renderer/src/lib/format'
import { LICENSES } from '../../src/renderer/src/lib/licenses'
import {
  canCancelLinkTools,
  linkRecovery,
  linkToolsActivity,
} from '../../src/renderer/src/lib/link-tools'
import type { LinkToolsStatus } from '../../src/shared/ipc'

const idle: LinkToolsStatus = {
  state: 'missing',
  ytdlpVersion: null,
  denoVersion: null,
  downloadBytes: 92_935_079,
  busy: null,
  phase: null,
  progress: null,
  error: null,
  latestVersion: null,
}

describe('linkToolsActivity', () => {
  it('is null when nothing runs', () => {
    expect(linkToolsActivity(idle)).toBeNull()
    expect(linkToolsActivity({ ...idle, phase: 'download', progress: 0.5 })).toBeNull()
  })

  it('reports the download percentage, clamped and rounded down', () => {
    const at = (progress: number | null) =>
      linkToolsActivity({ ...idle, busy: 'install', phase: 'download', progress })
    expect(at(0.426)).toEqual({ kind: 'download', percent: 42 })
    expect(at(0.999)).toEqual({ kind: 'download', percent: 99 })
    expect(at(1.2)).toEqual({ kind: 'download', percent: 100 })
    expect(at(null)).toEqual({ kind: 'download', percent: 0 })
  })

  it('names the phases without a percentage', () => {
    expect(linkToolsActivity({ ...idle, busy: 'install', phase: 'extract' })).toEqual({
      kind: 'extract',
    })
    expect(linkToolsActivity({ ...idle, busy: 'update', phase: 'verify' })).toEqual({
      kind: 'verify',
    })
  })

  it('starts an install as a download, and an update as a check', () => {
    expect(linkToolsActivity({ ...idle, busy: 'install' })).toEqual({
      kind: 'download',
      percent: 0,
    })
    expect(linkToolsActivity({ ...idle, busy: 'update' })).toEqual({ kind: 'check' })
    expect(linkToolsActivity({ ...idle, busy: 'remove', phase: 'verify' })).toEqual({
      kind: 'remove',
    })
  })

  it('lets downloads be cancelled, not removals', () => {
    expect(canCancelLinkTools({ ...idle, busy: 'install' })).toBe(true)
    expect(canCancelLinkTools({ ...idle, busy: 'update' })).toBe(true)
    expect(canCancelLinkTools({ ...idle, busy: 'remove' })).toBe(false)
    expect(canCancelLinkTools(idle)).toBe(false)
  })
})

describe('formatSize', () => {
  it('shows MB below a gigabyte and never 0 MB', () => {
    // A no-break space keeps "93 MB" on one line.
    expect(formatSize(92_935_079)).toBe('93\u00a0MB')
    expect(formatSize(670_000_000)).toBe('670\u00a0MB')
    expect(formatSize(1_234_000_000)).toBe('1.2\u00a0GB')
    expect(formatSize(800)).toBe('1\u00a0MB')
  })
})

describe('licenses', () => {
  it('lists the link-import add-on as downloaded on demand, not bundled', () => {
    const onDemand = LICENSES.filter((l) => l.onDemand).map((l) => l.name)
    expect(onDemand).toHaveLength(2)
    expect(onDemand.some((n) => n.startsWith('yt-dlp'))).toBe(true)
    expect(onDemand).toContain('Deno')
  })
})

describe('linkRecovery', () => {
  it('offers an update when a site outran yt-dlp, whatever the add-on state', () => {
    expect(linkRecovery('linkYtdlpOutdated', 'installed')).toBe('update')
    // The update installs the add-on first when it's gone.
    expect(linkRecovery('linkYtdlpOutdated', 'missing')).toBe('update')
    expect(linkRecovery('linkYtdlpOutdated', 'damaged')).toBe('update')
  })

  it('offers the add-on when it was missing and still is', () => {
    expect(linkRecovery('linkToolsMissing', 'missing')).toBe('install')
    expect(linkRecovery('linkToolsMissing', 'damaged')).toBe('install')
    // Installed since (from Settings): a plain retry is enough.
    expect(linkRecovery('linkToolsMissing', 'installed')).toBeNull()
  })

  it('offers nothing for other errors, unsupported systems or an unknown state', () => {
    expect(linkRecovery('linkOffline', 'installed')).toBeNull()
    expect(linkRecovery(null, 'installed')).toBeNull()
    expect(linkRecovery('linkYtdlpOutdated', 'unsupported')).toBeNull()
    expect(linkRecovery('linkYtdlpOutdated', undefined)).toBeNull()
  })
})
