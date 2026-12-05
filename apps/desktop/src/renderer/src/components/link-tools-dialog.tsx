import type { ErrorCode } from '@shared/errors'
import { Download, Wrench } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { failureCode, LinkToolsProgress, useLinkToolsStatus } from '@/components/link-tools-panel'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { call } from '@/lib/api'
import { formatSize } from '@/lib/format'

/**
 * Offered when a link import fails with `linkToolsMissing` (D-028): what the add-on is, its
 * size, and a Download button. Shows the download's progress with a Cancel; on success it
 * calls `onInstalled` (the Library retries the import); a failure shows its message with a
 * Retry (the download resumes); a cancel returns to the start.
 */
export function LinkToolsDialog({
  open,
  onClose,
  onInstalled,
}: {
  open: boolean
  onClose: () => void
  onInstalled: () => void
}) {
  const { t } = useTranslation()
  const status = useLinkToolsStatus()
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<ErrorCode | null>(null)

  // Whether this opening already started or joined a download: a status event that arrives
  // after our own call ended must not start another one.
  const started = useRef(false)
  useEffect(() => {
    if (open) setError(null)
    else started.current = false
  }, [open])

  const install = useCallback(async () => {
    started.current = true
    setError(null)
    setRunning(true)
    try {
      await call('linkTools:install')
      setRunning(false)
      onInstalled()
    } catch (err) {
      setRunning(false)
      setError(failureCode(err))
    }
  }, [onInstalled])

  // A download started elsewhere (Settings) is joined, so its end retries the import too.
  const installingElsewhere = status?.busy === 'install'
  useEffect(() => {
    if (open && installingElsewhere && !started.current) void install()
  }, [open, installingElsewhere, install])

  const busy = running || !!status?.busy
  const state = status?.state ?? 'missing'
  const title =
    state === 'unsupported'
      ? t('linkTools.unsupportedTitle')
      : state === 'damaged'
        ? t('linkTools.damagedTitle')
        : t('linkTools.dialogTitle')

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent showCloseButton={false} data-testid="link-tools-dialog">
        <DialogHeader>
          <DialogTitle className="leading-snug">{title}</DialogTitle>
          <DialogDescription>
            {state === 'unsupported'
              ? t('linkTools.unsupportedHint')
              : state === 'damaged'
                ? t('linkTools.damaged')
                : t('linkTools.dialogWhat')}
          </DialogDescription>
          {state === 'unsupported' ? null : (
            <p className="pt-1 text-sm text-muted-foreground">
              {t('linkTools.dialogHow', { size: formatSize(status?.downloadBytes ?? 0) })}
            </p>
          )}
        </DialogHeader>
        {busy && status ? (
          <LinkToolsProgress status={status} testId="link-tools-dialog-progress" />
        ) : error ? (
          <p
            className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive"
            role="alert"
            data-testid="link-tools-dialog-error"
          >
            {t(`errors.${error}`)}
          </p>
        ) : null}
        <DialogFooter>
          {state === 'unsupported' ? (
            <Button variant="secondary" onClick={onClose}>
              {t('common.close')}
            </Button>
          ) : busy ? (
            <Button
              variant="secondary"
              onClick={() => void call('linkTools:cancel')}
              disabled={status?.busy === 'remove'}
              data-testid="link-tools-dialog-stop"
            >
              {t('common.cancel')}
            </Button>
          ) : (
            <>
              <Button variant="secondary" onClick={onClose} data-testid="link-tools-dialog-cancel">
                {t('common.cancel')}
              </Button>
              <Button
                onClick={() => void install()}
                disabled={!status}
                data-testid={error ? 'link-tools-dialog-retry' : 'link-tools-dialog-download'}
              >
                {state === 'damaged' ? (
                  <Wrench className="size-4" />
                ) : (
                  <Download className="size-4" />
                )}
                {error
                  ? t('common.retry')
                  : state === 'damaged'
                    ? t('linkTools.repair')
                    : t('linkTools.download')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
