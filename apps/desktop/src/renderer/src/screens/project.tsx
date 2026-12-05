import type { ClipPreviewsData } from '@shared/editor'
import type { ProjectSummary, TranscribeDetail } from '@shared/ipc'
import { Link, useParams } from '@tanstack/react-router'
import {
  type Clip,
  type ClipsFile,
  clipBounds,
  defaultLayout,
  outputDuration,
} from '@veroclip/core'
import {
  Check,
  ChevronRight,
  CircleDashed,
  Copy,
  Download,
  Heart,
  Info,
  Loader2,
  MoreHorizontal,
  Pencil,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ExportDialog } from '@/components/export-dialog'
import { isLinkToolsFailure, LinkToolsRecovery } from '@/components/link-tools-recovery'
import { LinkButton } from '@/components/transcription-settings'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Progress } from '@/components/ui/progress'
import { ClipCardPreview } from '@/editor/clip-card'
import { call, errorKey } from '@/lib/api'
import { formatAudio, formatDuration, formatEta } from '@/lib/format'
import { useApp } from '@/lib/stores'
import { cn } from '@/lib/utils'

const STAGES = [
  'download',
  'prepare',
  'transcribe',
  'findClips',
  'preview',
  'analyzeFaces',
] as const

/** Clips "Analyzing faces" left centered: out of time on this computer, or failed. */
function FramingNotice({ framing }: { framing: ClipPreviewsData['framing'] }) {
  const { t } = useTranslation()
  const count = framing.tooSlow + framing.failed
  if (count === 0) return null
  const reason = framing.tooSlow > 0 ? 'tooSlow' : 'failed'
  return (
    <p
      role="status"
      className="flex items-start gap-2 rounded-xl bg-muted/70 p-3 text-sm"
      data-testid="framing-notice"
      data-reason={reason}
    >
      <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span>
        {t(reason === 'tooSlow' ? 'clips.framingTooSlow' : 'clips.framingFailed', { count })}
      </span>
    </p>
  )
}

function Breadcrumb({ project }: { project: ProjectSummary }) {
  const { t } = useTranslation()
  return (
    <nav className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
      <Link to="/" className="shrink-0 hover:text-foreground">
        {t('nav.videos')}
      </Link>
      <ChevronRight className="size-4 shrink-0" />
      <span className="truncate font-medium text-foreground">{project.name}</span>
      {project.durationSec != null ? (
        <span className="shrink-0 tabular-nums">({formatDuration(project.durationSec)})</span>
      ) : null}
    </nav>
  )
}

/** Groq and this computer's shares, and why Groq waits or stopped (D-025). */
function TranscribeDetailLine({ detail }: { detail: TranscribeDetail }) {
  const { t } = useTranslation()
  const n = detail.notice
  const card =
    (n?.kind === 'waiting' && n.freePlan) ||
    (n?.kind === 'stopped' && (n.reason === 'daily-limit' || n.reason === 'spend-cap'))
  return (
    <div className="space-y-1 text-xs text-muted-foreground" data-testid="transcribe-detail">
      {detail.cloudSec > 0 || detail.localSec > 0 ? (
        <p className="tabular-nums">
          {t('processing.transcribe.split', {
            cloud: formatAudio(detail.cloudSec, t),
            local: formatAudio(detail.localSec, t),
          })}
        </p>
      ) : null}
      {n?.kind === 'waiting' ? (
        <p>
          {n.freePlan && n.limitAudioSec
            ? t('processing.transcribe.waitingFree', { amount: formatAudio(n.limitAudioSec, t) })
            : t('processing.transcribe.waiting', {
                time: formatEta(Math.max(0, n.seconds - (Date.now() - n.at) / 1000), t),
              })}
        </p>
      ) : n?.kind === 'stopped' ? (
        <p>{t(`processing.transcribe.stopped.${n.reason}`)}</p>
      ) : null}
      {card ? (
        <LinkButton link="groqBilling">{t('processing.transcribe.addCard')}</LinkButton>
      ) : null}
    </div>
  )
}

function ProcessingView({ project }: { project: ProjectSummary }) {
  const { t } = useTranslation()
  const live = useApp((s) => s.progress[project.id])
  const stages = STAGES.filter((st) => st !== 'download' || project.sourceKind === 'link')
  const stageName = project.status === 'processing' && live ? live.stage : project.stage
  const progress = project.status === 'processing' && live ? live.progress : (project.progress ?? 0)
  const eta = project.status === 'processing' && live?.etaSec != null ? live.etaSec : null
  const current = stageName ? stages.indexOf(stageName as (typeof STAGES)[number]) : -1
  const [busy, setBusy] = useState(false)
  const act = async (channel: 'projects:cancel' | 'projects:retry') => {
    setBusy(true)
    try {
      await call(channel, { id: project.id })
    } catch (err) {
      toast.error(t(errorKey(err)))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mx-auto max-w-xl space-y-6" data-testid="screen-processing">
      <div className="space-y-1">
        <Breadcrumb project={project} />
        <h1 className="text-2xl font-bold tracking-tight">{t('processing.title')}</h1>
      </div>
      <ol className="divide-y rounded-2xl border bg-card shadow-soft">
        {stages.map((stage, i) => {
          const status =
            project.status === 'failed' && i === current
              ? 'failed'
              : i < current
                ? 'done'
                : i === current && project.status === 'processing'
                  ? 'running'
                  : 'pending'
          return (
            <li
              key={stage}
              className="flex items-center gap-3 px-4 py-3.5"
              data-testid={`stage-${stage}`}
            >
              <span
                className={cn(
                  'flex size-7 shrink-0 items-center justify-center rounded-full',
                  status === 'done' && 'bg-success/15 text-success',
                  status === 'running' && 'bg-brand/15 text-brand',
                  status === 'failed' && 'bg-destructive/15 text-destructive',
                  status === 'pending' && 'bg-muted text-muted-foreground',
                )}
              >
                {status === 'done' ? (
                  <Check className="size-4" />
                ) : status === 'running' ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : status === 'failed' ? (
                  <X className="size-4" />
                ) : (
                  <CircleDashed className="size-4" />
                )}
              </span>
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span
                    className={cn(
                      'text-sm font-medium',
                      status === 'pending' && 'text-muted-foreground',
                    )}
                  >
                    {t(`processing.stages.${stage}`)}
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {status === 'running'
                      ? `${Math.round(progress * 100)}%`
                      : t(`processing.stageStatus.${status}`)}
                  </span>
                </div>
                {status === 'running' ? (
                  <>
                    <Progress value={progress * 100} className="h-1.5" />
                    {eta != null ? (
                      <p className="text-xs text-muted-foreground">
                        {t('processing.eta', { time: formatEta(eta, t) })}
                      </p>
                    ) : null}
                    {stage === 'transcribe' && live?.detail ? (
                      <TranscribeDetailLine detail={live.detail} />
                    ) : null}
                  </>
                ) : null}
              </div>
            </li>
          )
        })}
      </ol>
      {project.status === 'failed' ? (
        <div className="space-y-3">
          <p
            className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
            data-testid="processing-error"
          >
            {t(`errors.${(project.errorCode ?? 'generic') as 'generic'}`)}
          </p>
          {isLinkToolsFailure(project.errorCode) ? (
            <LinkToolsRecovery
              errorCode={project.errorCode}
              onRetry={() => act('projects:retry')}
              retrying={busy}
            />
          ) : (
            <Button
              onClick={() => void act('projects:retry')}
              disabled={busy}
              data-testid="processing-retry"
            >
              {t('common.retry')}
            </Button>
          )}
        </div>
      ) : (
        <Button
          variant="secondary"
          className="w-full sm:w-auto"
          onClick={() => void act('projects:cancel')}
          disabled={busy}
        >
          {t('processing.cancel')}
        </Button>
      )}
    </div>
  )
}

function SourceTimeline({ clips, duration }: { clips: Clip[]; duration: number }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">{t('clips.sourceTimeline')}</p>
      <div
        className="relative h-3 overflow-hidden rounded-full bg-muted"
        data-testid="source-timeline"
      >
        {clips.map((c) => {
          const b = clipBounds(c.ranges)
          if (!b || duration <= 0) return null
          return (
            <a
              key={c.id}
              href={`#clip-${c.id}`}
              className="absolute top-0 h-full rounded-full bg-brand/80 hover:bg-brand"
              style={{
                left: `${(b[0] / duration) * 100}%`,
                width: `${Math.max(0.6, ((b[1] - b[0]) / duration) * 100)}%`,
              }}
            >
              <span className="sr-only">{c.title}</span>
            </a>
          )
        })}
      </div>
    </div>
  )
}

/**
 * The clip's transcript: a few lines that fade out, and "Show more" to read the rest in
 * place when it's cut (reading is the quickest way to judge a clip without playing it).
 */
function ClipTranscript({ text }: { text: string }) {
  const { t } = useTranslation()
  const id = useId()
  const ref = useRef<HTMLParagraphElement>(null)
  const [open, setOpen] = useState(false)
  /** The collapsed text is cut (measured, so it follows the row's width). */
  const [cut, setCut] = useState(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new text (the clip was trimmed) is measured again
  useEffect(() => {
    const el = ref.current
    if (!el || open) return
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [open, text])
  return (
    <div>
      <p
        ref={ref}
        id={id}
        className={cn(
          'text-sm leading-relaxed text-muted-foreground',
          !open && 'line-clamp-4',
          !open && cut && '[mask-image:linear-gradient(to_bottom,black_55%,transparent)]',
        )}
        data-testid="clip-transcript"
      >
        {text}
      </p>
      {cut ? (
        <Button
          variant="link"
          size="xs"
          className="h-auto p-0 text-foreground"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((o) => !o)}
          data-testid="clip-transcript-toggle"
        >
          {open ? t('clips.showLess') : t('clips.showMore')}
        </Button>
      ) : null}
    </div>
  )
}

function ClipRow({
  clip,
  rank,
  projectId,
  selected,
  onSelect,
  onExport,
  onChanged,
  onDuplicate,
  onDelete,
  previews,
}: {
  clip: Clip
  rank: number
  projectId: string
  /** Source size and saved layouts for the live preview; null while loading. */
  previews: ClipPreviewsData | null
  selected: boolean
  onSelect(selected: boolean): void
  onExport(): void
  onChanged(clip: Clip): void
  onDuplicate(): void
  onDelete(): void
}) {
  const { t } = useTranslation()
  const transcript = previews?.texts[clip.id]
  const toggleFavorite = async () => {
    try {
      onChanged(
        await call('clips:update', {
          projectId,
          clipId: clip.id,
          patch: { favorite: !clip.favorite },
        }),
      )
    } catch (err) {
      toast.error(t(errorKey(err)))
    }
  }
  return (
    <article
      id={`clip-${clip.id}`}
      className="flex flex-col gap-4 rounded-2xl border bg-card p-3 shadow-soft sm:flex-row sm:p-4"
      data-testid="clip-row"
    >
      <div className="flex shrink-0 flex-col gap-2 sm:w-44">
        <ClipCardPreview
          // Clip ids repeat across projects; a new project is a new preview.
          key={projectId}
          projectId={projectId}
          ranges={clip.ranges}
          layout={previews ? (previews.layouts[clip.id] ?? defaultLayout(clip.ranges)) : null}
          sourceSize={previews?.media ?? null}
          fps={previews?.media?.fps}
          captions={previews?.captions[clip.id] ?? null}
          className="mx-auto aspect-[9/16] w-40 rounded-xl sm:w-44"
        >
          <span className="pointer-events-none absolute right-2 bottom-2 rounded-md bg-black/70 px-1.5 py-0.5 text-xs font-medium text-white tabular-nums">
            {formatDuration(outputDuration(clip.ranges))}
          </span>
          <button
            type="button"
            className={cn(
              'absolute top-2 right-2 rounded-full bg-black/40 p-1.5 text-white backdrop-blur',
              clip.favorite && 'text-brand',
            )}
            aria-label={t('clips.favorite')}
            aria-pressed={clip.favorite}
            onClick={() => void toggleFavorite()}
          >
            <Heart className={cn('size-4', clip.favorite && 'fill-current')} />
          </button>
        </ClipCardPreview>
        <div className="flex items-center justify-center gap-1.5">
          <Button size="sm" asChild>
            <Link to="/projects/$projectId/clips/$clipId" params={{ projectId, clipId: clip.id }}>
              <Pencil className="size-3.5" />
              {t('common.edit')}
            </Link>
          </Button>
          <Button size="sm" variant="secondary" onClick={onExport} data-testid="clip-export">
            <Download className="size-3.5" />
            {t('common.export')}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                className="size-8"
                aria-label={t('common.more')}
                data-testid="clip-more"
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={onDuplicate} data-testid="clip-duplicate">
                <Copy /> {t('clips.duplicate')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={onDelete} data-testid="clip-delete">
                <Trash2 /> {t('common.delete')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div className="min-w-0 flex-1 space-y-3">
        <div className="space-y-1">
          <div className="flex items-start gap-2">
            <h2 className="min-w-0 flex-1 text-base leading-snug font-semibold">{clip.title}</h2>
            <Checkbox
              checked={selected}
              onCheckedChange={(v) => onSelect(v === true)}
              aria-label={t('clips.select')}
              className="mt-0.5"
              data-testid="clip-select"
            />
          </div>
          <p className="text-sm font-medium text-brand tabular-nums">
            {t('clips.rankScore', { rank, score: Math.round(clip.score) })}
          </p>
        </div>
        {clip.reason ? (
          <div className="rounded-xl bg-muted/70 p-3 text-sm">
            <p className="mb-0.5 text-xs font-medium text-muted-foreground">{t('clips.reason')}</p>
            {clip.reason}
          </div>
        ) : null}
        {clip.hook ? (
          <p className="text-sm">
            <span className="font-medium text-muted-foreground">{t('clips.hook')}: </span>“
            {clip.hook}”
          </p>
        ) : null}
        {transcript ? <ClipTranscript text={transcript} /> : null}
      </div>
    </article>
  )
}

function ClipsView({
  project,
  data,
  onClipChanged,
}: {
  project: ProjectSummary
  data: ClipsFile | null
  onClipChanged(clip: Clip): void
}) {
  const { t } = useTranslation()
  const clips = [...(data?.clips ?? [])].sort((a, b) => b.score - a.score)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [exporting, setExporting] = useState<string[] | null>(null)
  const [previews, setPreviews] = useState<ClipPreviewsData | null>(null)
  const [findingMore, setFindingMore] = useState(false)
  const [deleting, setDeleting] = useState<Clip | null>(null)
  // The clip count changes, so the project re-indexes and this screen refetches.
  const duplicate = async (clip: Clip) => {
    try {
      await call('clips:duplicate', {
        projectId: project.id,
        clipId: clip.id,
        title: t('clips.copyTitle', { title: clip.title }),
      })
      toast.success(t('clips.duplicated'))
    } catch (err) {
      toast.error(t(errorKey(err)))
    }
  }
  const remove = async () => {
    if (!deleting) return
    const id = deleting.id
    try {
      await call('clips:delete', { projectId: project.id, clipId: id })
      setSelected((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      toast.success(t('clips.deleted'))
    } catch (err) {
      toast.error(t(errorKey(err)))
    } finally {
      setDeleting(null)
    }
  }
  const findMore = async () => {
    setFindingMore(true)
    try {
      const added = await call('projects:findMore', { id: project.id })
      if (added > 0) toast.success(t('clips.foundMore', { count: added }))
      else toast.info(t('clips.noMore'))
    } catch (err) {
      toast.error(t(errorKey(err)))
    } finally {
      setFindingMore(false)
    }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch when the clip count changes (Find more clips)
  useEffect(() => {
    let alive = true
    call('projects:clipPreviews', { id: project.id }).then(
      (p) => alive && setPreviews(p),
      () => {},
    )
    return () => {
      alive = false
    }
  }, [project.id, project.clipCount])
  const titles = Object.fromEntries(clips.map((c) => [c.id, c.title]))
  const exportIds = selected.size
    ? clips.filter((c) => selected.has(c.id)).map((c) => c.id)
    : clips.map((c) => c.id)
  return (
    <div className="space-y-6" data-testid="screen-clips">
      <div className="space-y-4">
        <Breadcrumb project={project} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold tracking-tight">
            {t('clips.title', { count: clips.length })}
          </h1>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={() => void findMore()}
              disabled={findingMore}
              data-testid="find-more"
            >
              {findingMore ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Sparkles className="size-4" />
              )}
              {findingMore ? t('clips.findingMore') : t('clips.findMore')}
            </Button>
            <Button
              onClick={() => setExporting(exportIds)}
              disabled={!clips.length}
              data-testid="export-all"
            >
              <Download className="size-4" />
              {selected.size
                ? t('clips.exportSelected', { count: selected.size })
                : t('clips.exportAll')}
            </Button>
          </div>
        </div>
        {project.durationSec ? (
          <SourceTimeline clips={clips} duration={project.durationSec} />
        ) : null}
        {previews ? <FramingNotice framing={previews.framing} /> : null}
      </div>
      {clips.length === 0 ? (
        <p className="rounded-2xl border border-dashed p-10 text-center text-sm text-muted-foreground">
          {t('clips.empty')}
        </p>
      ) : (
        <div className="space-y-4">
          {clips.map((c, i) => (
            <ClipRow
              key={c.id}
              clip={c}
              rank={i + 1}
              projectId={project.id}
              selected={selected.has(c.id)}
              onSelect={(on) =>
                setSelected((prev) => {
                  const next = new Set(prev)
                  if (on) next.add(c.id)
                  else next.delete(c.id)
                  return next
                })
              }
              onExport={() => setExporting([c.id])}
              onChanged={onClipChanged}
              onDuplicate={() => void duplicate(c)}
              onDelete={() => setDeleting(c)}
              previews={previews}
            />
          ))}
        </div>
      )}
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('common.delete')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('clips.deleteConfirm', { title: deleting?.title ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => void remove()}
              data-testid="clip-delete-confirm"
            >
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <ExportDialog
        projectId={project.id}
        clipIds={exporting ?? []}
        titles={titles}
        open={!!exporting}
        onOpenChange={(o) => !o && setExporting(null)}
      />
    </div>
  )
}

export function ProjectScreen() {
  const { projectId } = useParams({ from: '/shell/projects/$projectId' })
  const project = useApp((s) => s.projects.find((p) => p.id === projectId))
  const [data, setData] = useState<ClipsFile | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch when the clip count changes (Find more clips)
  useEffect(() => {
    if (project?.status !== 'ready') return
    let alive = true
    void call('projects:clips', { id: projectId }).then((d) => alive && setData(d))
    return () => {
      alive = false
    }
  }, [projectId, project?.status, project?.clipCount])
  if (!project) return null
  const onClipChanged = (clip: Clip) =>
    setData((d) => (d ? { ...d, clips: d.clips.map((c) => (c.id === clip.id ? clip : c)) } : d))
  return project.status === 'ready' ? (
    <ClipsView project={project} data={data} onClipChanged={onClipChanged} />
  ) : (
    <ProcessingView project={project} />
  )
}
