import type { ChannelOutputs } from '@shared/ipc'
import {
  AI_PROVIDERS,
  baseUrlOf,
  modelOf,
  type Settings,
  type SettingsPatch,
} from '@shared/settings'
import { VIDEO_LANGUAGES } from '@veroclip/i18n'
import {
  AudioLines,
  Bot,
  Cpu,
  FileArchive,
  FolderOpen,
  Globe,
  HardDrive,
  Link2,
} from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ApiKeyField, ModelField } from '@/components/ai-fields'
import { LicensesDialog } from '@/components/licenses-dialog'
import { LinkToolsPanel } from '@/components/link-tools-panel'
import { ModelsPanel } from '@/components/models-panel'
import { TranscriptionSettings } from '@/components/transcription-settings'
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
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { call, errorKey } from '@/lib/api'
import { useApp } from '@/lib/stores'

function Card({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border bg-card p-4 shadow-soft sm:p-6">
      <h2 className="mb-5 flex items-center gap-2 text-base font-semibold">
        <span className="text-brand">{icon}</span>
        {title}
      </h2>
      <div className="space-y-5">{children}</div>
    </section>
  )
}

function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string
  hint?: string
  htmlFor?: string
  children: ReactNode
}) {
  return (
    <div className="grid gap-2 md:grid-cols-[220px_1fr] md:items-start md:gap-6">
      <div className="space-y-1 md:pt-2">
        <Label htmlFor={htmlFor}>{label}</Label>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

export function SettingsScreen() {
  const { t, i18n } = useTranslation()
  const settings = useApp((s) => s.settings)
  const info = useApp((s) => s.info)
  const update = useApp((s) => s.updateSettings)
  const [encoder, setEncoder] = useState<ChannelOutputs['system:encoder'] | null>(null)
  useEffect(() => {
    let alive = true
    void call('system:encoder').then((r) => alive && setEncoder(r))
    return () => {
      alive = false
    }
  }, [])
  if (!settings) return null

  const save = (patch: Parameters<typeof update>[0]) => {
    void update(patch).catch((err) => toast.error(t(errorKey(err))))
  }
  const setAi = (ai: NonNullable<SettingsPatch['ai']>) => save({ ai })
  const provider = settings.ai.provider

  const exportDiagnostics = async () => {
    try {
      const file = await call('diagnostics:export')
      if (file) toast.success(t('settings.system.diagnosticsSaved'))
    } catch (err) {
      toast.error(t(errorKey(err)))
    }
  }

  const pickFolder = async () => {
    const folder = await call('dialog:pickFolder', {
      defaultPath: settings.exportFolder ?? undefined,
    })
    if (folder) save({ exportFolder: folder })
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6" data-testid="screen-settings">
      <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{t('settings.title')}</h1>

      <Card icon={<Bot className="size-5" />} title={t('settings.sections.ai')}>
        <Field label={t('settings.ai.provider')} htmlFor="ai-provider">
          <Select
            value={settings.ai.provider}
            onValueChange={(v) => setAi({ provider: v as Settings['ai']['provider'] })}
          >
            <SelectTrigger id="ai-provider" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {AI_PROVIDERS.map((p) => (
                <SelectItem key={p} value={p}>
                  {t(`settings.ai.providers.${p}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {settings.ai.provider === 'ollama' ? (
          <Field label={t('settings.ai.ollamaAddress')} htmlFor="ai-ollama">
            <Input
              id="ai-ollama"
              defaultValue={settings.ai.ollamaAddress}
              onBlur={(e) => setAi({ ollamaAddress: e.target.value.trim() })}
            />
          </Field>
        ) : (
          <Field
            label={t('settings.ai.apiKey')}
            hint={t('settings.ai.apiKeyHint')}
            htmlFor="ai-key"
          >
            <ApiKeyField provider={settings.ai.provider} />
          </Field>
        )}
        <Field label={t('settings.ai.model')} hint={t('settings.ai.modelHint')} htmlFor="ai-model">
          <ModelField
            provider={settings.ai.provider}
            model={modelOf(settings.ai)}
            onChange={(model) => setAi({ models: { [provider]: model } })}
          />
        </Field>
        {settings.ai.provider !== 'ollama' ? (
          <Field label={t('settings.ai.baseUrl')} htmlFor="ai-base">
            <Input
              // A new field per provider, so one provider's URL never shows under another.
              key={provider}
              id="ai-base"
              defaultValue={baseUrlOf(settings.ai)}
              placeholder="https://"
              onBlur={(e) => {
                const url = e.target.value.trim()
                if (url !== baseUrlOf(settings.ai)) setAi({ baseUrls: { [provider]: url } })
              }}
              data-testid="ai-base-url"
            />
          </Field>
        ) : null}
      </Card>

      <Card icon={<AudioLines className="size-5" />} title={t('settings.sections.transcription')}>
        <TranscriptionSettings settings={settings} save={save} Field={Field} />
      </Card>

      <Card icon={<Globe className="size-5" />} title={t('settings.sections.languages')}>
        <Field label={t('settings.languages.ui')} htmlFor="ui-language">
          <Select
            value={settings.uiLanguage}
            onValueChange={(v) => save({ uiLanguage: v as Settings['uiLanguage'] })}
          >
            <SelectTrigger id="ui-language" className="w-full" data-testid="ui-language">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="system">{t('settings.languages.options.system')}</SelectItem>
              <SelectItem value="en">{t('settings.languages.options.en')}</SelectItem>
              <SelectItem value="pt-BR">{t('settings.languages.options.ptBR')}</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field label={t('settings.languages.defaultVideo')} htmlFor="video-language">
          <Select
            value={settings.defaultVideoLanguage ?? (i18n.language === 'pt-BR' ? 'pt' : 'en')}
            onValueChange={(v) => save({ defaultVideoLanguage: v })}
          >
            <SelectTrigger id="video-language" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {VIDEO_LANGUAGES.map((l) => (
                <SelectItem key={l.code} value={l.code} disabled={!l.local}>
                  {t(`languages.${l.code}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label={t('settings.theme.label')}>
          <ToggleGroup
            type="single"
            variant="outline"
            value={settings.theme}
            onValueChange={(v) => v && save({ theme: v as Settings['theme'] })}
            className="w-full sm:w-auto"
          >
            {(['system', 'light', 'dark'] as const).map((th) => (
              <ToggleGroupItem key={th} value={th} className="flex-1 px-4 sm:flex-none">
                {t(`settings.theme.${th}`)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Field>
      </Card>

      <Card icon={<HardDrive className="size-5" />} title={t('settings.sections.output')}>
        <Field label={t('settings.output.folder')}>
          <div className="flex gap-2">
            <Input readOnly value={settings.exportFolder ?? ''} className="min-w-0 flex-1" />
            <Button variant="secondary" onClick={() => void pickFolder()}>
              <FolderOpen className="size-4" />
              <span className="hidden sm:inline">{t('export.chooseFolder')}</span>
            </Button>
          </div>
        </Field>
        <Field label={t('settings.output.quality')}>
          <Select
            value={settings.exportQuality}
            onValueChange={(v) => save({ exportQuality: v as Settings['exportQuality'] })}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="high">{t('export.qualities.high')}</SelectItem>
              <SelectItem value="standard">{t('export.qualities.standard')}</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </Card>

      <Card icon={<Link2 className="size-5" />} title={t('settings.sections.linkImport')}>
        <Field label={t('linkTools.addon')} hint={t('linkTools.summary')}>
          <div data-testid="link-tools-panel">
            <LinkToolsPanel />
          </div>
        </Field>
      </Card>

      <Card icon={<Cpu className="size-5" />} title={t('settings.sections.system')}>
        <Field label={t('settings.system.encoder')}>
          {encoder?.problem ? (
            <p className="pt-2 text-sm text-destructive" data-testid="encoder-problem">
              {t(`errors.${encoder.problem}`)}
            </p>
          ) : (
            <p className="pt-2 text-sm text-muted-foreground" data-testid="encoder">
              {encoder?.encoder ?? t('settings.system.encoderUnknown')}
            </p>
          )}
        </Field>
        <Field label={t('settings.system.models')}>
          <div className="pt-1">
            <ModelsPanel />
          </div>
        </Field>
        <Field label={t('settings.system.diagnostics')} hint={t('settings.system.diagnosticsHint')}>
          <Button
            variant="secondary"
            onClick={() => void exportDiagnostics()}
            data-testid="export-diagnostics"
          >
            <FileArchive className="size-4" />
            {t('settings.system.diagnostics')}
          </Button>
        </Field>
        <Field label={t('settings.system.about')}>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <p className="text-sm text-muted-foreground tabular-nums">
              {t('settings.system.version', { version: info?.version ?? '' })} · {info?.buildDate}
            </p>
            <LicensesDialog />
          </div>
        </Field>
      </Card>
    </div>
  )
}
