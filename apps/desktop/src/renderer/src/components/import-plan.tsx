/**
 * Under the import bar, once a file is chosen (D-025, design.md §1): the transcription
 * estimate, and "only part of the video" (a start and end time). When Groq's allowance
 * covers only part of the video, it says so and offers that part alone.
 */
import type { TranscriptionEstimate } from '@shared/ipc'
import { useNavigate } from '@tanstack/react-router'
import { Clock, Scissors } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { call } from '@/lib/api'
import { formatAudio, formatDuration, formatEta, parseClock } from '@/lib/format'
import { useApp } from '@/lib/stores'

/** Above this, the local estimate suggests a part of the video or Groq. */
const LONG_WAIT_SEC = 15 * 60

export interface ImportRange {
  /** Seconds, or null for the whole video. */
  range: [number, number] | null
  valid: boolean
}

export function ImportPlan({ file, onRange }: { file: string; onRange(r: ImportRange): void }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const settings = useApp((s) => s.settings)
  const [duration, setDuration] = useState<number | null>(null)
  const [estimate, setEstimate] = useState<TranscriptionEstimate | null>(null)
  const [partOpen, setPartOpen] = useState(false)
  const [from, setFrom] = useState('0:00:00')
  const [to, setTo] = useState('')

  useEffect(() => {
    let alive = true
    setDuration(null)
    setEstimate(null)
    setPartOpen(false)
    void call('media:duration', { path: file }).then((d) => {
      if (!alive) return
      setDuration(d)
      if (d) setTo(formatDuration(d).padStart(7, '0:'))
    })
    return () => {
      alive = false
    }
  }, [file])

  const a = parseClock(from)
  const b = parseClock(to)
  const rangeValid =
    !partOpen || (a !== null && b !== null && duration !== null && b > a + 10 && a < duration)
  const range: [number, number] | null =
    partOpen && rangeValid && a !== null && b !== null ? [a, Math.min(b, duration ?? b)] : null
  const audioSec = range ? range[1] - range[0] : duration

  // biome-ignore lint/correctness/useExhaustiveDependencies: the engine setting changes the estimate.
  useEffect(() => {
    if (!audioSec) return
    let alive = true
    const timer = setTimeout(() => {
      void call('transcription:estimate', { durationSec: audioSec }).then(
        (e) => alive && setEstimate(e),
      )
    }, 150)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [audioSec, settings?.transcription.engine])

  // biome-ignore lint/correctness/useExhaustiveDependencies: report only when the range changes.
  useEffect(() => {
    onRange({ range, valid: rangeValid })
  }, [range?.[0], range?.[1], rangeValid])

  if (!duration) return null
  const partial =
    estimate?.engine === 'groq' &&
    estimate.cloudNowSec !== null &&
    audioSec !== null &&
    estimate.cloudNowSec < audioSec - 60
  const firstPart = partial ? Math.floor((estimate.cloudNowSec ?? 0) / 60) * 60 : 0

  const takeFirstPart = () => {
    setPartOpen(true)
    setFrom('0:00:00')
    setTo(formatDuration(firstPart).padStart(7, '0:'))
  }

  return (
    <div className="space-y-2 px-3 pt-2 pb-1 text-sm" data-testid="import-plan">
      {estimate ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p
            className="flex items-center gap-1.5 text-muted-foreground"
            data-testid="import-estimate"
          >
            <Clock className="size-4 shrink-0" />
            {partial
              ? t('library.estimate.groqPartial', {
                  now: formatAudio(estimate.cloudNowSec ?? 0, t),
                  time: formatEta(Math.max(60, estimate.seconds), t),
                })
              : t(estimate.engine === 'groq' ? 'library.estimate.groq' : 'library.estimate.local', {
                  time: formatEta(Math.max(60, estimate.seconds), t),
                })}
          </p>
          {partial && firstPart >= 60 && !partOpen ? (
            <Button variant="secondary" size="sm" onClick={takeFirstPart} data-testid="first-part">
              {t('library.estimate.firstPart', { now: formatAudio(firstPart, t) })}
            </Button>
          ) : null}
        </div>
      ) : null}
      {estimate?.engine === 'local' && estimate.seconds > LONG_WAIT_SEC && !partOpen ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="text-muted-foreground">{t('library.estimate.longWait')}</p>
          <button
            type="button"
            className="font-medium text-brand underline-offset-4 hover:underline"
            onClick={() => void navigate({ to: '/settings' })}
          >
            {t('library.estimate.fasterWithGroq')}
          </button>
        </div>
      ) : null}
      {partOpen ? (
        <div className="space-y-1.5" data-testid="import-range">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2">
              <Label htmlFor="range-from" className="font-normal text-muted-foreground">
                {t('library.estimate.from')}
              </Label>
              <Input
                id="range-from"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                className="h-9 w-28 tabular-nums"
                inputMode="numeric"
                data-testid="range-from"
              />
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="range-to" className="font-normal text-muted-foreground">
                {t('library.estimate.to')}
              </Label>
              <Input
                id="range-to"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                className="h-9 w-28 tabular-nums"
                inputMode="numeric"
                data-testid="range-to"
              />
            </div>
            <Button variant="ghost" size="sm" onClick={() => setPartOpen(false)}>
              {t('library.estimate.wholeVideo')}
            </Button>
          </div>
          <p className={rangeValid ? 'text-muted-foreground' : 'text-destructive'}>
            {rangeValid ? t('library.estimate.rangeHint') : t('library.estimate.invalidRange')}
          </p>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setPartOpen(true)}
          className="flex items-center gap-1.5 font-medium text-brand underline-offset-4 hover:underline"
          data-testid="part-of-video"
        >
          <Scissors className="size-4" />
          {t('library.estimate.partOfVideo')}
        </button>
      )}
    </div>
  )
}
