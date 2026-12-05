/**
 * The Trim panel (design.md "The Trim panel"): the clip's transcript as sentences, with a
 * few sentences of context before and after. Clicking a sentence removes or restores it
 * (a removed stretch inside the clip becomes a cut, shown as "[…]"); clicking one before
 * or after the clip extends it. The time button seeks the preview there.
 */
import {
  clipBounds,
  formatTimestamp,
  type Sentence,
  type SentenceState,
  sentenceState,
  sourceToOutputClamped,
  trimWindow,
} from '@veroclip/core'
import { Search, X } from 'lucide-react'
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { sentenceIndexAt } from './preview-math'
import { useEditor } from './store'
import { Hint } from './ui'

const CONTEXT_SENTENCES = 3

function normalize(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
}

/** The sentence's text with the search matches marked. */
function highlighted(text: string, query: string): ReactNode {
  const q = normalize(query.trim())
  if (!q) return text
  const plain = normalize(text)
  // NFD normalization can change lengths; only mark when it didn't.
  if (plain.length !== text.length) return text
  const parts: ReactNode[] = []
  let from = 0
  for (let i = plain.indexOf(q); i >= 0; i = plain.indexOf(q, i + q.length)) {
    if (i > from) parts.push(text.slice(from, i))
    parts.push(
      <mark key={i} className="rounded-sm bg-brand/40 text-foreground">
        {text.slice(i, i + q.length)}
      </mark>,
    )
    from = i + q.length
  }
  parts.push(text.slice(from))
  return parts
}

export function TrimPanel() {
  const { t } = useTranslation()
  const sentences = useEditor((s) => s.sentences)
  const ranges = useEditor((s) => s.doc!.ranges)
  const active = useEditor((s) => sentenceIndexAt(s.sentences, s.playhead))
  const toggle = useEditor((s) => s.toggleSentence)
  const setPlayhead = useEditor((s) => s.setPlayhead)
  const [query, setQuery] = useState('')
  const listRef = useRef<HTMLDivElement>(null)

  const bounds = clipBounds(ranges)
  const rows = useMemo(() => {
    const q = normalize(query.trim())
    if (q) {
      return sentences
        .map((s) => ({ s, state: sentenceState(ranges, s) }))
        .filter(({ s }) => normalize(s.text).includes(q))
    }
    const w = trimWindow(ranges, sentences, CONTEXT_SENTENCES)
    return sentences.slice(w.from, w.to + 1).map((s) => ({ s, state: sentenceState(ranges, s) }))
  }, [sentences, ranges, query])

  // Keep the sentence under the playhead in view (not while searching).
  useEffect(() => {
    if (query || active < 0) return
    const el = listRef.current?.querySelector<HTMLElement>(`[data-sentence="${active}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [active, query])

  const timeLabel = (s: Sentence, state: SentenceState): string => {
    if (state !== 'outside' || !bounds)
      return formatTimestamp(sourceToOutputClamped(ranges, s.start), 0)
    // Outside the clip: how far before its start or after its end.
    return s.end <= bounds[0]
      ? `−${formatTimestamp(Math.ceil(bounds[0] - s.start), 0)}`
      : `+${formatTimestamp(Math.ceil(s.start - bounds[1]), 0)}`
  }

  if (!sentences.length) return <Hint>{t('editor.trim.noTranscript')}</Hint>

  let shownStart = false
  let shownEnd = false
  return (
    <div className="space-y-3">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('editor.trim.search')}
          aria-label={t('editor.trim.search')}
          className="pr-9 pl-9"
          data-testid="trim-search"
        />
        {query ? (
          <button
            type="button"
            onClick={() => setQuery('')}
            className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
            aria-label={t('editor.trim.clearSearch')}
          >
            <X className="size-4" />
          </button>
        ) : null}
      </div>
      <Hint>{t('editor.trim.hint')}</Hint>
      <div ref={listRef} className="space-y-1" data-testid="trim-list">
        {query && !rows.length ? <Hint>{t('editor.trim.noMatches')}</Hint> : null}
        {rows.map(({ s, state }) => {
          const startMarker = !query && !shownStart && state !== 'outside'
          if (startMarker) shownStart = true
          const endMarker =
            !query &&
            shownStart &&
            !shownEnd &&
            state === 'outside' &&
            !!bounds &&
            s.start >= bounds[1]
          if (endMarker) shownEnd = true
          return (
            <Fragment key={s.index}>
              {startMarker ? <Marker label={t('editor.trim.clipStart')} /> : null}
              {endMarker ? <Marker label={t('editor.trim.clipEnd')} /> : null}
              <div
                className={cn(
                  'group flex items-start gap-2 rounded-lg border-l-2 border-transparent py-0.5 pl-1',
                  s.index === active && 'border-brand',
                )}
                data-sentence={s.index}
                data-testid="trim-sentence"
                data-state={state}
              >
                <button
                  type="button"
                  onClick={() => setPlayhead(s.start)}
                  className="mt-1 w-12 shrink-0 rounded px-1 py-0.5 text-right text-[11px] text-muted-foreground tabular-nums hover:bg-accent hover:text-foreground"
                  aria-label={t('editor.trim.seekTo', { time: timeLabel(s, state) })}
                >
                  {timeLabel(s, state)}
                </button>
                <button
                  type="button"
                  onClick={() => toggle(s.index)}
                  aria-pressed={state === 'kept'}
                  title={
                    state === 'kept'
                      ? t('editor.trim.remove')
                      : state === 'removed'
                        ? t('editor.trim.restore')
                        : t('editor.trim.add')
                  }
                  className={cn(
                    'min-w-0 flex-1 rounded-md px-2 py-1 text-left text-sm leading-relaxed transition-colors',
                    state === 'kept' && 'bg-brand/15 text-foreground hover:bg-brand/25',
                    state === 'removed' && 'text-muted-foreground hover:bg-accent',
                    state === 'outside' &&
                      'text-muted-foreground/70 hover:bg-accent hover:text-foreground',
                  )}
                  data-testid="trim-sentence-toggle"
                >
                  {state === 'removed' ? (
                    <span className="mr-1.5 inline-block rounded bg-muted px-1 text-xs font-medium">
                      {t('editor.trim.removed')}
                    </span>
                  ) : null}
                  <span
                    className={cn(
                      state === 'removed' && 'line-through decoration-muted-foreground/60',
                    )}
                  >
                    {highlighted(s.text, query)}
                  </span>
                </button>
              </div>
            </Fragment>
          )
        })}
        {!query && shownStart && !shownEnd ? <Marker label={t('editor.trim.clipEnd')} /> : null}
      </div>
    </div>
  )
}

function Marker({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 py-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
      <span className="h-px flex-1 bg-border" />
      {label}
      <span className="h-px flex-1 bg-border" />
    </div>
  )
}
