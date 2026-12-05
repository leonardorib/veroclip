/** Settings in the SQLite key-value table, validated with zod on every read. */
import { randomUUID } from 'node:crypto'
import { AI_PROVIDERS, type Settings, type SettingsPatch, SettingsSchema } from '@shared/settings'
import { providerOfPresetModel } from '@veroclip/clip-finder'
import type { AppDatabase } from './storage/db'
import { settings } from './storage/schema'

export class SettingsStore {
  private cache: Settings | null = null
  private readonly listeners = new Set<(s: Settings) => void>()

  constructor(private readonly db: AppDatabase) {}

  async get(): Promise<Settings> {
    if (this.cache) return this.cache
    const rows = await this.db.select().from(settings)
    const obj: Record<string, unknown> = {}
    for (const r of rows) {
      try {
        obj[r.key] = JSON.parse(r.value)
      } catch {
        // Ignore a corrupt value; the default applies.
      }
    }
    const migrated = migrateLegacyAi(obj.ai)
    const aiMigrated = migrated !== obj.ai
    if (aiMigrated) obj.ai = migrated
    const parsed = SettingsSchema.safeParse(obj)
    let value = parsed.success ? parsed.data : SettingsSchema.parse({})
    if (!parsed.success) {
      // Keep whatever individual keys are still valid.
      for (const [k, v] of Object.entries(obj)) {
        const one = SettingsSchema.safeParse({ ...value, [k]: v })
        if (one.success) value = one.data
      }
    }
    if (aiMigrated) await this.write({ ai: value.ai })
    if (!value.installId) {
      value = { ...value, installId: randomUUID() }
      await this.write({ installId: value.installId })
    }
    this.cache = value
    return value
  }

  async update(patch: SettingsPatch): Promise<Settings> {
    const current = await this.get()
    const next = SettingsSchema.parse({
      ...current,
      ...patch,
      ai: {
        ...current.ai,
        ...(patch.ai ?? {}),
        models: { ...current.ai.models, ...(patch.ai?.models ?? {}) },
        baseUrls: { ...current.ai.baseUrls, ...(patch.ai?.baseUrls ?? {}) },
      },
      transcription: { ...current.transcription, ...(patch.transcription ?? {}) },
    })
    return this.commit(current, next)
  }

  /**
   * Main process only: the app's own transcription record (Groq's allowance, this
   * machine's local speed, the month's usage). The renderer can't write these.
   */
  async recordTranscription(patch: Partial<Settings['transcription']>): Promise<Settings> {
    const current = await this.get()
    const next = SettingsSchema.parse({
      ...current,
      transcription: { ...current.transcription, ...patch },
    })
    return this.commit(current, next)
  }

  /** Called after every change (the bridge broadcasts `settings:changed`). */
  onChange(listener: (s: Settings) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private async commit(current: Settings, next: Settings): Promise<Settings> {
    const changed: Record<string, unknown> = {}
    for (const key of Object.keys(next) as (keyof Settings)[]) {
      if (JSON.stringify(next[key]) !== JSON.stringify(current[key])) changed[key] = next[key]
    }
    await this.write(changed)
    this.cache = next
    for (const l of this.listeners) l(next)
    return next
  }

  private async write(values: Record<string, unknown>): Promise<void> {
    for (const [key, value] of Object.entries(values)) {
      const v = JSON.stringify(value)
      await this.db
        .insert(settings)
        .values({ key, value: v })
        .onConflictDoUpdate({ target: settings.key, set: { value: v } })
    }
  }
}

type Provider = Settings['ai']['provider']

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/**
 * Settings saved before 2026-12-05 had one `model` and one `baseUrl` for every provider,
 * so switching providers kept the other provider's model and URL. The model moves to the
 * provider whose suggestion it is (`qwen3.5:4b` → Ollama), else to the selected provider;
 * the base URL to the selected provider (never Ollama, which has its own address).
 * Returns the same object when there's nothing to move.
 */
export function migrateLegacyAi(raw: unknown): unknown {
  if (!isRecord(raw)) return raw
  const { model, baseUrl, ...rest } = raw
  if (model === undefined && baseUrl === undefined) return raw
  const provider: Provider = (AI_PROVIDERS as readonly unknown[]).includes(rest.provider)
    ? (rest.provider as Provider)
    : 'openai'
  const models: Record<string, unknown> = isRecord(rest.models) ? { ...rest.models } : {}
  const baseUrls: Record<string, unknown> = isRecord(rest.baseUrls) ? { ...rest.baseUrls } : {}
  if (typeof model === 'string' && model.trim()) {
    const owner = providerOfPresetModel(model) ?? provider
    models[owner] ??= model.trim()
  }
  if (typeof baseUrl === 'string' && baseUrl.trim() && provider !== 'ollama') {
    baseUrls[provider] ??= baseUrl.trim()
  }
  return { ...rest, models, baseUrls }
}
