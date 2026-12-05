import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { encryptsSecrets, SecretStore } from '../../src/main/secrets'

const safe = vi.hoisted(() => ({ available: true }))

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => safe.available,
    encryptString: (s: string) => Buffer.from(`enc:${Buffer.from(s).toString('base64')}`),
    decryptString: (b: Buffer) => {
      const text = b.toString('utf8')
      if (!text.startsWith('enc:')) throw new Error('not ours')
      return Buffer.from(text.slice(4), 'base64').toString('utf8')
    },
  },
}))

let root: string
let dir: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-sécrets '))
  dir = path.join(root, 'Secrets')
  safe.available = true
})
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('encryptsSecrets', () => {
  it('encrypts only on Windows, where DPAPI never prompts', () => {
    expect(encryptsSecrets('win32')).toBe(true)
    expect(encryptsSecrets('darwin')).toBe(false)
    expect(encryptsSecrets('linux')).toBe(false)
  })
})

describe('SecretStore, plain (macOS)', () => {
  it('saves, reads, reports and deletes a key', async () => {
    const store = new SecretStore(dir, false)
    expect(await store.has('ai-key-openai')).toBe(false)
    expect(await store.get('ai-key-openai')).toBeNull()

    await store.set('ai-key-openai', 'sk-test-123')
    expect(await store.has('ai-key-openai')).toBe(true)
    expect(await store.get('ai-key-openai')).toBe('sk-test-123')
    expect(fs.readFileSync(path.join(dir, 'ai-key-openai.key'), 'utf8')).toBe('sk-test-123')

    await store.set('ai-key-openai', 'sk-test-456')
    expect(await store.get('ai-key-openai')).toBe('sk-test-456')

    await store.delete('ai-key-openai')
    expect(await store.has('ai-key-openai')).toBe(false)
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('makes the file readable only by the user', async () => {
    const store = new SecretStore(dir, false)
    await store.set('stt-key-groq', 'gsk-test')
    expect(fs.statSync(path.join(dir, 'stt-key-groq.key')).mode & 0o777).toBe(0o600)
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700)
  })

  it('works without safeStorage', async () => {
    safe.available = false
    const store = new SecretStore(dir, false)
    await store.set('stt-key-groq', 'gsk-test')
    expect(await store.get('stt-key-groq')).toBe('gsk-test')
  })

  it('ignores an old encrypted key and removes it on the next save or delete', async () => {
    fs.mkdirSync(dir)
    const old = path.join(dir, 'ai-key-openai.bin')
    fs.writeFileSync(old, 'enc:b2xk')
    const store = new SecretStore(dir, false)
    expect(await store.has('ai-key-openai')).toBe(false)
    expect(await store.get('ai-key-openai')).toBeNull()

    await store.set('ai-key-openai', 'sk-new')
    expect(fs.existsSync(old)).toBe(false)

    fs.writeFileSync(old, 'enc:b2xk')
    await store.delete('ai-key-openai')
    expect(fs.readdirSync(dir)).toEqual([])
  })
})

describe('SecretStore, encrypted (Windows)', () => {
  it('writes only the encrypted blob and reads it back', async () => {
    const store = new SecretStore(dir, true)
    await store.set('ai-key-anthropic', 'sk-ant-test')
    expect(fs.readdirSync(dir)).toEqual(['ai-key-anthropic.bin'])
    const raw = fs.readFileSync(path.join(dir, 'ai-key-anthropic.bin'), 'utf8')
    expect(raw).not.toContain('sk-ant-test')
    expect(await store.get('ai-key-anthropic')).toBe('sk-ant-test')
    expect(await store.has('ai-key-anthropic')).toBe(true)

    await store.delete('ai-key-anthropic')
    expect(await store.has('ai-key-anthropic')).toBe(false)
  })

  it('refuses to save when encryption is unavailable', async () => {
    safe.available = false
    const store = new SecretStore(dir, true)
    await expect(store.set('ai-key-anthropic', 'sk-ant-test')).rejects.toThrow()
    expect(fs.existsSync(path.join(dir, 'ai-key-anthropic.bin'))).toBe(false)
  })

  it('reads an unreadable blob as no key', async () => {
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'ai-key-anthropic.bin'), 'garbage')
    const store = new SecretStore(dir, true)
    expect(await store.get('ai-key-anthropic')).toBeNull()
  })
})

describe('SecretStore names', () => {
  it('rejects names that could leave the folder', async () => {
    const store = new SecretStore(dir, false)
    await expect(store.set('../x', 'v')).rejects.toThrow()
    await expect(store.set('a/b', 'v')).rejects.toThrow()
    await expect(store.get('A')).rejects.toThrow()
  })
})
