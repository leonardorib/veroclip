import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { baseUrlOf, modelOf } from '@shared/settings'
import { ProjectManifestSchema } from '@veroclip/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LogHub } from '../../src/main/logging/logger'
import { Scrubber } from '../../src/main/logging/scrub'
import { migrateLegacyAi, SettingsStore } from '../../src/main/settings-store'
import { readJson, writeJsonAtomic } from '../../src/main/storage/atomic'
import { bundledMigrations, openDatabase } from '../../src/main/storage/db'
import { newProjectId, ProjectStore } from '../../src/main/storage/projects'

let dir: string
const log = new LogHub(new Scrubber(null)).logger('test')

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-tést '))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function manifest(id: string, name = 'Vídeo de teste') {
  return {
    schemaVersion: 1 as const,
    id,
    name,
    createdAt: new Date().toISOString(),
    language: 'pt',
    source: {
      kind: 'file' as const,
      path: path.join(dir, 'Área de Trabalho', 'v.mp4'),
      hash: 'h1',
      sizeBytes: 10,
    },
  }
}

describe('atomic files', () => {
  it('writes, reads and validates JSON without leaving temp files', async () => {
    const file = path.join(dir, 'sub', 'project.json')
    await writeJsonAtomic(file, manifest('p1'))
    await writeJsonAtomic(file, manifest('p1', 'Renamed'))
    expect((await readJson(file, ProjectManifestSchema))?.name).toBe('Renamed')
    expect(fs.readdirSync(path.dirname(file))).toEqual(['project.json'])
    expect(await readJson(path.join(dir, 'missing.json'), ProjectManifestSchema)).toBeNull()
  })
})

describe('database', () => {
  it('applies bundled migrations once and backs up before migrating an existing file', () => {
    expect(bundledMigrations().length).toBeGreaterThan(0)
    const file = path.join(dir, 'veroclip.db')
    const a = openDatabase(file)
    expect(a.fresh).toBe(true)
    a.close()
    const b = openDatabase(file)
    expect(b.fresh).toBe(false)
    const tables = b.raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {
      name: string
    }[]
    expect(tables.map((t) => t.name)).toEqual(
      expect.arrayContaining(['projects', 'settings', '__veroclip_migrations']),
    )
    b.close()
  })
  it('recovers from a corrupt file by starting fresh', () => {
    const file = path.join(dir, 'veroclip.db')
    fs.writeFileSync(file, 'this is not a database'.repeat(100))
    const db = openDatabase(file)
    expect(db.fresh).toBe(true)
    db.close()
    expect(fs.readdirSync(dir).some((f) => f.includes('.corrupt-'))).toBe(true)
  })
})

describe('ProjectStore', () => {
  it('creates, renames, lists, deletes and rebuilds the index from folders', async () => {
    const db = openDatabase(':memory:')
    const root = path.join(dir, 'Projects')
    const store = new ProjectStore(db.db, root, log)
    const id = newProjectId()
    expect(id).toMatch(/^\d{8}-[0-9a-f]{10}$/)
    await store.create(manifest(id))
    expect((await store.list()).map((p) => p.status)).toEqual(['queued'])
    await store.rename(id, 'Novo nome')
    await store.setState(id, { status: 'processing', stage: 'transcribe', progress: 0.5 })

    // A second database rebuilt from the same folders sees the same project.
    const db2 = openDatabase(':memory:')
    const store2 = new ProjectStore(db2.db, root, log)
    expect(await store2.rebuildIndex()).toEqual({ indexed: 1, removed: 0 })
    const [p] = await store2.list()
    expect(p).toMatchObject({
      id,
      name: 'Novo nome',
      status: 'processing',
      stage: 'transcribe',
      progress: 0.5,
    })

    await store.delete(id)
    expect(fs.existsSync(path.join(root, id))).toBe(false)
    expect(await store2.rebuildIndex()).toEqual({ indexed: 0, removed: 1 })
  })
  it('refuses ids that could escape the projects folder', () => {
    const db = openDatabase(':memory:')
    const store = new ProjectStore(db.db, path.join(dir, 'Projects'), log)
    expect(() => store.folderOf('../x')).toThrow()
    expect(() => store.folderOf('a\\b')).toThrow()
  })
})

describe('SettingsStore', () => {
  it('returns defaults with an install id, and merges partial updates', async () => {
    const db = openDatabase(':memory:')
    const s = new SettingsStore(db.db)
    const first = await s.get()
    expect(first.uiLanguage).toBe('system')
    expect(first.installId).toMatch(/[0-9a-f-]{36}/)
    await s.update({ ai: { models: { openai: 'some-model' } } })
    const next = await new SettingsStore(db.db).get()
    expect(next.ai.models.openai).toBe('some-model')
    expect(next.ai.provider).toBe('openai')
    expect(next.installId).toBe(first.installId)
  })
  it("keeps each AI provider's model and base URL, so switching back restores them", async () => {
    const db = openDatabase(':memory:')
    const s = new SettingsStore(db.db)
    await s.update({ ai: { provider: 'ollama', models: { ollama: 'qwen3.5:4b' } } })
    await s.update({ ai: { provider: 'openai', models: { openai: 'gpt-x' } } })
    await s.update({ ai: { baseUrls: { openai: 'https://proxy.example/v1' } } })
    let ai = (await new SettingsStore(db.db).get()).ai
    expect(modelOf(ai)).toBe('gpt-x')
    expect(baseUrlOf(ai)).toBe('https://proxy.example/v1')
    await s.update({ ai: { provider: 'ollama' } })
    ai = (await new SettingsStore(db.db).get()).ai
    expect(modelOf(ai)).toBe('qwen3.5:4b')
    expect(baseUrlOf(ai)).toBe('')
    expect(modelOf(ai, 'anthropic')).toBe('')
  })
  it('moves settings saved with one model for every provider to their provider, once', async () => {
    const legacy = (ai: unknown) => {
      const db = openDatabase(':memory:')
      db.raw
        .prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
        .run('ai', JSON.stringify(ai))
      return db
    }
    // A suggested model goes to its own provider, even when another one is selected now.
    let db = legacy({ provider: 'openai', model: 'qwen3.5:4b', baseUrl: '' })
    let ai = (await new SettingsStore(db.db).get()).ai
    expect(ai.models).toEqual({ ollama: 'qwen3.5:4b' })
    expect(modelOf(ai)).toBe('')
    // Written back: the stored value has no old fields left.
    const stored = JSON.parse(
      (db.raw.prepare("SELECT value FROM settings WHERE key = 'ai'").get() as { value: string })
        .value,
    )
    expect(stored).not.toHaveProperty('model')
    expect(stored.models).toEqual({ ollama: 'qwen3.5:4b' })
    // Any other model and the base URL belong to the selected provider.
    db = legacy({ provider: 'openrouter', model: 'some/model', baseUrl: 'https://x.example/v1' })
    ai = (await new SettingsStore(db.db).get()).ai
    expect(ai.models).toEqual({ openrouter: 'some/model' })
    expect(ai.baseUrls).toEqual({ openrouter: 'https://x.example/v1' })
    // Ollama has its own address; a stray base URL is dropped.
    db = legacy({ provider: 'ollama', model: '', baseUrl: 'https://x.example/v1' })
    ai = (await new SettingsStore(db.db).get()).ai
    expect(ai.provider).toBe('ollama')
    expect(ai.models).toEqual({})
    expect(ai.baseUrls).toEqual({})
  })
  it('leaves current AI settings alone', () => {
    const ai = { provider: 'openai', models: { openai: 'x' }, baseUrls: {} }
    expect(migrateLegacyAi(ai)).toBe(ai)
    expect(migrateLegacyAi(undefined)).toBeUndefined()
  })
  it('ignores corrupt values', async () => {
    const db = openDatabase(':memory:')
    db.raw.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('theme', '"purple"')
    db.raw.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('uiLanguage', '"pt-BR"')
    const s = await new SettingsStore(db.db).get()
    expect(s.theme).toBe('system')
    expect(s.uiLanguage).toBe('pt-BR')
  })
})

describe('database errors', () => {
  it('tells corruption apart from a full disk or an I/O error', async () => {
    const { isCorruptionError, isDiskFullError } = await import('../../src/main/storage/db')
    const sqlite = (errcode: number, message: string) =>
      Object.assign(new Error(message), { code: 'ERR_SQLITE_ERROR', errcode })
    expect(isCorruptionError(sqlite(11, 'database disk image is malformed'))).toBe(true)
    expect(isCorruptionError(sqlite(26, 'file is not a database'))).toBe(true)
    expect(isCorruptionError(sqlite(13, 'database or disk is full'))).toBe(false)
    expect(isCorruptionError(sqlite(10 | (13 << 8), 'disk I/O error'))).toBe(false)
    expect(isCorruptionError(Object.assign(new Error('x'), { code: 'ENOSPC' }))).toBe(false)
    expect(isDiskFullError(sqlite(13, 'database or disk is full'))).toBe(true)
    expect(
      isDiskFullError(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })),
    ).toBe(true)
    expect(isDiskFullError(sqlite(11, 'malformed'))).toBe(false)
  })
})

describe('sweepJobFolders', () => {
  it('removes render scratch folders left by a hard kill, and nothing else', async () => {
    const { sweepJobFolders } = await import('../../src/main/storage/projects')
    const root = path.join(dir, 'Projects')
    fs.mkdirSync(path.join(root, 'p1', 'jobs', 'render-abc'), { recursive: true })
    fs.writeFileSync(path.join(root, 'p1', 'jobs', 'render-abc', 'captions.ass'), 'x')
    fs.writeFileSync(path.join(root, 'p1', 'clips.json'), '{}')
    fs.mkdirSync(path.join(root, 'p2'), { recursive: true })
    expect(await sweepJobFolders(root)).toBe(1)
    expect(fs.existsSync(path.join(root, 'p1', 'jobs'))).toBe(false)
    expect(fs.existsSync(path.join(root, 'p1', 'clips.json'))).toBe(true)
  })
})
