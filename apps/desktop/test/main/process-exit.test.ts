import { describe, expect, it } from 'vitest'
import { killRunningProcesses, runProcess } from '../../src/main/media/process'

describe('killRunningProcesses', () => {
  it('stops programs that are still running (what happens when the app exits mid-export)', async () => {
    const run = runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'])
    await new Promise((r) => setTimeout(r, 300))
    expect(killRunningProcesses()).toBe(1)
    const result = await run
    expect(result.signal).toBe('SIGTERM')
  })
  it('has nothing to do when everything finished', async () => {
    await runProcess(process.execPath, ['-e', ''])
    expect(killRunningProcesses()).toBe(0)
  })
})
