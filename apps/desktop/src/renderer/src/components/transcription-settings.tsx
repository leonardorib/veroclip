/**
 * Settings → Transcription (D-025, design.md §6): this computer or Groq, the Groq key
 * (checked before it's saved, never shown again), a plain explanation of Groq, the plan's
 * limit from Groq's headers, and the month's usage as counted by the app.
 */
import type { ExternalLink } from '@shared/ipc'
import type { Settings } from '@shared/settings'
import { ExternalLink as ExternalIcon, Loader2 } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { call, errorKey } from '@/lib/api'
import { formatAudio, formatUsd } from '@/lib/format'

/** About $0.04 per hour of audio for whisper-large-v3-turbo (2026-11-10; main: cloud/quota.ts). */
const USD_PER_AUDIO_HOUR = 0.04

export function openExternal(link: ExternalLink): void {
  void call('app:openExternal', { link })
}

export function LinkButton({ link, children }: { link: ExternalLink; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={() => openExternal(link)}
      className="inline-flex items-center gap-1 text-sm font-medium text-brand underline-offset-4 hover:underline"
    >
      {children}
      <ExternalIcon className="size-3.5" />
    </button>
  )
}

function GroqKeyField({ onSaved }: { onSaved(): void }) {
  const { t } = useTranslation()
  const [hasKey, setHasKey] = useState<boolean | null>(null)
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let alive = true
    void call('stt:hasKey').then((h) => alive && setHasKey(h))
    return () => {
      alive = false
    }
  }, [])
  const save = async () => {
    setBusy(true)
    try {
      await call('stt:setKey', { key: value.trim() })
      setHasKey(true)
      setEditing(false)
      setValue('')
      toast.success(t('settings.transcription.keySaved'))
      onSaved()
    } catch (err) {
      toast.error(t(errorKey(err)))
    } finally {
      setBusy(false)
    }
  }
  const test = async () => {
    setBusy(true)
    try {
      await call('stt:test')
      toast.success(t('settings.transcription.testOk'))
    } catch (err) {
      toast.error(t(errorKey(err)))
    } finally {
      setBusy(false)
    }
  }
  const remove = async () => {
    await call('stt:clearKey')
    setHasKey(false)
    toast.success(t('settings.ai.keyRemoved'))
  }
  if (hasKey && !editing) {
    return (
      <div className="flex flex-wrap items-center gap-2" data-testid="groq-key-saved">
        <p className="mr-auto text-sm text-muted-foreground">{t('settings.ai.keyStored')}</p>
        <Button variant="secondary" size="sm" onClick={() => void test()} disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : null}
          {t('settings.transcription.test')}
        </Button>
        <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
          {t('settings.ai.replaceKey')}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void remove()}>
          {t('settings.ai.removeKey')}
        </Button>
      </div>
    )
  }
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Input
          id="groq-key"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && value.trim().length >= 8 && void save()}
          className="min-w-0 flex-1"
          data-testid="groq-key-input"
        />
        <Button onClick={() => void save()} disabled={busy || value.trim().length < 8}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : null}
          {t('settings.ai.saveKey')}
        </Button>
      </div>
      <LinkButton link="groqKeys">{t('settings.transcription.getKey')}</LinkButton>
    </div>
  )
}

function PlanAndUsage({ tr }: { tr: Settings['transcription'] }) {
  const { t, i18n } = useTranslation()
  const limit = tr.groqQuota?.limitAudioSec ?? null
  const month = new Date().toISOString().slice(0, 7)
  const used = tr.groqUsage && tr.groqUsage.month === month ? tr.groqUsage.seconds : 0
  return (
    <div className="space-y-1.5 text-sm" data-testid="groq-plan">
      <p>
        {limit == null
          ? t('settings.transcription.planUnknown')
          : t(tr.groqFreePlan ? 'settings.transcription.planFree' : 'settings.transcription.plan', {
              amount: formatAudio(limit, t),
            })}
      </p>
      <p className="text-muted-foreground">
        {used > 0
          ? t('settings.transcription.usage', {
              amount: formatAudio(used, t),
              cost: formatUsd((used / 3600) * USD_PER_AUDIO_HOUR, i18n.language),
            })
          : t('settings.transcription.usageNone')}{' '}
        {t('settings.transcription.usageHint')}
      </p>
    </div>
  )
}

export function TranscriptionSettings({
  settings,
  save,
  Field,
}: {
  settings: Settings
  save(patch: { transcription: { engine: Settings['transcription']['engine'] } }): void
  Field: (p: { label: string; hint?: string; htmlFor?: string; children: ReactNode }) => ReactNode
}) {
  const { t } = useTranslation()
  const engine = settings.transcription.engine
  const [hasKey, setHasKey] = useState<boolean | null>(null)
  const refreshKey = () => void call('stt:hasKey').then(setHasKey)
  useEffect(refreshKey, [])
  return (
    <>
      <Field
        label={t('settings.transcription.engine')}
        hint={t(
          engine === 'groq'
            ? 'settings.transcription.groqHint'
            : 'settings.transcription.localHint',
        )}
      >
        <div className="space-y-2">
          <ToggleGroup
            type="single"
            variant="outline"
            value={engine}
            onValueChange={(v) => v && save({ transcription: { engine: v as typeof engine } })}
            className="w-full sm:w-auto"
            data-testid="transcription-engine"
          >
            {(['local', 'groq'] as const).map((e) => (
              <ToggleGroupItem
                key={e}
                value={e}
                className="flex-1 px-4 sm:flex-none"
                data-testid={`engine-${e}`}
              >
                {t(`settings.transcription.engines.${e}`)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {engine === 'groq' && hasKey === false ? (
            <p className="text-sm text-muted-foreground">{t('settings.transcription.needsKey')}</p>
          ) : null}
        </div>
      </Field>
      <Field
        label={t('settings.transcription.key')}
        hint={t('settings.transcription.keyHint')}
        htmlFor="groq-key"
      >
        <GroqKeyField onSaved={refreshKey} />
      </Field>
      <Field label={t('settings.transcription.aboutTitle')}>
        <div className="space-y-3 text-sm leading-relaxed" data-testid="groq-about">
          <p>{t('settings.transcription.aboutWhat')}</p>
          <p>{t('settings.transcription.aboutSent')}</p>
          <p>{t('settings.transcription.aboutPlan')}</p>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <LinkButton link="groqData">{t('settings.transcription.dataPolicy')}</LinkButton>
            <LinkButton link="groqBilling">{t('settings.transcription.billing')}</LinkButton>
          </div>
          {hasKey ? <PlanAndUsage tr={settings.transcription} /> : null}
        </div>
      </Field>
    </>
  )
}
