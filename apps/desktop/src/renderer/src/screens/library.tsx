import type { ProjectSummary } from '@shared/ipc'
import { Link, useNavigate } from '@tanstack/react-router'
import { VIDEO_LANGUAGES } from '@veroclip/i18n'
import {
  AlertCircle,
  Clapperboard,
  FileVideo,
  Film,
  FolderOpen,
  Link2,
  Loader2,
  MoreHorizontal,
  Pencil,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { type DragEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ImportPlan, type ImportRange } from '@/components/import-plan'
import { LinkToolsDialog } from '@/components/link-tools-dialog'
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
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { BridgeError, call, errorKey, pathForFile } from '@/lib/api'
import { formatDuration } from '@/lib/format'
import { useApp } from '@/lib/stores'
import { cn } from '@/lib/utils'

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p
}

function ImportBar() {
  const { t, i18n } = useTranslation()
  const settings = useApp((s) => s.settings)
  const [file, setFile] = useState<string | null>(null)
  const [plan, setPlan] = useState<ImportRange>({ range: null, valid: true })
  const [link, setLink] = useState('')
  const [dragging, setDragging] = useState(false)
  const fallbackLanguage = i18n.language === 'pt-BR' ? 'pt' : 'en'
  const [language, setLanguage] = useState<string>(
    settings?.defaultVideoLanguage ?? fallbackLanguage,
  )

  const pick = async () => {
    try {
      const chosen = await call('dialog:pickVideo')
      if (chosen) {
        setFile(chosen)
        setLink('')
      }
    } catch (err) {
      toast.error(t(errorKey(err)))
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const dropped = e.dataTransfer.files[0]
    if (dropped) {
      setFile(pathForFile(dropped))
      setLink('')
    }
  }

  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [askRights, setAskRights] = useState(false)
  const [offerAddon, setOfferAddon] = useState(false)
  const updateSettings = useApp((s) => s.updateSettings)
  const importLink = async () => {
    setBusy(true)
    try {
      const project = await call('projects:importLink', { url: link.trim(), language })
      setLink('')
      await navigate({ to: '/projects/$projectId', params: { projectId: project.id } })
    } catch (err) {
      // No project exists yet: offer the add-on, then try again (D-028).
      if (err instanceof BridgeError && err.code === 'linkToolsMissing') setOfferAddon(true)
      else toast.error(t(errorKey(err)))
    } finally {
      setBusy(false)
    }
  }
  const confirmRights = async () => {
    setAskRights(false)
    await updateSettings({ linkRightsConfirmed: true })
    await importLink()
  }
  const findClips = async () => {
    if (!file && !link.trim()) {
      void pick()
      return
    }
    if (!file) {
      if (!settings?.linkRightsConfirmed) {
        setAskRights(true)
        return
      }
      await importLink()
      return
    }
    setBusy(true)
    try {
      const project = await call('projects:importFile', {
        path: file,
        language,
        ...(plan.range ? { range: plan.range } : {}),
      })
      setFile(null)
      await navigate({ to: '/projects/$projectId', params: { projectId: project.id } })
    } catch (err) {
      toast.error(t(errorKey(err)))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      aria-label={t('library.inputPlaceholder')}
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
      className={cn(
        'rounded-2xl border bg-card p-2 shadow-soft transition-colors',
        dragging && 'border-brand bg-brand/5 ring-4 ring-brand/15',
      )}
      data-testid="import-bar"
    >
      <div className="flex flex-col gap-2 md:flex-row md:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-xl px-2">
          {file ? (
            <div className="flex h-11 min-w-0 flex-1 items-center gap-2">
              <FileVideo className="size-5 shrink-0 text-brand" />
              <span className="truncate text-sm font-medium" title={file}>
                {baseName(file)}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="ml-auto size-8 shrink-0"
                onClick={() => setFile(null)}
                aria-label={t('common.close')}
              >
                <X className="size-4" />
              </Button>
            </div>
          ) : (
            <>
              {link ? (
                <Link2 className="size-5 shrink-0 text-muted-foreground" />
              ) : (
                <Upload className="size-5 shrink-0 text-muted-foreground" />
              )}
              <Input
                value={link}
                onChange={(e) => setLink(e.target.value)}
                placeholder={dragging ? t('library.dropHere') : t('library.inputPlaceholder')}
                className="h-11 border-0 bg-transparent px-1 text-base shadow-none focus-visible:ring-0 dark:bg-transparent"
                data-testid="import-input"
              />
            </>
          )}
        </div>
        <div className="grid grid-cols-2 items-center gap-2 md:flex md:flex-nowrap">
          <Button
            variant="secondary"
            className="h-11 rounded-xl"
            onClick={pick}
            data-testid="choose-file"
          >
            <FolderOpen className="size-4" />
            {t('library.chooseFile')}
          </Button>
          <Select value={language} onValueChange={setLanguage}>
            <SelectTrigger
              className="h-11 w-full min-w-0 rounded-xl md:w-auto md:min-w-36"
              aria-label={t('library.videoLanguage')}
              data-testid="video-language"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {VIDEO_LANGUAGES.map((l) => (
                <SelectItem key={l.code} value={l.code} disabled={!l.local}>
                  {l.local
                    ? t(`languages.${l.code}`)
                    : t('languages.needsCloudKey', { language: t(`languages.${l.code}`) })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            className="h-11 flex-1 rounded-xl px-5 md:flex-none"
            onClick={() => void findClips()}
            disabled={busy || (!!file && !plan.valid)}
            data-testid="find-clips"
          >
            <Sparkles className="size-4" />
            {t('library.findClips')}
          </Button>
        </div>
      </div>
      {file ? <ImportPlan file={file} onRange={setPlan} /> : null}
      <AlertDialog open={askRights} onOpenChange={setAskRights}>
        <AlertDialogContent data-testid="rights-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('library.rightsTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('library.rightsBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmRights()} data-testid="rights-confirm">
              {t('library.rightsConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <LinkToolsDialog
        open={offerAddon}
        onClose={() => setOfferAddon(false)}
        onInstalled={() => {
          setOfferAddon(false)
          void importLink()
        }}
      />
    </section>
  )
}

function StatusBadge({ project }: { project: ProjectSummary }) {
  const { t } = useTranslation()
  if (project.status === 'ready') return null
  const icon =
    project.status === 'failed' ? (
      <AlertCircle className="size-3.5" />
    ) : (
      <Loader2 className="size-3.5 animate-spin" />
    )
  return (
    <Badge
      variant={project.status === 'failed' ? 'destructive' : 'secondary'}
      className="absolute top-2 left-2 gap-1 bg-background/90 text-foreground shadow-sm backdrop-blur"
    >
      {icon}
      {t(`library.status.${project.status}`)}
    </Badge>
  )
}

function useLiveProgress(project: ProjectSummary): { stage: string | null; progress: number } {
  const live = useApp((s) => s.progress[project.id])
  if (project.status === 'processing' && live) return { stage: live.stage, progress: live.progress }
  return { stage: project.stage, progress: project.progress ?? 0 }
}

function ProjectCard({
  project,
  onRename,
  onDelete,
}: {
  project: ProjectSummary
  onRename: () => void
  onDelete: () => void
}) {
  const { t } = useTranslation()
  const live = useLiveProgress(project)
  return (
    <article
      className="group relative overflow-hidden rounded-2xl border bg-card shadow-soft transition-shadow hover:shadow-md"
      data-testid="project-card"
    >
      <Link to="/projects/$projectId" params={{ projectId: project.id }} className="block">
        <div className="relative aspect-video bg-muted">
          {project.thumbnailUrl ? (
            <img src={project.thumbnailUrl} alt="" className="size-full object-cover" />
          ) : (
            <div className="flex size-full items-center justify-center bg-gradient-to-br from-muted to-accent">
              <Film className="size-8 text-muted-foreground/60" />
            </div>
          )}
          <StatusBadge project={project} />
          {project.durationSec != null ? (
            <span className="absolute right-2 bottom-2 rounded-md bg-black/70 px-1.5 py-0.5 text-xs font-medium text-white tabular-nums">
              {formatDuration(project.durationSec)}
            </span>
          ) : null}
        </div>
        <div className="space-y-1.5 p-3.5 pr-11">
          <h3 className="truncate text-sm font-semibold" title={project.name}>
            {project.name}
          </h3>
          {project.status === 'processing' || project.status === 'queued' ? (
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">
                {live.stage
                  ? t(`processing.stages.${live.stage}` as 'processing.stages.transcribe')
                  : t('library.status.queued')}
              </p>
              <Progress value={live.progress * 100} className="h-1.5" />
            </div>
          ) : project.status === 'failed' ? (
            <p className="line-clamp-2 text-xs text-destructive">
              {t(`errors.${(project.errorCode ?? 'generic') as 'generic'}`)}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t('library.clipsCount', { count: project.clipCount })}
            </p>
          )}
        </div>
      </Link>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="absolute right-2 bottom-2.5 size-8 text-muted-foreground"
            aria-label={t('common.more')}
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={onRename}>
            <Pencil /> {t('library.menu.rename')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void call('projects:showInFolder', { id: project.id })}>
            <FolderOpen /> {t('library.menu.showInFolder')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={onDelete}>
            <Trash2 /> {t('library.menu.delete')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </article>
  )
}

function EmptyState() {
  const { t } = useTranslation()
  return (
    <div
      className="flex flex-col items-center justify-center rounded-2xl border border-dashed px-6 py-16 text-center"
      data-testid="library-empty"
    >
      <div className="mb-4 flex size-14 items-center justify-center rounded-2xl bg-brand/10 text-brand">
        <Clapperboard className="size-7" />
      </div>
      <h2 className="text-lg font-semibold">{t('library.emptyTitle')}</h2>
      <p className="mt-1 max-w-sm text-sm text-muted-foreground">{t('library.emptyHint')}</p>
    </div>
  )
}

export function LibraryScreen() {
  const { t } = useTranslation()
  const projects = useApp((s) => s.projects)
  const loaded = useApp((s) => s.projectsLoaded)
  const [renaming, setRenaming] = useState<ProjectSummary | null>(null)
  const [newName, setNewName] = useState('')
  const [deleting, setDeleting] = useState<ProjectSummary | null>(null)

  const rename = async () => {
    if (!renaming || !newName.trim()) return
    try {
      await call('projects:rename', { id: renaming.id, name: newName.trim() })
      setRenaming(null)
    } catch (err) {
      toast.error(t(errorKey(err)))
    }
  }
  const remove = async () => {
    if (!deleting) return
    try {
      await call('projects:delete', { id: deleting.id })
    } catch (err) {
      toast.error(t(errorKey(err)))
    } finally {
      setDeleting(null)
    }
  }

  return (
    <div className="space-y-8" data-testid="screen-library">
      <div className="space-y-4">
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{t('library.title')}</h1>
        <ImportBar />
      </div>
      {loaded && projects.length === 0 ? (
        <EmptyState />
      ) : (
        <div className="grid grid-cols-1 gap-4 min-[520px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {projects.map((p) => (
            <ProjectCard
              key={p.id}
              project={p}
              onRename={() => {
                setRenaming(p)
                setNewName(p.name)
              }}
              onDelete={() => setDeleting(p)}
            />
          ))}
        </div>
      )}

      <Dialog open={!!renaming} onOpenChange={(o) => !o && setRenaming(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('common.rename')}</DialogTitle>
          </DialogHeader>
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void rename()}
            autoFocus
          />
          <DialogFooter>
            <Button variant="secondary" onClick={() => setRenaming(null)}>
              {t('common.cancel')}
            </Button>
            <Button onClick={() => void rename()}>{t('common.save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('common.delete')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('library.deleteConfirm', { name: deleting?.name ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void remove()}>
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
