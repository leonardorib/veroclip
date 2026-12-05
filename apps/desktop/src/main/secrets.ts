/**
 * API keys on the user's computer (PLAN.md §3, D-035), one file per key in the data
 * folder's `Secrets` folder:
 * - Windows: encrypted with Electron's safeStorage (DPAPI), which never asks the user
 *   anything (`<name>.bin`);
 * - macOS (and anything else): plain text readable only by the user (`<name>.key`,
 *   mode 0600, folder 0700). safeStorage there goes through the Keychain, which asks
 *   for the login password again after every update of an app not signed with a
 *   Developer ID.
 * Keys never go into SQLite, project files, logs or the diagnostics export, and never
 * cross the bridge back to the renderer.
 */
import fs from 'node:fs'
import path from 'node:path'
import { AppError } from '@shared/errors'
import { safeStorage } from 'electron'
import { writeFileAtomic } from './storage/atomic'

const NAME = /^[a-z0-9-]{1,64}$/

/** Encrypt with safeStorage only where it can't prompt: Windows (DPAPI). */
export function encryptsSecrets(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32'
}

export class SecretStore {
  constructor(
    private readonly dir: string,
    private readonly encrypted = encryptsSecrets(),
  ) {}

  private checked(name: string): string {
    if (!NAME.test(name)) throw new AppError('notAllowed', 'invalid secret name')
    return name
  }

  private file(name: string): string {
    return path.join(this.dir, `${this.checked(name)}${this.encrypted ? '.bin' : '.key'}`)
  }

  /** The other format's file: a macOS `.bin` from before D-035. */
  private otherFile(name: string): string {
    return path.join(this.dir, `${this.checked(name)}${this.encrypted ? '.key' : '.bin'}`)
  }

  async set(name: string, value: string): Promise<void> {
    if (this.encrypted) {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new AppError('generic', 'secret encryption unavailable')
      }
      await writeFileAtomic(this.file(name), safeStorage.encryptString(value))
    } else {
      await fs.promises.mkdir(this.dir, { recursive: true, mode: 0o700 })
      await writeFileAtomic(this.file(name), value, 0o600)
    }
    await fs.promises.rm(this.otherFile(name), { force: true })
  }

  async get(name: string): Promise<string | null> {
    const file = this.file(name)
    try {
      const data = await fs.promises.readFile(file)
      return this.encrypted ? safeStorage.decryptString(data) : data.toString('utf8')
    } catch {
      return null
    }
  }

  async has(name: string): Promise<boolean> {
    return fs.existsSync(this.file(name))
  }

  async delete(name: string): Promise<void> {
    await fs.promises.rm(this.file(name), { force: true })
    await fs.promises.rm(this.otherFile(name), { force: true })
  }
}

export function aiKeyName(provider: string): string {
  return `ai-key-${provider}`
}

/** The cloud transcription key (D-025). */
export const GROQ_KEY_NAME = 'stt-key-groq'
