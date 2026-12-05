import type { ErrorCode } from '@shared/errors'
import { Download, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LinkToolsDialog } from '@/components/link-tools-dialog'
import { failureCode, LinkToolsProgress, useLinkToolsStatus } from '@/components/link-tools-panel'
import { Button } from '@/components/ui/button'
import { call } from '@/lib/api'
import { canCancelLinkTools, linkRecovery } from '@/lib/link-tools'

/** The errors this component offers a fix for (D-028). */
export function isLinkToolsFailure(code: string | null): boolean {
  return code === 'linkYtdlpOutdated' || code === 'linkToolsMissing'
}

/**
 * Under the error of a link import that failed because of the add-on (D-028), on the
 * processing screen:
 * - the site outran yt-dlp: "Update yt-dlp and try again" installs the latest yt-dlp, then
 *   retries. When there's nothing newer it says so and retries nothing; a failed update shows
 *   its message, and the working copy stays as it was;
 * - the add-on is missing or damaged: the add-on dialog, which retries once it's installed.
 * "Try again" stays available either way.
 */
export function LinkToolsRecovery({
  errorCode,
  onRetry,
  retrying,
}: {
  errorCode: string | null
  onRetry: () => Promise<void>
  retrying: boolean
}) {
  const { t } = useTranslation()
  const status = useLinkToolsStatus()
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<ErrorCode | null>(null)
  const [newest, setNewest] = useState<string | null>(null)
  const [offerAddon, setOfferAddon] = useState(false)
  const recovery = linkRecovery(errorCode, status?.state)

  const updateAndRetry = async () => {
    setRunning(true)
    setError(null)
    setNewest(null)
    try {
      const result = await call('linkTools:update')
      if (result.updated) await onRetry()
      else setNewest(result.ytdlpVersion)
    } catch (err) {
      setError(failureCode(err))
    } finally {
      setRunning(false)
    }
  }

  const busy = running || !!status?.busy
  const retry = (
    <Button
      variant={recovery ? 'secondary' : 'default'}
      onClick={() => void onRetry()}
      disabled={retrying || busy}
      data-testid="processing-retry"
    >
      {t('common.retry')}
    </Button>
  )
  if (!recovery) return retry

  return (
    <div className="space-y-3">
      {busy && status ? (
        <LinkToolsProgress
          status={status}
          testId="link-recovery-progress"
          onCancel={canCancelLinkTools(status) ? () => void call('linkTools:cancel') : undefined}
        />
      ) : (
        <>
          {error ? (
            <p className="text-sm text-destructive" role="alert" data-testid="link-recovery-error">
              {t(`errors.${error}`)}
            </p>
          ) : null}
          {newest ? (
            <p className="text-sm text-muted-foreground" data-testid="link-recovery-newest">
              {t('linkTools.alreadyNewest', { version: newest })}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {recovery === 'update' ? (
              <Button onClick={() => void updateAndRetry()} data-testid="link-update-retry">
                <RefreshCw className="size-4" />
                {t('linkTools.updateAndRetry')}
              </Button>
            ) : (
              <Button onClick={() => setOfferAddon(true)} data-testid="link-install-retry">
                <Download className="size-4" />
                {t('linkTools.downloadAddon')}
              </Button>
            )}
            {retry}
          </div>
        </>
      )}
      <LinkToolsDialog
        open={offerAddon}
        onClose={() => setOfferAddon(false)}
        onInstalled={() => {
          setOfferAddon(false)
          void onRetry()
        }}
      />
    </div>
  )
}
