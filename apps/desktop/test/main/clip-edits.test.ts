import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LogHub } from '../../src/main/logging/logger'
import { Scrubber } from '../../src/main/logging/scrub'
import { ClipEdits } from '../../src/main/storage/clip-edits'
import { openDatabase } from '../../src/main/storage/db'
import { ProjectStore } from '../../src/main/storage/projects'

const log = new LogHub(new Scrubber(null)).logger('test')
let dir: string
let store: ProjectStore
let edits: ClipEdits

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-edits '))
  store = new ProjectStore(openDatabase(':memory:').db, dir, log)
  edits = new ClipEdits(store)
  await store.create({
    schemaVersion: 1,
    id: 'p1',
    name: 'p',
    createdAt: new Date().toISOString(),
    language: 'pt',
    source: { kind: 'file', path: '/x.mp4', hash: 'h', sizeBytes: 1 },
  })
  const clip = (id: string, s: number, e: number, score: number) => ({
    id,
    ranges: [[s, e]],
    title: id,
    score,
    hook: '',
    reason: '',
    keywords: [],
    favorite: false,
    origin: 'ai',
  })
  fs.writeFileSync(
    path.join(dir, 'p1', 'clips.json'),
    JSON.stringify({
      version: 1,
      sourceHash: 'h',
      finder: { provider: 'x', model: 'y', promptVersion: 'v1' },
      clips: [clip('c1', 10, 40, 70), clip('c2', 100, 150, 90)],
    }),
  )
  fs.writeFileSync(
    path.join(dir, 'p1', 'transcript.json'),
    JSON.stringify({
      version: 1,
      language: 'pt',
      engine: { name: 't', model: 't' },
      sourceHash: 'h',
      duration: 600,
      words: Array.from({ length: 300 }, (_, i) => ({
        text: `w${i}`,
        start: i * 2,
        end: i * 2 + 1.5,
      })),
    }),
  )
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('ClipEdits', () => {
  it('loads editor data with rank, context words and a default layout', async () => {
    const d = await edits.editorData('p1', 'c1')
    expect(d.rank).toBe(2)
    expect(d.clipIds).toEqual(['c2', 'c1'])
    expect(d.layout.segments).toHaveLength(1)
    expect(d.words[0]!.start).toBe(0)
    expect(d.words.at(-1)!.start).toBeLessThan(160 + 1)
  })

  it('saves trims and keeps a saved layout covering the clip', async () => {
    const d = await edits.editorData('p1', 'c1')
    await edits.setLayout('p1', 'c1', d.layout)
    const clip = await edits.updateClip('p1', 'c1', {
      ranges: [
        [5, 20],
        [25, 45],
      ],
      title: 'Novo',
    })
    expect(clip.ranges).toEqual([
      [5, 20],
      [25, 45],
    ])
    const again = await edits.editorData('p1', 'c1')
    expect(again.clip.title).toBe('Novo')
    expect(again.layout.segments[0]!.start).toBe(5)
    expect(again.layout.segments.at(-1)!.end).toBe(45)
  })

  it('serializes concurrent saves and rejects invalid layouts', async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        edits.updateClip('p1', 'c2', { title: `t${i}`, favorite: i % 2 === 0 }),
      ),
    )
    const d = await edits.editorData('p1', 'c2')
    expect(d.clip.title).toBe('t19')
    const bad = { ...d.layout, segments: [{ ...d.layout.segments[0]!, end: 120 }] }
    await expect(edits.setLayout('p1', 'c2', bad)).rejects.toThrow(/invalid layout/)
  })
})

describe('ClipEdits.duplicateClip / deleteClip (the clip card menu)', () => {
  it('copies the clip and its layout right after the original', async () => {
    const d = await edits.editorData('p1', 'c1')
    const layout = { ...d.layout, aspect: '1:1' as const }
    await edits.setLayout('p1', 'c1', layout)
    const copy = await edits.duplicateClip('p1', 'c1', 'c1 (copy)')
    expect(copy).toMatchObject({ id: 'c1-copy', title: 'c1 (copy)', origin: 'user' })
    expect(copy.ranges).toEqual([[10, 40]])
    const again = await edits.editorData('p1', 'c1-copy')
    // Same score as c1: ranks right after it.
    expect(again.clipIds).toEqual(['c2', 'c1', 'c1-copy'])
    expect(again.layout.aspect).toBe('1:1')
    // Copies of copies get numbered ids, never "-copy-copy".
    expect((await edits.duplicateClip('p1', 'c1-copy', 'x')).id).toBe('c1-copy2')
    expect((await edits.duplicateClip('p1', 'c1', 'y')).id).toBe('c1-copy3')
    // Editing the copy leaves the original alone.
    await edits.updateClip('p1', 'c1-copy', { ranges: [[12, 30]] })
    expect((await edits.editorData('p1', 'c1')).clip.ranges).toEqual([[10, 40]])
  })

  it('deletes the clip and its layout; deleting twice is harmless', async () => {
    const d = await edits.editorData('p1', 'c2')
    await edits.setLayout('p1', 'c2', d.layout)
    await edits.deleteClip('p1', 'c2')
    await edits.deleteClip('p1', 'c2')
    expect((await edits.editorData('p1', 'c1')).clipIds).toEqual(['c1'])
    const layouts = JSON.parse(fs.readFileSync(path.join(dir, 'p1', 'layout.json'), 'utf8'))
    expect(layouts.clips.c2).toBeUndefined()
    await expect(edits.duplicateClip('p1', 'c2', 'x')).rejects.toThrow(/not found/)
    // What the bridge handler does next, so the Clips screen refetches.
    await store.index('p1')
    expect((await store.get('p1'))?.clipCount).toBe(1)
  })
})

describe('ClipEdits.appendClips (Find more clips)', () => {
  it('appends only clips that do not overlap existing ones by more than half', async () => {
    const mk = (id: string, s: number, e: number) => ({
      id,
      ranges: [[s, e]] as [number, number][],
      title: id,
      score: 60,
      hook: '',
      reason: '',
      keywords: [],
      favorite: false,
      origin: 'ai' as const,
    })
    const added = await edits.appendClips('p1', [
      mk('c1', 12, 38), // overlaps c1 (10–40) almost fully: dropped
      mk('n1', 35, 70), // overlaps c1 by 5 s of 30: kept, id is free
      mk('c2', 200, 230), // id taken by an existing clip, no overlap: renamed
      mk('n2', 40, 72), // overlaps the just-added n1 by more than half: dropped
    ])
    expect(added.map((c) => c.id)).toEqual(['n1', 'c2-2'])
    const d = await edits.editorData('p1', 'n1')
    expect(d.clipIds).toHaveLength(4)
  })
})
