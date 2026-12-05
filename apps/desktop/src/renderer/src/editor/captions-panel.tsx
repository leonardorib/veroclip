/**
 * The Captions panel (design.md "The Captions panel", D-013): an on/off switch and three
 * tabs. Text: the clip's caption words, editable one by one (edits keep the timings).
 * Presets: one tile per template, drawn with the real caption fonts. Style: the
 * template's style fields, stored as overrides validated by `StyleOverridesSchema`.
 */
import {
  type CaptionStyle,
  type Color,
  DEFAULT_TEMPLATE_ID,
  FONT_FAMILIES,
  type FontFamilyId,
  getTemplate,
  resolveFontFace,
  resolveStyle,
  StyleOverridesSchema,
  TEMPLATES,
} from '@veroclip/captions'
import { type CaptionSettings, sentenceState } from '@veroclip/core'
import { Check, RotateCcw } from 'lucide-react'
import { type CSSProperties, type KeyboardEvent, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { call, errorKey } from '@/lib/api'
import { loadCaptionFonts } from '@/lib/caption-fonts'
import { cn } from '@/lib/utils'
import { withTextEdit, wordText } from './caption-text'
import { useGesture } from './gesture'
import { autosaver } from './saver'
import { useEditor } from './store'
import { Hint, Row, Section } from './ui'

const DEFAULT_CAPTIONS: CaptionSettings = {
  enabled: true,
  templateId: DEFAULT_TEMPLATE_ID,
  style: {},
  textEdits: {},
}

function useCaptions(): CaptionSettings {
  return useEditor((s) => s.doc?.captions ?? DEFAULT_CAPTIONS)
}

export function CaptionsPanel({ wordOffset }: { wordOffset: number }) {
  const { t } = useTranslation()
  const captions = useCaptions()
  const setCaptions = useEditor((s) => s.setCaptions)
  const [tab, setTab] = useState('presets')
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between rounded-lg border bg-card px-3 py-2">
        <Label htmlFor="captions-on">{t('editor.captions.enabled')}</Label>
        <Switch
          id="captions-on"
          checked={captions.enabled}
          onCheckedChange={(enabled) => setCaptions({ enabled })}
          data-testid="captions-enabled"
        />
      </div>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="w-full">
          <TabsTrigger value="text">{t('editor.captions.tabs.text')}</TabsTrigger>
          <TabsTrigger value="presets">{t('editor.captions.tabs.presets')}</TabsTrigger>
          <TabsTrigger value="style">{t('editor.captions.tabs.style')}</TabsTrigger>
        </TabsList>
        <TabsContent value="text" className="pt-2">
          <TextTab wordOffset={wordOffset} />
        </TabsContent>
        <TabsContent value="presets" className="pt-2">
          <PresetsTab />
        </TabsContent>
        <TabsContent value="style" className="pt-2">
          <StyleTab />
        </TabsContent>
      </Tabs>
      <ApplyToAll />
    </div>
  )
}

// ─── Text ────────────────────────────────────────────────────────────────────────

function wordIndexAt(words: readonly { start: number; end: number }[], t: number): number {
  let lo = 0
  let hi = words.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    // A little lead, so a playhead just before a word (a clip start) shows it.
    if (words[mid]!.start <= t + 0.05) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return found >= 0 && t < words[found]!.end + 0.25 ? found : -1
}

function TextTab({ wordOffset }: { wordOffset: number }) {
  const { t } = useTranslation()
  const captions = useCaptions()
  const setCaptions = useEditor((s) => s.setCaptions)
  const words = useEditor((s) => s.data?.words ?? [])
  const sentences = useEditor((s) => s.sentences)
  const ranges = useEditor((s) => s.doc!.ranges)
  const activeWord = useEditor((s) => wordIndexAt(s.data?.words ?? [], s.playhead))
  const [editing, setEditing] = useState<number | null>(null)
  const [draft, setDraft] = useState('')
  const kept = useMemo(
    () => sentences.filter((s) => sentenceState(ranges, s) === 'kept'),
    [sentences, ranges],
  )
  const edits = captions.textEdits
  const editedHere = kept.some((s) => {
    for (let i = s.firstWord; i <= s.lastWord; i++)
      if (Object.hasOwn(edits, String(i + wordOffset))) return true
    return false
  })

  const begin = (i: number) => {
    setEditing(i)
    setDraft(wordText(edits, words, wordOffset, i))
  }
  const commit = () => {
    if (editing === null) return
    const next = withTextEdit(edits, words, wordOffset, editing, draft)
    if (JSON.stringify(next) !== JSON.stringify(edits)) setCaptions({ textEdits: next })
    setEditing(null)
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') commit()
    else if (e.key === 'Escape') setEditing(null)
  }
  const resetHere = () => {
    const next = { ...edits }
    for (const s of kept)
      for (let i = s.firstWord; i <= s.lastWord; i++) delete next[String(i + wordOffset)]
    setCaptions({ textEdits: next })
  }

  if (!kept.length) return <Hint>{t('editor.trim.noTranscript')}</Hint>
  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <Hint>{t('editor.captions.textHint')}</Hint>
        {editedHere ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 shrink-0 px-2 text-xs text-muted-foreground"
            onClick={resetHere}
          >
            <RotateCcw className="size-3.5" />
            {t('editor.captions.resetText')}
          </Button>
        ) : null}
      </div>
      <div className="space-y-2" data-testid="caption-text">
        {kept.map((s) => (
          <p key={s.index} className="flex flex-wrap gap-x-1 gap-y-1 text-sm leading-relaxed">
            {Array.from({ length: s.lastWord - s.firstWord + 1 }, (_, k) => {
              const i = s.firstWord + k
              if (editing === i) {
                return (
                  <Input
                    key={i}
                    autoFocus
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={commit}
                    onKeyDown={onKey}
                    onFocus={(e) => e.target.select()}
                    className="h-7 w-auto px-1.5 text-sm"
                    style={{ width: `${Math.max(4, draft.length + 2)}ch` }}
                    aria-label={t('editor.captions.editWord')}
                    data-testid="caption-word-input"
                  />
                )
              }
              const text = wordText(edits, words, wordOffset, i)
              const edited = Object.hasOwn(edits, String(i + wordOffset))
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => begin(i)}
                  className={cn(
                    'rounded px-0.5 hover:bg-accent',
                    i === activeWord && 'bg-brand/25',
                    edited && 'underline decoration-brand decoration-dotted underline-offset-4',
                    !text && 'text-muted-foreground',
                  )}
                  data-testid="caption-word"
                >
                  {text || '—'}
                </button>
              )
            })}
          </p>
        ))}
      </div>
    </div>
  )
}

// ─── Presets ─────────────────────────────────────────────────────────────────────

/** A caption style drawn in CSS with the bundled fonts: a static stand-in for the real look. */
function CaptionSample({
  style,
  words,
  scale,
}: {
  style: CaptionStyle
  words: string[]
  scale: number
}) {
  const face = resolveFontFace(style.fontFamily, style.fontWeight)
  const px = (n: number) => `${Math.max(0, n * scale)}px`
  const base: CSSProperties = {
    fontFamily: `"${face.family}"`,
    fontSize: px(style.fontSize),
    lineHeight: style.lineSpacing,
    textTransform: style.uppercase ? 'uppercase' : 'none',
    color: style.textColor,
    WebkitTextStroke: style.outlineWidth
      ? `${px(style.outlineWidth * 2)} ${style.outlineColor}`
      : undefined,
    paintOrder: 'stroke fill',
    textShadow: style.shadowDepth
      ? `${px(style.shadowDepth)} ${px(style.shadowDepth)} 0 ${style.shadowColor}`
      : undefined,
  }
  const active = Math.min(1, words.length - 1)
  return (
    <span
      className="inline-block max-w-full text-center"
      style={{
        ...base,
        background: style.backgroundColor ?? undefined,
        padding: style.backgroundColor ? `${px(style.boxPadding / 2)} ${px(style.boxPadding)}` : 0,
        borderRadius: px(style.boxRadius),
      }}
    >
      {words.map((w, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed sample; the active word is positional
        <span key={i}>
          {i > 0 ? ' ' : null}
          <span
            style={
              i === active
                ? {
                    color: style.highlightColor ?? style.textColor,
                    background: style.highlightBoxColor ?? undefined,
                    borderRadius: px(style.boxRadius),
                    padding: style.highlightBoxColor ? `0 ${px(style.boxPadding / 2)}` : undefined,
                  }
                : undefined
            }
          >
            {w}
          </span>
        </span>
      ))}
    </span>
  )
}

function PresetsTab() {
  const { t } = useTranslation()
  const captions = useCaptions()
  const setCaptions = useEditor((s) => s.setCaptions)
  const [fontsReady, setFontsReady] = useState(false)
  useEffect(() => {
    let alive = true
    void loadCaptionFonts().then(() => alive && setFontsReady(true))
    return () => {
      alive = false
    }
  }, [])
  const sample = t('editor.captions.sample').split(' ')
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2" data-testid="caption-presets">
        {TEMPLATES.map((tpl) => {
          const selected = captions.templateId === tpl.id
          const words =
            tpl.style.wordsPerPage === 1 ? [sample[1] ?? sample[0]!] : sample.slice(0, 3)
          return (
            <button
              key={tpl.id}
              type="button"
              onClick={() => setCaptions({ templateId: tpl.id, style: {} })}
              className={cn(
                'relative flex aspect-[4/3] flex-col items-center justify-center gap-2 overflow-hidden rounded-lg border bg-gradient-to-b from-zinc-700 to-zinc-900 p-2 transition-colors hover:border-foreground/40',
                selected && 'border-brand ring-2 ring-brand/50',
              )}
              aria-pressed={selected}
              data-testid={`preset-${tpl.id}`}
            >
              <span className={cn('transition-opacity', fontsReady ? 'opacity-100' : 'opacity-0')}>
                <CaptionSample style={tpl.style} words={words} scale={0.18} />
              </span>
              <span className="absolute bottom-1 left-2 text-[11px] font-medium text-white/80">
                {t(tpl.nameKey as 'captions.templates.karaoke')}
              </span>
              {selected ? (
                <Check className="absolute top-1.5 right-1.5 size-4 rounded-full bg-brand p-0.5 text-brand-foreground" />
              ) : null}
            </button>
          )
        })}
      </div>
      <Hint>{t('editor.captions.presetHint')}</Hint>
    </div>
  )
}

// ─── Style ───────────────────────────────────────────────────────────────────────

function useStyleEdit() {
  const captions = useCaptions()
  const setCaptions = useEditor((s) => s.setCaptions)
  const template = getTemplate(captions.templateId)
  const style = resolveStyle(template, captions.style)
  const set = (patch: Partial<CaptionStyle>) => {
    const parsed = StyleOverridesSchema.safeParse({ ...captions.style, ...patch })
    if (parsed.success) setCaptions({ style: parsed.data })
  }
  const reset = () => setCaptions({ style: {} })
  return { style, template, set, reset, edited: Object.keys(captions.style).length > 0 }
}

/**
 * The keyword color offered when it's turned on (no template marks keywords): green, or
 * yellow when the spoken word is already green-ish, so the two stay apart.
 */
function keywordSuggestion(highlight: Color | null): Color {
  const green = '#5CF08A'
  const yellow = '#FFD43B'
  if (!highlight) return green
  const rgb = (c: string) => [1, 3, 5].map((i) => Number.parseInt(c.slice(i, i + 2), 16))
  const dist = (a: string, b: string) => {
    const [x, y] = [rgb(a), rgb(b)]
    return x.reduce((sum, v, i) => sum + (v - y[i]!) ** 2, 0)
  }
  return dist(highlight, green) >= dist(highlight, yellow) ? green : yellow
}

/** A color well; keeps the color's alpha (e.g. a translucent shadow) when the hue changes. */
function ColorField({
  value,
  onChange,
  label,
}: {
  value: Color
  onChange(c: Color): void
  label: string
}) {
  const alpha = value.length === 9 ? value.slice(7) : ''
  return (
    <input
      type="color"
      aria-label={label}
      value={value.slice(0, 7).toLowerCase()}
      onChange={(e) => onChange(`${e.target.value}${alpha}`.toUpperCase())}
      className="h-7 w-9 cursor-pointer rounded-md border bg-transparent p-0.5"
    />
  )
}

/** A color that can be turned off (`null`), e.g. the box behind the spoken word. */
function OptionalColor({
  label,
  value,
  fallback,
  onChange,
}: {
  label: string
  value: Color | null
  fallback: Color
  onChange(c: Color | null): void
}) {
  return (
    <Row label={label}>
      {value ? <ColorField value={value} onChange={onChange} label={label} /> : null}
      <Switch
        checked={value !== null}
        onCheckedChange={(on) => onChange(on ? fallback : null)}
        aria-label={label}
      />
    </Row>
  )
}

function SliderRow({
  label,
  value,
  min,
  max,
  step = 1,
  unit = '',
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  onChange(v: number): void
}) {
  const g = useGesture()
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-sm">
        <span>{label}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{`${Math.round(value * 10) / 10}${unit}`}</span>
      </div>
      <Slider
        min={min}
        max={max}
        step={step}
        value={[value]}
        onValueChange={([v]) => {
          g.change()
          onChange(v ?? value)
        }}
        onValueCommit={() => g.commit()}
        aria-label={label}
      />
    </div>
  )
}

function StyleTab() {
  const { t } = useTranslation()
  const { style, template, set, reset, edited } = useStyleEdit()
  const family = FONT_FAMILIES.find((f) => f.id === style.fontFamily) ?? FONT_FAMILIES[0]!
  const weight = resolveFontFace(style.fontFamily, style.fontWeight).weight
  return (
    <div className="space-y-6" data-testid="caption-style">
      <div className="flex justify-end">
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs text-muted-foreground"
          onClick={reset}
          disabled={!edited}
        >
          <RotateCcw className="size-3.5" />
          {t('editor.captions.style.reset')}
        </Button>
      </div>

      <Section title={t('editor.captions.style.position')}>
        {/* 0–100: the layout keeps the block inside the frame (a drag on the video can
            store any value in that range). */}
        <SliderRow
          label={t('editor.captions.style.vertical')}
          value={style.position}
          min={0}
          max={100}
          unit="%"
          onChange={(position) => set({ position })}
        />
        <SliderRow
          label={t('editor.captions.style.horizontal')}
          value={style.positionX}
          min={0}
          max={100}
          unit="%"
          onChange={(positionX) => set({ positionX })}
        />
        <Hint>{t('editor.captions.style.positionHint')}</Hint>
      </Section>

      <Section title={t('editor.captions.style.highlight')}>
        <OptionalColor
          label={t('editor.captions.style.highlightColor')}
          value={style.highlightColor}
          fallback={template.style.highlightColor ?? '#FFE14D'}
          onChange={(highlightColor) => set({ highlightColor })}
        />
        <OptionalColor
          label={t('editor.captions.style.highlightBox')}
          value={style.highlightBoxColor}
          fallback={template.style.highlightBoxColor ?? '#8B5CF6'}
          onChange={(highlightBoxColor) => set({ highlightBoxColor })}
        />
        <OptionalColor
          label={t('editor.captions.style.keywordColor')}
          value={style.keywordColor}
          fallback={template.style.keywordColor ?? keywordSuggestion(style.highlightColor)}
          onChange={(keywordColor) => set({ keywordColor })}
        />
      </Section>

      <Section title={t('editor.captions.style.typography')}>
        <div className="grid grid-cols-2 gap-2">
          <Select
            value={style.fontFamily}
            onValueChange={(v) => {
              const f = FONT_FAMILIES.find((x) => x.id === v)
              if (f)
                set({
                  fontFamily: f.id as FontFamilyId,
                  fontWeight: f.weights[f.weights.length - 1]!,
                })
            }}
          >
            <SelectTrigger className="h-8 w-full" aria-label={t('editor.captions.style.font')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FONT_FAMILIES.map((f) => (
                <SelectItem key={f.id} value={f.id}>
                  {f.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={String(weight)} onValueChange={(v) => set({ fontWeight: Number(v) })}>
            <SelectTrigger className="h-8 w-full" aria-label={t('editor.captions.style.weight')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {family.weights.map((w) => (
                <SelectItem key={w} value={String(w)}>
                  {t(`editor.captions.style.weights.w${w}` as 'editor.captions.style.weights.w400')}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <SliderRow
          label={t('editor.captions.style.size')}
          value={style.fontSize}
          min={30}
          max={200}
          unit=" px"
          onChange={(fontSize) => set({ fontSize })}
        />
        <Row label={t('editor.captions.style.uppercase')}>
          <Switch
            checked={style.uppercase}
            onCheckedChange={(uppercase) => set({ uppercase })}
            aria-label={t('editor.captions.style.uppercase')}
          />
        </Row>
      </Section>

      <Section title={t('editor.captions.style.effects')}>
        <Row label={t('editor.captions.style.textColor')}>
          <ColorField
            value={style.textColor}
            onChange={(textColor) => set({ textColor })}
            label={t('editor.captions.style.textColor')}
          />
        </Row>
        <Row label={t('editor.captions.style.outline')}>
          <ColorField
            value={style.outlineColor}
            onChange={(outlineColor) => set({ outlineColor })}
            label={t('editor.captions.style.outline')}
          />
        </Row>
        <SliderRow
          label={t('editor.captions.style.outlineWidth')}
          value={style.outlineWidth}
          min={0}
          max={24}
          onChange={(outlineWidth) => set({ outlineWidth })}
        />
        <Row label={t('editor.captions.style.shadow')}>
          <ColorField
            value={style.shadowColor}
            onChange={(shadowColor) => set({ shadowColor })}
            label={t('editor.captions.style.shadow')}
          />
        </Row>
        <SliderRow
          label={t('editor.captions.style.shadowDepth')}
          value={style.shadowDepth}
          min={0}
          max={24}
          onChange={(shadowDepth) => set({ shadowDepth })}
        />
        <OptionalColor
          label={t('editor.captions.style.box')}
          value={style.backgroundColor}
          fallback={template.style.backgroundColor ?? '#000000B3'}
          onChange={(backgroundColor) => set({ backgroundColor })}
        />
      </Section>

      <Section title={t('editor.captions.style.display')}>
        <Row label={t('editor.captions.style.lines')}>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={String(style.maxLines)}
            onValueChange={(v) => v && set({ maxLines: Number(v) })}
          >
            {[1, 2, 3].map((n) => (
              <ToggleGroupItem key={n} value={String(n)} className="w-9 text-xs">
                {n}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Row>
        <SliderRow
          label={t('editor.captions.style.charsPerLine')}
          value={style.maxCharsPerLine}
          min={6}
          max={40}
          onChange={(maxCharsPerLine) => set({ maxCharsPerLine })}
        />
        <SliderRow
          label={t('editor.captions.style.wordsAtOnce')}
          value={style.wordsPerPage}
          min={1}
          max={12}
          onChange={(wordsPerPage) => set({ wordsPerPage })}
        />
        <SliderRow
          label={t('editor.captions.style.margin')}
          value={style.marginX}
          min={0}
          max={300}
          step={2}
          unit=" px"
          onChange={(marginX) => set({ marginX })}
        />
      </Section>
    </div>
  )
}

// ─── Apply to every clip ─────────────────────────────────────────────────────────

function ApplyToAll() {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const apply = async () => {
    const s = useEditor.getState()
    const projectId = s.projectId
    const captions = s.doc?.captions
    if (!projectId || !captions || !s.clipId) return
    setBusy(true)
    try {
      // The current clip saves through the autosaver; the others get the template and style.
      await autosaver.flush()
      const file = await call('projects:clips', { id: projectId })
      const others = (file?.clips ?? []).filter((c) => c.id !== s.clipId)
      for (const clip of others) {
        const current = clip.captions ?? DEFAULT_CAPTIONS
        await call('clips:update', {
          projectId,
          clipId: clip.id,
          patch: {
            captions: { ...current, templateId: captions.templateId, style: captions.style },
          },
        })
      }
      toast.success(t('editor.captions.appliedToAll', { count: others.length }))
    } catch (err) {
      toast.error(t(errorKey(err)))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button
      variant="link"
      size="sm"
      className="h-auto px-0 text-xs whitespace-normal"
      onClick={() => void apply()}
      disabled={busy}
      data-testid="captions-apply-all"
    >
      {t('editor.captions.applyToAll')}
    </Button>
  )
}
