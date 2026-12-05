/**
 * Stage caching (D-019): each pipeline stage writes its outputs into the project folder
 * and then a stamp, `stages/<stage>.json`, holding a key derived from everything the
 * stage depends on (the source hash, the stage version, its parameters). A stage whose
 * stamp key matches and whose outputs exist is skipped, so quitting mid-job resumes
 * from the cached stages and re-running a later stage never repeats earlier ones.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { readJson, writeJsonAtomic } from '../storage/atomic'

const StampSchema = z.object({ stage: z.string(), key: z.string(), completedAt: z.string() })

export function stageKey(parts: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24)
}

function stampFile(projectFolder: string, stage: string): string {
  return path.join(projectFolder, 'stages', `${stage}.json`)
}

export async function isStageFresh(
  projectFolder: string,
  stage: string,
  key: string,
  outputs: string[],
): Promise<boolean> {
  const stamp = await readJson(stampFile(projectFolder, stage), StampSchema).catch(() => null)
  if (!stamp || stamp.key !== key) return false
  return outputs.every((o) => fs.existsSync(o))
}

export async function markStageDone(
  projectFolder: string,
  stage: string,
  key: string,
): Promise<void> {
  await writeJsonAtomic(stampFile(projectFolder, stage), {
    stage,
    key,
    completedAt: new Date().toISOString(),
  })
}

export async function clearStage(projectFolder: string, stage: string): Promise<void> {
  await fs.promises.rm(stampFile(projectFolder, stage), { force: true })
}

export interface StageRun {
  stage: string
  key: string
  outputs: string[]
  run(): Promise<void>
}

/** Runs a stage unless its cached outputs are fresh. Returns true if it ran. */
export async function runStage(
  projectFolder: string,
  s: StageRun,
  force = false,
): Promise<boolean> {
  if (!force && (await isStageFresh(projectFolder, s.stage, s.key, s.outputs))) return false
  const unlock = await lockStage(projectFolder, s.stage)
  try {
    // Another process may have finished it while we waited for the lock.
    if (!force && (await isStageFresh(projectFolder, s.stage, s.key, s.outputs))) return false
    await clearStage(projectFolder, s.stage)
    await s.run()
    await markStageDone(projectFolder, s.stage, s.key)
  } finally {
    await unlock()
  }
  return true
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * A lock file per stage, so two processes (the app and the dev CLI, or two app
 * instances during development) never write the same outputs at once. A lock left by a
 * process that died is taken over.
 */
export async function lockStage(
  projectFolder: string,
  stage: string,
  pollMs = 250,
): Promise<() => Promise<void>> {
  const file = path.join(projectFolder, 'stages', `${stage}.lock`)
  await fs.promises.mkdir(path.dirname(file), { recursive: true })
  for (;;) {
    try {
      await fs.promises.writeFile(file, String(process.pid), { flag: 'wx' })
      return async () => {
        await fs.promises.rm(file, { force: true })
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      const owner = Number((await fs.promises.readFile(file, 'utf8').catch(() => '')).trim())
      if (!owner || !pidAlive(owner)) {
        await fs.promises.rm(file, { force: true })
        continue
      }
      await new Promise((r) => setTimeout(r, pollMs))
    }
  }
}
