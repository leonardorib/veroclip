import type { ErrorCode } from '@shared/errors'
import type { LinkToolsStatus, LinkToolsUpdateResult } from '@shared/ipc'
import { AlertTriangle, Check, Download, Loader2, RefreshCw, Trash2, Wrench } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { BridgeError, call, subscribe } from '@/lib/api'
import { formatSize } from '@/lib/format'
import { canCancelLinkTools, linkToolsActivity } from '@/lib/link-tools'
import { cn } from '@/lib/utils'

/** The link-import add-on's status (D-028), kept current by `linkTools:changed` events. */
export function useLinkToolsStatus(): LinkToolsStatus | null {
  const [status, setStatus] = useState<LinkToolsStatus | null>(null)
  useEffect(() => {
    let alive = true
    void call('linkTools:status').then((s) => alive && setStatus(s))
    const off = subscribe('linkTools:changed', (s) => setStatus(s))
    return () => {
      alive = false
      off()
    }
  }, [])
  return status
}

/** The code of a failed bridge call, or null when it was cancelled (nothing to say). */
export function failureCode(err: unknown): ErrorCode | null {
  const code = err instanceof BridgeError ? err.code : 'generic'
  return code === 'cancelled' ? null : code
}

/**
 * What runs now: a line of text, and a bar while downloading (a pulsing full bar while
 * unpacking and checking, which have no percentage). `onCancel` adds an inline Cancel.
 */
export function LinkToolsProgress({
  status,
  onCancel,
  testId,
}: {
  status: LinkToolsStatus
  onCancel?: () => void
  testId?: string
}) {
  const { t } = useTranslation()
  const activity = linkToolsActivity(status) ?? { kind: 'download', percent: 0 }
  const text =
    activity.kind === 'download'
      ? t('linkTools.activity.download', { percent: activity.percent })
      : t(`linkTools.activity.${activity.kind}`)
  const bar =
    activity.kind === 'download' || activity.kind === 'extract' || activity.kind === 'verify'
  return (
    <div className="space-y-2" data-testid={testId} aria-live="polite">
      <div className="flex min-h-8 items-center justify-between gap-3 text-sm">
        <span className="flex min-w-0 items-center gap-2">
          {activity.kind === 'download' ? null : (
            <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" />
          )}
          <span className="tabular-nums">{text}</span>
        </span>
        {onCancel ? (
          <Button variant="ghost" size="sm" onClick={onCancel} data-testid="link-tools-cancel">
            {t('common.cancel')}
          </Button>
        ) : null}
      </div>
      {bar ? (
        <Progress
          value={activity.kind === 'download' ? activity.percent : 100}
          className={cn('h-1.5', activity.kind !== 'download' && 'animate-pulse')}
        />
      ) : null}
    </div>
  )
}

function ErrorLine({ code }: { code: ErrorCode }) {
  const { t } = useTranslation()
  return (
    <p className="text-sm text-destructive" role="alert" data-testid="link-tools-error">
      {t(`errors.${code}`)}
    </p>
  )
}

/**
 * Settings → Link import: the add-on's state, with download, update, repair and removal.
 * Progress arrives as events; each operation's result or error shows inline.
 */
export function LinkToolsPanel() {
  const { t } = useTranslation()
  const status = useLinkToolsStatus()
  const [result, setResult] = useState<LinkToolsUpdateResult | null>(null)
  const [localError, setLocalError] = useState<ErrorCode | null>(null)
  if (!status) return null

  const run = async (op: 'install' | 'update' | 'remove') => {
    setResult(null)
    setLocalError(null)
    try {
      if (op === 'update') setResult(await call('linkTools:update'))
      else if (op === 'install') await call('linkTools:install')
      else await call('linkTools:remove')
    } catch (err) {
      // The service keeps the code in `status.error` too; this covers a refusal before it ran.
      setLocalError(failureCode(err))
    }
  }

  if (status.state === 'unsupported') {
    return (
      <p className="pt-2 text-sm text-muted-foreground" data-testid="link-tools-unsupported">
        {t('linkTools.unsupported')}
      </p>
    )
  }

  if (status.busy) {
    return (
      <div className="pt-1">
        <LinkToolsProgress
          status={status}
          testId="link-tools-busy"
          onCancel={canCancelLinkTools(status) ? () => void call('linkTools:cancel') : undefined}
        />
      </div>
    )
  }

  const error = status.error ?? localError
  const size = formatSize(status.downloadBytes)

  if (status.state === 'installed') {
    return (
      <div className="space-y-3 pt-1">
        <p className="flex items-center gap-2 pt-1 text-sm" data-testid="link-tools-installed">
          <Check className="size-4 shrink-0 text-success" />
          <span className="min-w-0 break-words tabular-nums">
            {t('linkTools.versions', {
              ytdlp: status.ytdlpVersion ?? '?',
              deno: status.denoVersion ?? '?',
            })}
          </span>
        </p>
        {error ? <ErrorLine code={error} /> : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void run('update')}
            data-testid="link-tools-check-updates"
          >
            <RefreshCw className="size-4" />
            {t('linkTools.checkUpdates')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void run('remove')}
            data-testid="link-tools-remove"
          >
            <Trash2 className="size-4" />
            {t('linkTools.remove')}
          </Button>
          {result ? (
            <span
              className="flex items-center gap-1.5 text-sm text-muted-foreground"
              data-testid="link-tools-update-result"
            >
              <Check className="size-4 shrink-0 text-success" />
              {result.updated
                ? t('linkTools.updatedTo', { version: result.ytdlpVersion })
                : t('linkTools.upToDate')}
            </span>
          ) : null}
        </div>
      </div>
    )
  }

  if (status.state === 'damaged') {
    return (
      <div className="space-y-3 pt-1">
        <p
          className="flex gap-2 pt-1 text-sm text-muted-foreground"
          data-testid="link-tools-damaged"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
          <span>{t('linkTools.damaged')}</span>
        </p>
        {error ? <ErrorLine code={error} /> : null}
        <Button onClick={() => void run('install')} data-testid="link-tools-repair">
          <Wrench className="size-4" />
          {t('linkTools.repair')}
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-3 pt-1">
      <p className="pt-1 text-sm text-muted-foreground" data-testid="link-tools-missing">
        {t('linkTools.notInstalled')}
      </p>
      {error ? <ErrorLine code={error} /> : null}
      <Button
        variant={error ? 'secondary' : 'default'}
        onClick={() => void run('install')}
        data-testid="link-tools-download"
      >
        <Download className="size-4" />
        {error ? t('common.retry') : t('linkTools.downloadSize', { size })}
      </Button>
    </div>
  )
}
