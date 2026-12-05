/**
 * What the link-import add-on (D-028) is doing right now, for the Settings card and the
 * Library's add-on dialog. Pure, so it's tested without a window.
 */
import type { LinkToolsStatus } from '@shared/ipc'

export type LinkToolsActivity =
  /** Downloading the zips, with a percentage. */
  | { kind: 'download'; percent: number }
  /** Unpacking, then running the new copy once: no percentage. */
  | { kind: 'extract' }
  | { kind: 'verify' }
  /** An update asking GitHub for the latest yt-dlp. */
  | { kind: 'check' }
  | { kind: 'remove' }

/** Null when nothing runs. */
export function linkToolsActivity(s: LinkToolsStatus): LinkToolsActivity | null {
  if (!s.busy) return null
  if (s.busy === 'remove') return { kind: 'remove' }
  if (s.phase === 'download') {
    const fraction = Math.min(1, Math.max(0, s.progress ?? 0))
    return { kind: 'download', percent: Math.floor(fraction * 100) }
  }
  if (s.phase === 'extract') return { kind: 'extract' }
  if (s.phase === 'verify') return { kind: 'verify' }
  // No phase yet: an install is about to download; an update is checking first.
  return s.busy === 'update' ? { kind: 'check' } : { kind: 'download', percent: 0 }
}

/** Whether the running operation can be cancelled (removal is quick and can't). */
export function canCancelLinkTools(s: LinkToolsStatus): boolean {
  return s.busy === 'install' || s.busy === 'update'
}

/**
 * What a link project that failed because of the add-on can offer besides "Try again":
 * updating yt-dlp when a site outran it, or the add-on dialog when it's missing or damaged.
 * Null when the add-on can't help: another error, an unsupported system, an add-on installed
 * since the failure, or a status that hasn't loaded yet.
 */
export type LinkRecovery = 'update' | 'install'

export function linkRecovery(
  errorCode: string | null,
  state: LinkToolsStatus['state'] | undefined,
): LinkRecovery | null {
  if (!state || state === 'unsupported') return null
  if (errorCode === 'linkYtdlpOutdated') return 'update'
  if (errorCode === 'linkToolsMissing' && state !== 'installed') return 'install'
  return null
}
