/**
 * The Reframe panel (design.md "The Reframe panel", PLAN.md §5): the output format, the
 * segment switcher with "Reset to auto", the source frame with the draggable crop, the
 * layout of the segment, and the AI behavior for the whole clip.
 */
import {
  ASPECT_IDS,
  type AspectId,
  clampCenter,
  cropAspects,
  LAYOUT_KINDS,
  type LayoutKind,
  MAX_ZOOM,
  MIN_ZOOM,
  mapSpanToOutput,
  OUTPUT_SIZES,
} from '@veroclip/core'
import { ChevronLeft, ChevronRight, Loader2, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { CropView } from './crop-view'
import { useGesture } from './gesture'
import { usePlayer } from './player'
import { formatClock } from './preview-math'
import { replan } from './replan'
import { useEditor } from './store'
import { Hint, Section } from './ui'

/** i18next treats ':' as a namespace separator, so aspect ids map to plain keys. */
export const ASPECT_KEYS = { '9:16': 'vertical', '1:1': 'square', '4:5': 'portrait' } as const

export function ReframePanel() {
  const { t } = useTranslation()
  const layout = useEditor((s) => s.doc!.layout)
  const ranges = useEditor((s) => s.doc!.ranges)
  const media = useEditor((s) => s.data?.media ?? null)
  const selected = useEditor((s) => Math.min(s.selectedSegment, s.doc!.layout.segments.length - 1))
  const store = useEditor.getState
  const replanning = useEditor((s) => s.replanning)
  const replanFailed = useEditor((s) => s.replanFailed)
  const video = usePlayer((s) => s.video)
  const [activeCrop, setActiveCrop] = useState(0)
  const zoomGesture = useGesture()
  const seg = layout.segments[selected]
  const sourceSize = media
    ? { width: media.width, height: media.height }
    : video?.videoWidth
      ? { width: video.videoWidth, height: video.videoHeight }
      : null

  /** Selects a segment and moves the playhead to its first kept moment. */
  const goTo = (i: number) => {
    const s = layout.segments[i]
    if (!s) return
    const kept = mapSpanToOutput(ranges, s.start, s.end)[0]
    store().selectSegment(i)
    store().setPlayhead(kept ? kept.srcStart : s.start)
  }

  const crop = seg?.crops[Math.min(activeCrop, (seg?.crops.length ?? 1) - 1)]
  const cropIndex = Math.min(activeCrop, Math.max(0, (seg?.crops.length ?? 1) - 1))

  return (
    <div className="space-y-6">
      <Section title={t('editor.reframe.format')}>
        <ToggleGroup
          type="single"
          variant="outline"
          value={layout.aspect}
          onValueChange={(v) => v && store().setAspect(v as AspectId)}
          className="w-full"
          data-testid="reframe-format"
        >
          {ASPECT_IDS.map((a) => (
            <ToggleGroupItem
              key={a}
              value={a}
              className="h-auto min-h-8 flex-1 px-1 py-1 text-xs whitespace-normal"
            >
              {t(`editor.reframe.formats.${ASPECT_KEYS[a]}`)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </Section>

      {seg ? (
        <Section
          title={t('editor.reframe.segments')}
          action={
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={() => store().resetSegment(selected)}
              disabled={seg.source === 'auto'}
              data-testid="reset-segment"
            >
              <RotateCcw className="size-3.5" />
              {t('editor.reframe.resetToAuto')}
            </Button>
          }
        >
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="icon"
              className="size-8 shrink-0"
              aria-label={t('common.previous')}
              onClick={() => goTo(selected - 1)}
              disabled={selected <= 0}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <Select value={String(selected)} onValueChange={(v) => goTo(Number(v))}>
              <SelectTrigger className="h-8 min-w-0 flex-1" data-testid="segment-switcher">
                <SelectValue>
                  {t('editor.reframe.segmentShort', {
                    index: selected + 1,
                    count: layout.segments.length,
                    layout: t(`editor.reframe.layouts.${seg.layout}`),
                  })}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {layout.segments.map((s, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional
                  <SelectItem key={i} value={String(i)}>
                    {t('editor.reframe.segmentOption', {
                      index: i + 1,
                      count: layout.segments.length,
                      layout: t(`editor.reframe.layouts.${s.layout}`),
                      time: formatClock(mapSpanToOutput(ranges, s.start, s.end)[0]?.outStart ?? 0),
                    })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="icon"
              className="size-8 shrink-0"
              aria-label={t('common.next')}
              onClick={() => goTo(selected + 1)}
              disabled={selected >= layout.segments.length - 1}
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>

          {sourceSize ? (
            <CropView
              video={video}
              sourceSize={sourceSize}
              segmentIndex={selected}
              segment={seg}
              aspect={layout.aspect}
              activeCrop={cropIndex}
              onActiveCrop={setActiveCrop}
            />
          ) : (
            <div className="aspect-video w-full rounded-lg bg-muted" />
          )}

          {crop && sourceSize ? (
            <div className="flex items-center gap-3">
              <span className="w-16 shrink-0 text-sm">{t('editor.reframe.zoom')}</span>
              <Slider
                min={MIN_ZOOM}
                max={MAX_ZOOM}
                step={0.05}
                value={[crop.zoom ?? 1]}
                onValueChange={([z]) => {
                  zoomGesture.change()
                  const aspect = cropAspects(seg.layout, OUTPUT_SIZES[layout.aspect])[cropIndex]!
                  store().setCrop(
                    selected,
                    cropIndex,
                    clampCenter(sourceSize, aspect, { ...crop, zoom: z ?? 1 }),
                  )
                }}
                onValueCommit={() => zoomGesture.commit()}
                aria-label={t('editor.reframe.zoom')}
              />
              <span className="w-10 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                {`${(crop.zoom ?? 1).toFixed(1)}×`}
              </span>
            </div>
          ) : null}

          <div className="space-y-2 pt-1">
            <p className="text-sm">{t('editor.reframe.layout')}</p>
            <ToggleGroup
              type="single"
              variant="outline"
              value={seg.layout}
              onValueChange={(v) => v && store().setSegmentLayout(selected, v as LayoutKind)}
              className="w-full"
              data-testid="segment-layout"
            >
              {LAYOUT_KINDS.map((l) => (
                <ToggleGroupItem key={l} value={l} className="flex-1 text-xs">
                  {t(`editor.reframe.layouts.${l}`)}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <Button
              variant="link"
              size="sm"
              className="h-auto px-0 text-xs whitespace-normal"
              onClick={() => store().applyToShot(selected)}
              disabled={seg.shot === undefined}
            >
              {t('editor.reframe.applyToShot')}
            </Button>
          </div>
        </Section>
      ) : null}

      <Section title={t('editor.reframe.aiBehavior')}>
        <div className="space-y-2">
          <p className="text-sm">{t('editor.reframe.focus')}</p>
          <ToggleGroup
            type="single"
            variant="outline"
            value={replanning?.focus ?? layout.focus}
            onValueChange={(v) => {
              if (v && v !== layout.focus) void replan({ focus: v as 'speaker' | 'everyone' })
            }}
            disabled={replanning !== null}
            className="w-full"
            data-testid="reframe-focus"
          >
            <ToggleGroupItem value="everyone" className="flex-1 text-xs">
              {t('editor.reframe.focusEveryone')}
            </ToggleGroupItem>
            <ToggleGroupItem value="speaker" className="flex-1 text-xs">
              {t('editor.reframe.focusSpeaker')}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
        <div className="space-y-2">
          <p className="text-sm">{t('editor.reframe.allowedLayouts')}</p>
          <ToggleGroup
            type="multiple"
            variant="outline"
            value={replanning?.allowed ?? layout.allowed}
            onValueChange={(v) => {
              if (v.length) void replan({ allowed: v as LayoutKind[] })
            }}
            disabled={replanning !== null}
            className="w-full"
            data-testid="reframe-allowed"
          >
            {LAYOUT_KINDS.map((l) => (
              <ToggleGroupItem key={l} value={l} className="flex-1 text-xs">
                {t(`editor.reframe.layouts.${l}`)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        {replanning ? (
          <p
            role="status"
            className="flex items-start gap-2 text-xs text-muted-foreground"
            data-testid="reframe-replanning"
          >
            <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin" aria-hidden />
            {t(
              replanning.focus === 'speaker'
                ? 'editor.reframe.replanningSpeaker'
                : 'editor.reframe.replanning',
            )}
          </p>
        ) : replanFailed ? (
          <p
            role="alert"
            className="text-xs text-destructive"
            data-testid="reframe-replan-failed"
            data-reason={replanFailed}
          >
            {t(
              replanFailed === 'generic'
                ? 'editor.reframe.replanFailed'
                : (`errors.${replanFailed}` as const),
            )}
          </p>
        ) : null}
        <Hint>{t('editor.reframe.aiHint')}</Hint>
      </Section>
    </div>
  )
}
