import type { ModelsStatus } from '@shared/ipc'
import { Check, Download } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { call, subscribe } from '@/lib/api'
import { formatSize } from '@/lib/format'

export function useModelsStatus(): ModelsStatus | null {
  const [status, setStatus] = useState<ModelsStatus | null>(null)
  useEffect(() => {
    let alive = true
    void call('models:status').then((s) => alive && setStatus(s))
    const off = subscribe('models:changed', (s) => setStatus(s))
    return () => {
      alive = false
      off()
    }
  }, [])
  return status
}

/** The speech model: installed, downloading (with progress and cancel), or a download button. */
export function ModelsPanel() {
  const { t } = useTranslation()
  const status = useModelsStatus()
  if (!status) return null
  if (status.installed) {
    return (
      <p
        className="flex items-center gap-2 text-sm text-muted-foreground"
        data-testid="models-installed"
      >
        <Check className="size-4 text-success" />
        {t('models.name')} · {t('models.installed', { size: formatSize(status.totalBytes) })}
      </p>
    )
  }
  if (status.downloading) {
    const percent = Math.round((status.progress ?? 0) * 100)
    return (
      <div className="space-y-2" data-testid="models-downloading">
        <div className="flex items-center justify-between gap-3 text-sm">
          <span>{t('models.downloading', { percent })}</span>
          <Button variant="ghost" size="sm" onClick={() => void call('models:cancel')}>
            {t('models.cancel')}
          </Button>
        </div>
        <Progress value={percent} className="h-1.5" />
      </div>
    )
  }
  return (
    <div className="space-y-2">
      {status.error ? (
        <p className="text-sm text-destructive">
          {t(`errors.${status.error as 'modelDownloadFailed'}`)}
        </p>
      ) : null}
      <Button
        variant={status.error ? 'secondary' : 'default'}
        onClick={() => void call('models:download')}
        data-testid="models-download"
      >
        <Download className="size-4" />
        {status.error
          ? t('models.resume')
          : t('models.download', { size: formatSize(status.totalBytes) })}
      </Button>
    </div>
  )
}
