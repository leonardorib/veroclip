import { AI_PROVIDERS, modelOf } from '@shared/settings'
import { useNavigate } from '@tanstack/react-router'
import { Bot, Check, Download, Sparkles } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiKeyField, ModelField, type Provider } from '@/components/ai-fields'
import { Logo } from '@/components/logo'
import { ModelsPanel } from '@/components/models-panel'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useApp } from '@/lib/stores'
import { cn } from '@/lib/utils'

const STEPS = ['welcome', 'ai', 'model', 'done'] as const
type Step = (typeof STEPS)[number]

function StepFrame({
  icon,
  title,
  body,
  children,
}: {
  icon: ReactNode
  title: string
  body: string
  children?: ReactNode
}) {
  return (
    <div className="space-y-5">
      <div className="flex size-12 items-center justify-center rounded-2xl bg-brand/10 text-brand">
        {icon}
      </div>
      <div className="space-y-2">
        <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
        <p className="text-sm leading-relaxed text-muted-foreground">{body}</p>
      </div>
      {children}
    </div>
  )
}

export function FirstRunScreen({ initialStep = 'welcome' }: { initialStep?: Step }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const settings = useApp((s) => s.settings)
  const info = useApp((s) => s.info)
  const update = useApp((s) => s.updateSettings)
  const [step, setStep] = useState<Step>(initialStep)
  const index = STEPS.indexOf(step)
  const next = () => setStep(STEPS[Math.min(STEPS.length - 1, index + 1)]!)

  const finish = async () => {
    await update({ firstRunDone: true })
    await navigate({ to: '/' })
  }

  const uiLanguage =
    settings?.uiLanguage === 'system' || !settings
      ? (info?.uiLanguage ?? 'en')
      : settings.uiLanguage

  return (
    <div
      className="flex min-h-full items-center justify-center bg-gradient-to-b from-background to-muted/60 p-4"
      data-testid="screen-first-run"
    >
      <div className="w-full max-w-md space-y-6">
        <div className="flex items-center justify-between">
          <Logo />
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            value={uiLanguage}
            onValueChange={(v) => v && void update({ uiLanguage: v as 'en' | 'pt-BR' })}
            aria-label={t('settings.languages.ui')}
          >
            <ToggleGroupItem value="en" className="px-3 text-xs">
              {t('settings.languages.short.en')}
            </ToggleGroupItem>
            <ToggleGroupItem value="pt-BR" className="px-3 text-xs">
              {t('settings.languages.short.ptBR')}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
        <div className="rounded-2xl border bg-card p-6 shadow-soft sm:p-8">
          {step === 'welcome' ? (
            <StepFrame
              icon={<Sparkles className="size-6" />}
              title={t('firstRun.welcomeTitle')}
              body={t('firstRun.welcomeBody')}
            />
          ) : step === 'ai' ? (
            <StepFrame
              icon={<Bot className="size-6" />}
              title={t('firstRun.aiTitle')}
              body={t('firstRun.aiBody')}
            >
              {settings ? (
                <div className="space-y-3">
                  <Select
                    value={settings.ai.provider}
                    onValueChange={(v) => void update({ ai: { provider: v as Provider } })}
                  >
                    <SelectTrigger className="w-full" aria-label={t('settings.ai.provider')}>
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
                  {settings.ai.provider === 'ollama' ? null : (
                    <ApiKeyField provider={settings.ai.provider} />
                  )}
                  <ModelField
                    provider={settings.ai.provider}
                    model={modelOf(settings.ai)}
                    onChange={(model) =>
                      void update({ ai: { models: { [settings.ai.provider]: model } } })
                    }
                  />
                </div>
              ) : null}
            </StepFrame>
          ) : step === 'model' ? (
            <StepFrame
              icon={<Download className="size-6" />}
              title={t('firstRun.modelTitle')}
              body={t('firstRun.modelBody')}
            >
              <ModelsPanel />
            </StepFrame>
          ) : (
            <StepFrame
              icon={<Check className="size-6" />}
              title={t('firstRun.doneTitle')}
              body={t('firstRun.doneBody')}
            />
          )}
          <div className="mt-8 flex items-center justify-between gap-3">
            <div className="flex gap-1.5">
              <span className="sr-only">
                {t('firstRun.step', { current: index + 1, total: STEPS.length })}
              </span>
              {STEPS.map((s, i) => (
                <span
                  key={s}
                  className={cn('h-1.5 w-6 rounded-full bg-muted', i <= index && 'bg-brand')}
                />
              ))}
            </div>
            <div className="flex gap-2">
              {step === 'ai' || step === 'model' ? (
                <Button variant="ghost" onClick={next}>
                  {step === 'ai' ? t('firstRun.aiSkip') : t('common.skip')}
                </Button>
              ) : null}
              {step === 'done' ? (
                <Button onClick={() => void finish()} data-testid="first-run-finish">
                  {t('firstRun.start')}
                </Button>
              ) : (
                <Button onClick={next} data-testid="first-run-next">
                  {t('common.continue')}
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
