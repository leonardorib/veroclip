import type { Settings } from '@shared/settings'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { call, errorKey } from '@/lib/api'

export type Provider = Settings['ai']['provider']

/** The API key never comes back from the main process; we only learn whether one is saved. */
export function ApiKeyField({ provider }: { provider: Provider }) {
  const { t } = useTranslation()
  const [hasKey, setHasKey] = useState<boolean | null>(null)
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  useEffect(() => {
    let alive = true
    setEditing(false)
    setValue('')
    void call('ai:hasKey', { provider }).then((h) => alive && setHasKey(h))
    return () => {
      alive = false
    }
  }, [provider])
  const saveKey = async () => {
    try {
      await call('ai:setKey', { provider, key: value.trim() })
      setHasKey(true)
      setEditing(false)
      setValue('')
      toast.success(t('settings.ai.apiKeySaved'))
    } catch (err) {
      toast.error(t(errorKey(err)))
    }
  }
  const removeKey = async () => {
    await call('ai:clearKey', { provider })
    setHasKey(false)
    toast.success(t('settings.ai.keyRemoved'))
  }
  if (hasKey && !editing) {
    return (
      <div className="flex flex-wrap items-center gap-2" data-testid="api-key-saved">
        <p className="mr-auto text-sm text-muted-foreground">{t('settings.ai.keyStored')}</p>
        <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
          {t('settings.ai.replaceKey')}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void removeKey()}>
          {t('settings.ai.removeKey')}
        </Button>
      </div>
    )
  }
  return (
    <div className="flex gap-2">
      <Input
        id="ai-key"
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && value.trim().length >= 8 && void saveKey()}
        className="min-w-0 flex-1"
        data-testid="api-key-input"
      />
      <Button onClick={() => void saveKey()} disabled={value.trim().length < 8}>
        {t('settings.ai.saveKey')}
      </Button>
    </div>
  )
}

export function ModelField({
  provider,
  model,
  onChange,
}: {
  provider: Provider
  model: string
  onChange(m: string): void
}) {
  const { t } = useTranslation()
  const [presets, setPresets] = useState<
    { tier: 'recommended' | 'budget' | 'local'; model: string; default?: boolean }[]
  >([])
  const [draft, setDraft] = useState(model)
  useEffect(() => setDraft(model), [model])
  useEffect(() => {
    let alive = true
    setPresets([])
    void call('ai:presets', { provider }).then((p) => alive && setPresets(p))
    return () => {
      alive = false
    }
  }, [provider])
  // An empty field means the provider's default model; the placeholder names it.
  const fallback = presets.find((p) => p.default)?.model
  const inUse = draft.trim() || fallback
  return (
    <div className="space-y-2">
      <Input
        id="ai-model"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft.trim() !== model && onChange(draft.trim())}
        placeholder={
          fallback
            ? t('settings.ai.modelDefault', { model: fallback })
            : t('settings.ai.modelNeeded')
        }
        spellCheck={false}
        data-testid="ai-model"
      />
      {presets.length ? (
        <div className="flex flex-wrap gap-1.5">
          {presets.map((p) => (
            <button
              type="button"
              key={`${p.tier}-${p.model}`}
              onClick={() => onChange(p.model)}
              aria-pressed={p.model === inUse}
              className="rounded-full border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:border-brand hover:text-foreground aria-pressed:border-brand aria-pressed:text-foreground"
            >
              {p.model} · {t(`settings.ai.tiers.${p.tier}`)}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
