import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { exportFileName, safeFileStem, uniqueName } from '../../src/main/export/file-names'
import { type ExportJob, ExportManager, type RenderRequest } from '../../src/main/export/manager'
import { HeavyLock } from '../../src/main/jobs/heavy-lock'
import { LogHub } from '../../src/main/logging/logger'
import { Scrubber } from '../../src/main/logging/scrub'
import { openDatabase } from '../../src/main/storage/db'
import { ProjectStore } from '../../src/main/storage/projects'
import { AppError } from '../../src/shared/errors'

describe('export file names', () => {
  it('removes characters Windows forbids and avoids reserved names', () => {
    expect(safeFileStem('A/B: "C"? <D>|*')).toBe('A B C D')
    expect(safeFileStem('CON')).toBe('_CON')
    expect(safeFileStem('nul.txt')).toBe('_nul.txt')
    expect(safeFileStem('trailing dots...  ')).toBe('trailing dots')
    expect(safeFileStem('')).toBe('_clip')
    expect(safeFileStem('x'.repeat(200)).length).toBe(80)
  })
  it('names exports by project, rank, title and format, keeping accents', () => {
    expect(
      exportFileName({
        project: 'Episódio 128',
        rank: 1,
        title: 'Por que ninguém te ensina?',
        aspect: '9:16',
      }),
    ).toBe('Episódio 128 - #1 Por que ninguém te ensina (9x16).mp4')
  })
  it('never overwrites an existing file', () => {
    const taken = new Set(['a.mp4', 'a (2).mp4'])
    expect(uniqueName('a.mp4', (n) => taken.has(n))).toBe('a (3).mp4')
    expect(uniqueName('b.mp4', (n) => taken.has(n))).toBe('b.mp4')
  })
})

const log = new LogHub(new Scrubber(null)).logger('test')
let dir: string
let store: ProjectStore

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-export '))
  store = new ProjectStore(openDatabase(':memory:').db, path.join(dir, 'Projects'), log)
  await store.create({
    schemaVersion: 1,
    id: 'p1',
    name: 'Meu Podcast',
    createdAt: new Date().toISOString(),
    language: 'pt',
    source: { kind: 'file', path: '/x.mp4', hash: 'h', sizeBytes: 1 },
  })
  const clip = (id: string, score: number) => ({
    id,
    ranges: [[10, 40]],
    title: `Clip ${id}`,
    score,
    hook: '',
    reason: '',
    keywords: ['ab'],
    favorite: false,
    origin: 'ai',
  })
  fs.writeFileSync(
    path.join(dir, 'Projects', 'p1', 'clips.json'),
    JSON.stringify({
      version: 1,
      sourceHash: 'h',
      finder: { provider: 'x', model: 'y', promptVersion: 'v' },
      clips: [clip('a', 50), clip('b', 90)],
    }),
  )
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

function manager(render: (r: RenderRequest) => Promise<unknown>) {
  const updates: ExportJob[] = []
  const m = new ExportManager({
    projects: store,
    lock: new HeavyLock(),
    log,
    render,
    onUpdate: (j) => updates.push(j),
    defaultTemplateId: 'karaoke',
  })
  return { m, updates }
}

describe('ExportManager', () => {
  it('renders every clip in every format, one at a time, with ranks in the names', async () => {
    const calls: RenderRequest[] = []
    let running = 0
    let max = 0
    const { m } = manager(async (r) => {
      running++
      max = Math.max(max, running)
      calls.push(r)
      r.onProgress?.(0.5)
      fs.writeFileSync(r.outFile, 'x')
      await new Promise((res) => setTimeout(res, 5))
      running--
    })
    const out = path.join(dir, 'Área de Trabalho', 'Exports')
    const job = await m.start({
      projectId: 'p1',
      clipIds: ['a', 'b'],
      aspects: ['9:16', '1:1'],
      quality: 'high',
      folder: out,
    })
    const done = await m.wait(job.id)
    expect(done.status).toBe('done')
    expect(max).toBe(1)
    expect(calls.map((c) => c.layout.aspect)).toEqual(['9:16', '1:1', '9:16', '1:1'])
    expect(fs.readdirSync(out).sort()).toEqual([
      'Meu Podcast - #1 Clip b (1x1).mp4',
      'Meu Podcast - #1 Clip b (9x16).mp4',
      'Meu Podcast - #2 Clip a (1x1).mp4',
      'Meu Podcast - #2 Clip a (9x16).mp4',
    ])
    // No transcript yet: rendered without captions.
    expect(calls[0]!.captions).toBeNull()
  })

  it('records failures per item and keeps going', async () => {
    const { m } = manager(async (r) => {
      if (r.outFile.includes('Clip a')) throw new AppError('diskFull')
    })
    const job = await m.start({
      projectId: 'p1',
      clipIds: ['a', 'b'],
      aspects: ['9:16'],
      quality: 'standard',
      folder: dir,
    })
    const done = await m.wait(job.id)
    expect(done.status).toBe('failed')
    expect(done.items.map((i) => [i.clipId, i.status, i.errorCode])).toEqual([
      ['a', 'failed', 'diskFull'],
      ['b', 'done', null],
    ])
  })

  it('cancels the rest of a batch', async () => {
    const { m } = manager(
      (r) =>
        new Promise((_, reject) => {
          r.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    )
    const job = await m.start({
      projectId: 'p1',
      clipIds: ['a', 'b'],
      aspects: ['9:16'],
      quality: 'high',
      folder: dir,
    })
    await new Promise((r) => setTimeout(r, 10))
    m.cancel(job.id)
    const done = await m.wait(job.id)
    expect(done.status).toBe('cancelled')
    expect(done.items.every((i) => i.status === 'cancelled')).toBe(true)
  })
})
