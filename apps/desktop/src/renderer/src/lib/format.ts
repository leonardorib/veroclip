import type { TFunction } from 'i18next'

/** Formats a duration in seconds as `m:ss` or `h:mm:ss`. */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '–'
  const s = Math.max(0, Math.round(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/** A download size: "670 MB", "1.2 GB" (never "0 MB"), with a no-break space before the unit. */
export function formatSize(bytes: number): string {
  return bytes >= 1e9
    ? `${(bytes / 1e9).toFixed(1)} GB`
    : `${Math.max(1, Math.round(bytes / 1e6))} MB`
}

/** "3 min", "1 h 5 min" or "less than a minute", for progress estimates. */
export function formatEta(seconds: number, t: TFunction): string {
  if (seconds < 60) return t('common.lessThanMinute')
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return t('common.minutesShort', { count: minutes })
  return t('common.hoursMinutesShort', { h: Math.floor(minutes / 60), m: minutes % 60 })
}

/** An amount of audio: "2 h", "1 h 30 min", "45 min" (D-025: Groq's allowance, usage). */
export function formatAudio(seconds: number, t: TFunction): string {
  if (seconds < 60) return t('common.lessThanMinute')
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return t('common.minutesShort', { count: minutes })
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m === 0 ? t('common.hoursShort', { h }) : t('common.hoursMinutesShort', { h, m })
}

/** Parses "h:mm:ss", "m:ss" or plain seconds; null when it isn't a time. */
export function parseClock(text: string): number | null {
  const parts = text.trim().split(':')
  if (!parts.length || parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null
  return parts.reduce((total, p) => total * 60 + Number(p), 0)
}

/** US dollars in the UI's language ("$0.26", "US$ 0,26"). */
export function formatUsd(amount: number, language: string): string {
  return new Intl.NumberFormat(language, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount)
}
