import type { ExportJobView } from '@shared/ipc'
import { ASPECT_IDS, type AspectId } from '@veroclip/core'
import { Check, FolderOpen, Loader2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { call, errorKey } from '@/lib/api'
import { useApp } from '@/lib/stores'
import { cn } from '@/lib/utils'

/** i18next reads ':' as a namespace separator, so aspect ids map to plain keys. */
const ASPECT_KEYS = { '9:16': 'vertical', '1:1': 'square', '4:5': 'portrait' } as const

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p
}

export interface ExportDialogProps {
  projectId: string
  clipIds: string[]
  /** Clip titles by id, for the progress list. */
  titles: Record<string, string>
  open: boolean
  onOpenChange(open: boolean): void
  /** Format preselected (the editor passes the clip's current format). */
  aspect?: AspectId
}

/** The export dialog (design.md §5): formats, quality, destination, progress per clip. */
export function ExportDialog({
  projectId,
  clipIds,
  titles,
  open,
  onOpenChange,
  aspect,
}: ExportDialogProps) {
  const { t } = useTranslation()
  const settings = useApp((s) => s.settings)
  const info = useApp((s) => s.info)
  const [aspects, setAspects] = useState<AspectId[]>([aspect ?? '9:16'])
  const [quality, setQuality] = useState<'high' | 'standard'>(settings?.exportQuality ?? 'high')
  const [folder, setFolder] = useState(settings?.exportFolder ?? info?.defaultExportFolder ?? '')
  const [jobId, setJobId] = useState<string | null>(null)
  const job: ExportJobView | null = useApp((s) => (jobId ? (s.exports[jobId] ?? null) : null))

  useEffect(() => {
    if (open && !jobId) {
      setAspects([aspect ?? '9:16'])
      setFolder(settings?.exportFolder ?? info?.defaultExportFolder ?? '')
      setQuality(settings?.exportQuality ?? 'high')
    }
  }, [
    open,
    jobId,
    aspect,
    settings?.exportFolder,
    settings?.exportQuality,
    info?.defaultExportFolder,
  ])

  const close = (o: boolean) => {
    if (!o && job?.status !== 'running') setJobId(null)
    onOpenChange(o)
  }

  const pick = async () => {
    const chosen = await call('dialog:pickFolder', { defaultPath: folder || undefined })
    if (chosen) setFolder(chosen)
  }

  const start = async () => {
    if (!aspects.length) {
      toast.error(t('export.pickFormat'))
      return
    }
    try {
      const j = await call('export:start', { projectId, clipIds, aspects, quality, folder })
      useApp.setState((s) => ({ exports: { ...s.exports, [j.id]: j } }))
      setJobId(j.id)
    } catch (err) {
      toast.error(t(errorKey(err)))
    }
  }

  const done = job && job.status !== 'running'
  const doneCount = job?.items.filter((i) => i.status === 'done').length ?? 0

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-md" data-testid="export-dialog">
        <DialogHeader>
          <DialogTitle>{t('export.title')}</DialogTitle>
          <DialogDescription>{t('export.clipsCount', { count: clipIds.length })}</DialogDescription>
        </DialogHeader>

        {!job ? (
          <div className="space-y-5">
            <div className="space-y-2">
              <Label>{t('export.formats')}</Label>
              <ToggleGroup
                type="multiple"
                variant="outline"
                value={aspects}
                onValueChange={(v) => setAspects(v as AspectId[])}
                className="w-full"
              >
                {ASPECT_IDS.map((a) => (
                  <ToggleGroupItem
                    key={a}
                    value={a}
                    className="flex-1 text-xs"
                    data-testid={`export-aspect-${ASPECT_KEYS[a]}`}
                  >
                    {t(`editor.reframe.formats.${ASPECT_KEYS[a]}`)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
            <div className="space-y-2">
              <Label>{t('export.quality')}</Label>
              <ToggleGroup
                type="single"
                variant="outline"
                value={quality}
                onValueChange={(v) => v && setQuality(v as 'high' | 'standard')}
                className="w-full"
              >
                <ToggleGroupItem value="high" className="flex-1 text-xs">
                  {t('export.qualities.high')}
                </ToggleGroupItem>
                <ToggleGroupItem value="standard" className="flex-1 text-xs">
                  {t('export.qualities.standard')}
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
            <div className="space-y-2">
              <Label>{t('export.destination')}</Label>
              <div className="flex gap-2">
                <Input readOnly value={folder} className="min-w-0 flex-1" title={folder} />
                <Button
                  variant="secondary"
                  onClick={() => void pick()}
                  aria-label={t('export.chooseFolder')}
                >
                  <FolderOpen className="size-4" />
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <ul className="max-h-[50vh] space-y-3 overflow-y-auto" data-testid="export-progress">
            {job.items.map((item) => (
              <li key={`${item.clipId}-${item.aspect}`} className="space-y-1.5">
                <div className="flex items-center gap-2 text-sm">
                  <span
                    className={cn(
                      'flex size-5 shrink-0 items-center justify-center rounded-full',
                      item.status === 'done' && 'bg-success/15 text-success',
                      item.status === 'running' && 'text-brand',
                      (item.status === 'failed' || item.status === 'cancelled') &&
                        'bg-destructive/15 text-destructive',
                    )}
                  >
                    {item.status === 'done' ? (
                      <Check className="size-3.5" />
                    ) : item.status === 'running' ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : item.status === 'queued' ? null : (
                      <X className="size-3.5" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1 truncate">
                    {titles[item.clipId] ?? item.clipId}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">{item.aspect}</span>
                </div>
                {item.status === 'running' ? (
                  <Progress value={item.progress * 100} className="h-1.5" />
                ) : null}
                {item.status === 'failed' ? (
                  <p className="text-xs text-destructive">
                    {t(`errors.${(item.errorCode ?? 'generic') as 'generic'}`)}
                  </p>
                ) : null}
                {item.status === 'done' && item.outFile ? (
                  <button
                    type="button"
                    className="truncate text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                    onClick={() => void call('export:showFile', { path: item.outFile! })}
                    title={item.outFile}
                  >
                    {baseName(item.outFile)}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        <DialogFooter>
          {!job ? (
            <>
              <Button variant="secondary" onClick={() => close(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                onClick={() => void start()}
                disabled={!folder || !aspects.length}
                data-testid="export-start"
              >
                {t('export.start')}
              </Button>
            </>
          ) : done ? (
            <>
              <p className="mr-auto self-center text-sm text-muted-foreground">
                {t('export.finished')} · {t('export.filesCount', { count: doneCount })}
              </p>
              {doneCount ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    const first = job.items.find((i) => i.outFile)?.outFile
                    if (first) void call('export:showFile', { path: first })
                  }}
                >
                  {t('common.showInFolder')}
                </Button>
              ) : null}
              <Button onClick={() => close(false)} data-testid="export-close">
                {t('common.done')}
              </Button>
            </>
          ) : (
            <Button variant="secondary" onClick={() => void call('export:cancel', { id: job.id })}>
              {t('export.cancel')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
