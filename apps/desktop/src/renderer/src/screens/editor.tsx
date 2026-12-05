/**
 * The clip editor (design.md §4, PLAN.md §5), always dark: top bar (back, clip switcher,
 * undo/redo, Export), the live 9:16 preview with the tool rail, the active tool's panel
 * (right on wide windows, a bottom sheet below 768 px) and the timeline (wide only).
 *
 * The document lives in the editor store (undoable); edits autosave. The playhead is a
 * SOURCE time in the store; the preview follows it, and reports every frame back.
 */
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { getTemplate, layoutCaptions, layoutToAss } from '@veroclip/captions'
import {
  type ClipsFile,
  OUTPUT_SIZES,
  outputDuration,
  outputToSource,
  sourceToOutputClamped,
} from '@veroclip/core'
import {
  ArrowLeft,
  Captions,
  Check,
  ChevronDown,
  CloudAlert,
  Crop,
  Download,
  Keyboard,
  Loader2,
  MoreHorizontal,
  PanelBottomClose,
  PanelBottomOpen,
  Pause,
  Pencil,
  Play,
  Redo2,
  Scissors,
  SplitSquareHorizontal,
  Trash2,
  Undo2,
} from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { useStore } from 'zustand'
import { ExportDialog } from '@/components/export-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { useSaveStatus } from '@/editor/autosave'
import { CaptionDrag } from '@/editor/caption-drag'
import { localTextEdits } from '@/editor/caption-text'
import { CaptionsPanel } from '@/editor/captions-panel'
import { ClipPreview, type ClipPreviewHandle } from '@/editor/clip-preview'
import { player, usePlayer } from '@/editor/player'
import { fitAspect, formatClock } from '@/editor/preview-math'
import { ReframePanel } from '@/editor/reframe-panel'
import { autosaver } from '@/editor/saver'
import { deleteSelection, useEditorShortcuts } from '@/editor/shortcuts'
import { redo, type Tool, undo, useEditor } from '@/editor/store'
import { Timeline, TimelineZoom } from '@/editor/timeline'
import { TrimPanel } from '@/editor/trim-panel'
import { useForcedTheme } from '@/hooks/use-theme'
import { call, errorKey } from '@/lib/api'
import { useApp } from '@/lib/stores'
import { cn } from '@/lib/utils'

const TOOLS: { id: Tool; icon: typeof Scissors }[] = [
  { id: 'trim', icon: Scissors },
  { id: 'reframe', icon: Crop },
  { id: 'captions', icon: Captions },
]

const ASPECT_RATIO = { '9:16': 9 / 16, '1:1': 1, '4:5': 4 / 5 } as const

declare global {
  interface Window {
    /** Test-only hooks of the editor (VEROCLIP_TEST=1): the parity check and e2e tests. */
    __veroclipEditor?: {
      /** Seeks the preview to an OUTPUT time (paused) and resolves once it's drawn. */
      seekOutput(t: number): Promise<void>
      /** The preview canvas's pixels (RGBA, base64), without captions. */
      canvasPixels(): { width: number; height: number; rgba: string } | null
      outputTime(): number
      flush(): Promise<void>
    }
  }
}

function previewUrl(projectId: string): string {
  return `veroclip-media://project/${encodeURIComponent(projectId)}/media/preview.mp4`
}

/** The largest box of the output's aspect that fits the area (measured). */
function useFitBox(aspect: number) {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () =>
      setSize(fitAspect({ width: el.clientWidth, height: el.clientHeight }, aspect))
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [aspect])
  return { ref, size }
}

export function EditorScreen() {
  const { t } = useTranslation()
  const { projectId, clipId } = useParams({ from: '/projects/$projectId/clips/$clipId' })
  const ready = useEditor((s) => s.projectId === projectId && s.clipId === clipId && !!s.doc)
  const [error, setError] = useState<unknown>(null)
  const [wordOffset, setWordOffset] = useState(0)

  // Always dark, including menus and dialogs (portalled outside this tree).
  useEffect(() => {
    useForcedTheme.setState({ forced: 'dark' })
    return () => useForcedTheme.setState({ forced: null })
  }, [])

  useEffect(() => {
    let alive = true
    setError(null)
    Promise.all([
      call('clips:editorData', { projectId, clipId }),
      call('clips:wordOffset', { projectId, clipId }).catch(() => 0),
    ]).then(
      ([data, offset]) => {
        if (!alive) return
        useEditor.getState().open(projectId, clipId, data)
        autosaver.start(projectId, clipId, useEditor.getState().doc!)
        setWordOffset(offset)
      },
      (err: unknown) => alive && setError(err),
    )
    return () => {
      alive = false
      // Leaving the clip (back, another clip, closing): write what's pending now.
      autosaver.flush().catch((err: unknown) => toast.error(t(errorKey(err))))
    }
  }, [projectId, clipId, t])

  // Every document change schedules a save.
  useEffect(
    () =>
      useEditor.subscribe((s, prev) => {
        if (s.revision !== prev.revision && s.revision > 0) autosaver.schedule()
      }),
    [],
  )
  useEffect(() => {
    const onUnload = () => void autosaver.flush().catch(() => {})
    window.addEventListener('beforeunload', onUnload)
    return () => window.removeEventListener('beforeunload', onUnload)
  }, [])

  useEditorShortcuts(ready)

  return (
    <div
      className="dark flex h-full flex-col bg-background text-foreground"
      data-testid="screen-editor"
    >
      {error ? (
        <EditorError projectId={projectId} error={error} />
      ) : !ready ? (
        <div className="flex flex-1 items-center justify-center text-muted-foreground">
          <Loader2 className="size-6 animate-spin" aria-label={t('common.loading')} />
        </div>
      ) : (
        <EditorBody projectId={projectId} clipId={clipId} wordOffset={wordOffset} />
      )}
    </div>
  )
}

function EditorError({ projectId, error }: { projectId: string; error: unknown }) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
      <p className="max-w-sm text-sm text-muted-foreground">{t(errorKey(error))}</p>
      <Button variant="secondary" asChild>
        <Link to="/projects/$projectId" params={{ projectId }}>
          <ArrowLeft className="size-4" />
          {t('editor.backToClips')}
        </Link>
      </Button>
    </div>
  )
}

function EditorBody({
  projectId,
  clipId,
  wordOffset,
}: {
  projectId: string
  clipId: string
  wordOffset: number
}) {
  const { t } = useTranslation()
  const tool = useEditor((s) => s.tool)
  const setTool = useEditor((s) => s.setTool)
  const [timelineOpen, setTimelineOpen] = useState(true)
  const isTest = useApp((s) => s.info?.isTest ?? false)

  return (
    <>
      <TopBar projectId={projectId} clipId={clipId} />
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="flex h-[44%] min-h-0 shrink-0 items-stretch gap-2 p-2 sm:p-3 md:h-auto md:flex-1 md:gap-3 md:p-5">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center gap-2">
            <PreviewArea projectId={projectId} wordOffset={wordOffset} isTest={isTest} />
            <PlayControls className={cn(timelineOpen && 'md:hidden')} />
          </div>
          <nav
            className="flex shrink-0 flex-col gap-1.5 self-center rounded-xl border bg-card p-1.5"
            aria-label={t('editor.toolsLabel')}
          >
            {TOOLS.map(({ id, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTool(id)}
                aria-pressed={tool === id}
                className={cn(
                  'flex w-[4.25rem] flex-col items-center gap-1 rounded-lg px-0.5 py-2 text-[10.5px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground sm:w-[4.5rem] sm:text-[11px]',
                  tool === id && 'bg-accent text-foreground',
                )}
                data-testid={`tool-${id}`}
              >
                <Icon className={cn('size-5', tool === id && 'text-brand')} />
                <span className="max-w-full text-center leading-tight break-words">
                  {t(`editor.tools.${id}`)}
                </span>
              </button>
            ))}
          </nav>
        </div>
        <aside
          className="min-h-0 flex-1 overflow-y-auto rounded-t-2xl border-t bg-card/60 p-4 md:w-[340px] md:flex-none md:rounded-none md:border-t-0 md:border-l lg:w-[380px]"
          data-testid="tool-panel"
        >
          <h2 className="mb-4 text-base font-semibold">{t(`editor.tools.${tool}`)}</h2>
          {tool === 'trim' ? (
            <TrimPanel />
          ) : tool === 'reframe' ? (
            <ReframePanel />
          ) : (
            <CaptionsPanel wordOffset={wordOffset} />
          )}
        </aside>
      </div>
      <div className="hidden shrink-0 border-t md:block">
        <TimelineToolbar open={timelineOpen} onToggle={() => setTimelineOpen((o) => !o)} />
        {timelineOpen ? (
          <div className="px-3 pb-2">
            <Timeline wordOffset={wordOffset} />
          </div>
        ) : null}
      </div>
    </>
  )
}

// ─── Top bar ─────────────────────────────────────────────────────────────────────

function SaveIndicator() {
  const { t } = useTranslation()
  const status = useSaveStatus((s) => s.status)
  const icon =
    status === 'saved' ? (
      <Check className="size-3.5" />
    ) : status === 'error' ? (
      <CloudAlert className="size-3.5 text-destructive" />
    ) : (
      <Loader2 className="size-3.5 animate-spin" />
    )
  return (
    <span
      className="hidden items-center gap-1 text-xs text-muted-foreground lg:inline-flex"
      data-testid="save-status"
      data-status={status}
    >
      {icon}
      {t(`editor.save.${status}`)}
    </span>
  )
}

function TopBar({ projectId, clipId }: { projectId: string; clipId: string }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const project = useApp((s) => s.projects.find((p) => p.id === projectId))
  const data = useEditor((s) => s.data!)
  const title = useEditor((s) => s.doc!.title)
  const aspect = useEditor((s) => s.doc!.layout.aspect)
  const canUndo = useStore(useEditor.temporal, (s) => s.pastStates.length > 0)
  const canRedo = useStore(useEditor.temporal, (s) => s.futureStates.length > 0)
  const [clips, setClips] = useState<ClipsFile | null>(null)
  const [exporting, setExporting] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [shortcuts, setShortcuts] = useState(false)

  useEffect(() => {
    let alive = true
    void call('projects:clips', { id: projectId }).then((c) => alive && setClips(c))
    return () => {
      alive = false
    }
  }, [projectId])
  const titleOf = (id: string) => clips?.clips.find((c) => c.id === id)?.title ?? ''

  const openExport = async () => {
    try {
      await autosaver.flush()
      setExporting(true)
    } catch (err) {
      toast.error(t(errorKey(err)))
    }
  }

  return (
    <header className="flex h-14 shrink-0 items-center gap-1 border-b px-2 sm:gap-2 sm:px-3">
      <Button variant="ghost" size="icon" asChild aria-label={t('common.back')}>
        <Link to="/projects/$projectId" params={{ projectId }} data-testid="editor-back">
          <ArrowLeft className="size-5" />
        </Link>
      </Button>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium" title={title}>
            {title}
          </p>
          <p className="hidden truncate text-xs text-muted-foreground sm:block">{project?.name}</p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="secondary"
              size="sm"
              className="h-7 shrink-0 px-2"
              data-testid="clip-switcher"
            >
              {t('editor.clipSwitcher', { rank: data.rank })}
              <ChevronDown className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-80 w-72 overflow-y-auto">
            <DropdownMenuRadioGroup
              value={clipId}
              onValueChange={(id) =>
                void navigate({
                  to: '/projects/$projectId/clips/$clipId',
                  params: { projectId, clipId: id },
                })
              }
            >
              {data.clipIds.map((id, i) => (
                <DropdownMenuRadioItem key={id} value={id} className="gap-2">
                  <span className="w-7 shrink-0 text-muted-foreground tabular-nums">{`#${i + 1}`}</span>
                  <span className="truncate">{id === clipId ? title : titleOf(id)}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <SaveIndicator />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="hidden sm:inline-flex"
            aria-label={t('common.more')}
          >
            <MoreHorizontal className="size-5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setRenaming(true)}>
            <Pencil className="size-4" />
            {t('editor.renameClip')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setShortcuts(true)}>
            <Keyboard className="size-4" />
            {t('editor.shortcuts.title')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t('common.undo')}
        onClick={undo}
        disabled={!canUndo}
        data-testid="undo"
      >
        <Undo2 className="size-5" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t('common.redo')}
        onClick={redo}
        disabled={!canRedo}
        data-testid="redo"
      >
        <Redo2 className="size-5" />
      </Button>
      <Button className="ml-1" onClick={() => void openExport()} data-testid="editor-export">
        <Download className="size-4" />
        <span className="hidden sm:inline">{t('common.export')}</span>
      </Button>
      <ExportDialog
        projectId={projectId}
        clipIds={[clipId]}
        titles={{ [clipId]: title }}
        open={exporting}
        onOpenChange={setExporting}
        aspect={aspect}
      />
      <RenameDialog open={renaming} onOpenChange={setRenaming} />
      <ShortcutsDialog open={shortcuts} onOpenChange={setShortcuts} />
    </header>
  )
}

function RenameDialog({ open, onOpenChange }: { open: boolean; onOpenChange(o: boolean): void }) {
  const { t } = useTranslation()
  const [value, setValue] = useState('')
  useEffect(() => {
    if (open) setValue(useEditor.getState().doc?.title ?? '')
  }, [open])
  const save = () => {
    const v = value.trim()
    if (v) useEditor.getState().setTitle(v.slice(0, 300))
    onOpenChange(false)
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('editor.renameClip')}</DialogTitle>
          <DialogDescription>{t('editor.renameHint')}</DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          value={value}
          maxLength={300}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && save()}
          aria-label={t('editor.renameClip')}
        />
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button onClick={save}>{t('common.save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange(o: boolean): void
}) {
  const { t } = useTranslation()
  const mac = navigator.userAgent.includes('Mac')
  const mod = mac ? '⌘' : 'Ctrl'
  const rows: [string, string][] = [
    [t('editor.shortcuts.space'), t('editor.shortcuts.playPause')],
    ['← / →', t('editor.shortcuts.frame')],
    ['Shift + ← / →', t('editor.shortcuts.second')],
    ['S', t('editor.shortcuts.split')],
    [t('editor.shortcuts.delete'), t('editor.shortcuts.remove')],
    [`${mod} + Z`, t('common.undo')],
    [`Shift + ${mod} + Z`, t('common.redo')],
  ]
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('editor.shortcuts.title')}</DialogTitle>
        </DialogHeader>
        <dl className="space-y-2 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-4">
              <dt className="text-muted-foreground">{v}</dt>
              <dd>
                <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">{k}</kbd>
              </dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  )
}

// ─── Preview ─────────────────────────────────────────────────────────────────────

function PreviewArea({
  projectId,
  wordOffset,
  isTest,
}: {
  projectId: string
  wordOffset: number
  isTest: boolean
}) {
  const { t } = useTranslation()
  const doc = useEditor((s) => s.doc!)
  const data = useEditor((s) => s.data!)
  const handle = useRef<ClipPreviewHandle | null>(null)
  const fromPlayer = useRef(false)
  const [failed, setFailed] = useState(false)
  const { ref, size } = useFitBox(ASPECT_RATIO[doc.layout.aspect])

  // One layout for both the captions drawn (ASS) and the box that moves them.
  const captions = useMemo(() => {
    const c = doc.captions
    if (!c?.enabled || !data.words.length) return null
    const template = getTemplate(c.templateId)
    const layout = layoutCaptions({
      template,
      style: c.style,
      words: data.words,
      ranges: doc.ranges,
      output: OUTPUT_SIZES[doc.layout.aspect],
      keywords: data.clip.keywords,
      textEdits: localTextEdits(c.textEdits, wordOffset, data.words.length),
    })
    return { layout, ass: layoutToAss(layout, { template }) }
  }, [doc.captions, doc.ranges, doc.layout.aspect, data, wordOffset])

  // The store's playhead drives the preview: a seek from anywhere moves the video.
  useEffect(() => {
    let last = useEditor.getState().playhead
    return useEditor.subscribe((s) => {
      if (s.playhead === last) return
      last = s.playhead
      if (!fromPlayer.current) void handle.current?.seekSource(s.playhead)
    })
  }, [])

  const setRef = useCallback((h: ClipPreviewHandle | null) => {
    handle.current = h
    player.attach(h)
  }, [])
  const onTime = useCallback((t: number) => {
    fromPlayer.current = true
    useEditor.getState().setPlayhead(t)
    fromPlayer.current = false
  }, [])
  const onPlayingChange = useCallback((playing: boolean) => usePlayer.setState({ playing }), [])
  const onVideo = useCallback((video: HTMLVideoElement | null) => usePlayer.setState({ video }), [])
  useEffect(
    () => () => {
      player.attach(null)
      usePlayer.setState({ playing: false, video: null })
    },
    [],
  )

  // Test hooks: seek by output time and read the canvas (parity check, e2e).
  useEffect(() => {
    if (!isTest) return
    window.__veroclipEditor = {
      async seekOutput(t) {
        const s = useEditor.getState()
        const ranges = s.doc!.ranges
        handle.current?.pause()
        const src = outputToSource(ranges, t)
        fromPlayer.current = true
        s.setPlayhead(src)
        fromPlayer.current = false
        await handle.current?.seekSource(src)
      },
      canvasPixels() {
        const c = handle.current?.canvas()
        const ctx = c?.getContext('2d')
        if (!c || !ctx) return null
        const bytes = ctx.getImageData(0, 0, c.width, c.height).data
        let bin = ''
        for (let i = 0; i < bytes.length; i += 0x8000) {
          bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
        }
        return { width: c.width, height: c.height, rgba: btoa(bin) }
      },
      outputTime() {
        const s = useEditor.getState()
        return sourceToOutputClamped(s.doc!.ranges, s.playhead)
      },
      flush: () => autosaver.flush(),
    }
    return () => {
      delete window.__veroclipEditor
    }
  }, [isTest])

  return (
    <div ref={ref} className="flex min-h-0 w-full flex-1 items-center justify-center">
      <div
        className="relative overflow-hidden rounded-xl bg-black shadow-2xl"
        style={{ width: size.width, height: size.height }}
        data-testid="preview"
      >
        {failed ? (
          <div className="absolute inset-0 flex items-center justify-center bg-gradient-to-b from-zinc-700 to-zinc-900 p-4 text-center text-xs text-white/80">
            {t('editor.previewMissing')}
          </div>
        ) : (
          <ClipPreview
            ref={setRef}
            src={previewUrl(projectId)}
            sourceSize={data.media ? { width: data.media.width, height: data.media.height } : null}
            fps={data.media?.fps}
            ranges={doc.ranges}
            layout={doc.layout}
            ass={captions?.ass ?? null}
            startAt={useEditor.getState().playhead}
            onTime={onTime}
            onPlayingChange={onPlayingChange}
            onVideo={onVideo}
            onError={() => setFailed(true)}
            className="size-full"
          />
        )}
        {captions && !failed ? <CaptionDrag layout={captions.layout} size={size} /> : null}
      </div>
    </div>
  )
}

function PlayButton({ className }: { className?: string }) {
  const { t } = useTranslation()
  const playing = usePlayer((s) => s.playing)
  return (
    <Button
      variant="secondary"
      size="icon"
      className={cn('rounded-full', className)}
      aria-label={playing ? t('editor.pause') : t('editor.play')}
      onClick={() => player.toggle()}
      data-testid="play-toggle"
    >
      {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
    </Button>
  )
}

function Clock() {
  const ranges = useEditor((s) => s.doc!.ranges)
  const now = useEditor((s) => sourceToOutputClamped(s.doc!.ranges, s.playhead))
  return (
    <span className="text-xs text-muted-foreground tabular-nums" data-testid="output-time">
      {`${formatClock(now)} / ${formatClock(outputDuration(ranges))}`}
    </span>
  )
}

function PlayControls({ className }: { className?: string }) {
  return (
    <div className={cn('flex shrink-0 items-center gap-3', className)}>
      <PlayButton />
      <Clock />
    </div>
  )
}

function ToolbarButton({
  label,
  onClick,
  children,
  testId,
}: {
  label: string
  onClick(): void
  children: ReactNode
  testId?: string
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-8"
      aria-label={label}
      title={label}
      onClick={onClick}
      data-testid={testId}
    >
      {children}
    </Button>
  )
}

function TimelineToolbar({ open, onToggle }: { open: boolean; onToggle(): void }) {
  const { t } = useTranslation()
  const splitAtPlayhead = useEditor((s) => s.splitAtPlayhead)
  return (
    <div className="flex h-11 items-center gap-2 px-3">
      <div className="flex flex-1 items-center gap-1">
        <ToolbarButton label={t('editor.timeline.split')} onClick={splitAtPlayhead} testId="split">
          <SplitSquareHorizontal className="size-4" />
        </ToolbarButton>
        <ToolbarButton label={t('editor.timeline.delete')} onClick={deleteSelection}>
          <Trash2 className="size-4" />
        </ToolbarButton>
      </div>
      {open ? <PlayControls /> : null}
      <div className="flex flex-1 items-center justify-end gap-2">
        {open ? <TimelineZoom /> : null}
        <Button
          variant="ghost"
          size="sm"
          className="h-8 text-xs text-muted-foreground"
          onClick={onToggle}
          data-testid="toggle-timeline"
        >
          {open ? <PanelBottomClose className="size-4" /> : <PanelBottomOpen className="size-4" />}
          {open ? t('editor.hideTimeline') : t('editor.showTimeline')}
        </Button>
      </div>
    </div>
  )
}
