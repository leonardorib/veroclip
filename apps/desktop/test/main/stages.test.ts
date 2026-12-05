import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isStageFresh, runStage, stageKey } from '../../src/main/pipeline/stages'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-stages '))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('stage caching', () => {
  it('runs once, then skips while the key and outputs match', async () => {
    const out = path.join(dir, 'out.txt')
    let runs = 0
    const stage = {
      stage: 'demo',
      key: stageKey({ hash: 'h', v: 1 }),
      outputs: [out],
      run: async () => {
        runs++
        fs.writeFileSync(out, 'x')
      },
    }
    expect(await runStage(dir, stage)).toBe(true)
    expect(await runStage(dir, stage)).toBe(false)
    expect(runs).toBe(1)
    // A new key (new source hash, stage version or params) re-runs it.
    expect(await runStage(dir, { ...stage, key: stageKey({ hash: 'h', v: 2 }) })).toBe(true)
    // A missing output re-runs it.
    fs.rmSync(out)
    expect(await isStageFresh(dir, 'demo', stage.key, [out])).toBe(false)
    expect(runs).toBe(2)
  })
  it('does not mark a stage done when it fails (a crash resumes from here)', async () => {
    const stage = {
      stage: 'flaky',
      key: 'k',
      outputs: [],
      run: async () => {
        throw new Error('interrupted')
      },
    }
    await expect(runStage(dir, stage)).rejects.toThrow('interrupted')
    expect(await isStageFresh(dir, 'flaky', 'k', [])).toBe(false)
  })
})

describe('stage locks', () => {
  it('serializes two runs of the same stage and takes over a dead owner', async () => {
    const { lockStage } = await import('../../src/main/pipeline/stages')
    const order: string[] = []
    const a = await lockStage(dir, 'x', 5)
    const waiting = lockStage(dir, 'x', 5).then((unlock) => {
      order.push('b')
      return unlock
    })
    await new Promise((r) => setTimeout(r, 30))
    order.push('a')
    await a()
    await (await waiting)()
    expect(order).toEqual(['a', 'b'])
    // A lock file left by a process that no longer exists is reclaimed.
    fs.mkdirSync(path.join(dir, 'stages'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'stages', 'y.lock'), '999999')
    const unlock = await lockStage(dir, 'y', 5)
    await unlock()
  })
})
