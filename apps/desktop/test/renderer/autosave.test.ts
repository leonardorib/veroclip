import { defaultLayout } from '@veroclip/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Autosaver, type SaveCalls, useSaveStatus } from '../../src/renderer/src/editor/autosave'
import { undo, useEditor } from '../../src/renderer/src/editor/store'
import type { EditorData } from '../../src/shared/editor'

function data(): EditorData {
  const words = Array.from({ length: 20 }, (_, i) => {
    const sentence = Math.floor(i / 4)
    const k = i % 4
    const start = sentence * 5 + k
    return { text: k === 3 ? `w${i}.` : `w${i}`, start, end: start + 0.8 }
  })
  const ranges: [number, number][] = [[0, 23.8]]
  return {
    clip: {
      id: 'c1',
      ranges,
      title: 'T',
      score: 80,
      hook: '',
      reason: '',
      keywords: [],
      favorite: false,
      origin: 'ai',
    },
    rank: 1,
    clipIds: ['c1'],
    layout: defaultLayout(ranges),
    media: null,
    language: 'en',
    words,
    shots: [],
  }
}

function fakeCalls() {
  const log: string[] = []
  const calls: SaveCalls = {
    update: vi.fn(async (_t, patch) => {
      log.push(`update:${Object.keys(patch).sort().join(',')}`)
    }),
    setLayout: vi.fn(async () => {
      log.push('layout')
    }),
  }
  return { calls, log }
}

beforeEach(() => {
  vi.useFakeTimers()
  useEditor.getState().open('p1', 'c1', data())
})
afterEach(() => {
  vi.useRealTimers()
})

describe('autosave', () => {
  it('saves ranges and layout once, 400 ms after the last change, update first', async () => {
    const { calls, log } = fakeCalls()
    const saver = new Autosaver(calls)
    saver.start('p1', 'c1', useEditor.getState().doc!)
    useEditor.getState().toggleSentence(1)
    saver.schedule()
    useEditor.getState().setTitle('New')
    saver.schedule()
    await vi.advanceTimersByTimeAsync(399)
    expect(log).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(log).toEqual(['update:ranges,title', 'layout'])
    expect(useSaveStatus.getState().status).toBe('saved')
  })

  it('saves only what changed, and an undo back to the saved document saves nothing', async () => {
    const { calls, log } = fakeCalls()
    const saver = new Autosaver(calls)
    saver.start('p1', 'c1', useEditor.getState().doc!)
    useEditor.getState().setCrop(0, 0, { cx: 0.7, cy: 0.5 })
    await saver.flush()
    expect(log).toEqual(['layout'])
    undo()
    useEditor.getState().setCaptions({ enabled: false })
    await saver.flush()
    expect(log).toEqual(['layout', 'update:captions', 'layout'])
    await saver.flush()
    expect(log).toHaveLength(3)
  })

  it('saves the clip being left when switching to another clip', async () => {
    const targets: string[] = []
    const calls: SaveCalls = {
      update: vi.fn(async (t) => {
        targets.push(`update:${t.clipId}`)
      }),
      setLayout: vi.fn(async (t) => {
        targets.push(`layout:${t.clipId}`)
      }),
    }
    const saver = new Autosaver(calls)
    saver.start('p1', 'c1', useEditor.getState().doc!)
    useEditor.getState().setTitle('Edited')
    const leaving = saver.flush()
    const other = data()
    other.clip = { ...other.clip, id: 'c2' }
    useEditor.getState().open('p1', 'c2', other)
    saver.start('p1', 'c2', useEditor.getState().doc!)
    await leaving
    await saver.flush()
    expect(targets).toEqual(['update:c1'])
  })

  it('keeps a failed edit and retries it', async () => {
    const { calls, log } = fakeCalls()
    let fail = true
    calls.update = vi.fn(async () => {
      if (fail) throw new Error('disk full')
      log.push('update')
    })
    const saver = new Autosaver(calls)
    saver.start('p1', 'c1', useEditor.getState().doc!)
    useEditor.getState().setTitle('X')
    await expect(saver.flush()).rejects.toThrow('disk full')
    expect(useSaveStatus.getState().status).toBe('error')
    fail = false
    await vi.advanceTimersByTimeAsync(3000)
    expect(log).toEqual(['update'])
    expect(useSaveStatus.getState().status).toBe('saved')
  })
})
