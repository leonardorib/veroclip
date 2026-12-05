import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type JobProgress, JobQueue, type StageFn, type StageName } from '../../src/main/jobs/queue'
import { LogHub } from '../../src/main/logging/logger'
import { Scrubber } from '../../src/main/logging/scrub'
import { openDatabase } from '../../src/main/storage/db'
import { ProjectStore } from '../../src/main/storage/projects'
import { AppError } from '../../src/shared/errors'

const log = new LogHub(new Scrubber(null)).logger('test')
let dir: string
let store: ProjectStore

async function project(id: string) {
  await store.create({
    schemaVersion: 1,
    id,
    name: id,
    createdAt: new Date().toISOString(),
    language: 'pt',
    source: { kind: 'file', path: '/x.mp4', hash: 'h', sizeBytes: 1 },
  })
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-queue '))
  store = new ProjectStore(openDatabase(':memory:').db, dir, log)
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

function makeQueue(stages: (id: string) => { name: StageName; run: StageFn }[]) {
  const events: string[] = []
  const progress: JobProgress[] = []
  let awake = 0
  const q = new JobQueue({
    projects: store,
    log,
    stagesFor: async (id) => stages(id),
    onProgress: (p) => progress.push(p),
    onChanged: () => {},
    keepAwake: () => {
      awake++
      return () => {
        awake--
      }
    },
  })
  return { q, events, progress, awake: () => awake }
}

describe('JobQueue', () => {
  it('runs one job at a time, stage by stage, and marks projects ready', async () => {
    await project('a1')
    await project('b2')
    const order: string[] = []
    let concurrent = 0
    let maxConcurrent = 0
    const stage = (name: StageName): { name: StageName; run: StageFn } => ({
      name,
      run: async (s) => {
        concurrent++
        maxConcurrent = Math.max(maxConcurrent, concurrent)
        order.push(`${s.projectId}:${name}`)
        s.progress(0.5)
        await new Promise((r) => setTimeout(r, 5))
        concurrent--
      },
    })
    const { q, progress, awake } = makeQueue(() => [stage('prepare'), stage('transcribe')])
    await q.enqueue('a1')
    await q.enqueue('b2')
    await q.whenIdle()
    expect(order).toEqual(['a1:prepare', 'a1:transcribe', 'b2:prepare', 'b2:transcribe'])
    expect(maxConcurrent).toBe(1)
    expect(progress.some((p) => p.projectId === 'a1' && p.progress === 0.5)).toBe(true)
    expect((await store.get('a1'))?.status).toBe('ready')
    expect(awake()).toBe(0)
  })

  it('records the error code and stage when a stage fails, then continues with the next job', async () => {
    await project('a1')
    await project('b2')
    const { q } = makeQueue((id) => [
      {
        name: 'prepare',
        run: async () => {
          if (id === 'a1') throw new AppError('noAudio')
        },
      },
    ])
    await q.enqueue('a1')
    await q.enqueue('b2')
    await q.whenIdle()
    expect(await store.get('a1')).toMatchObject({
      status: 'failed',
      errorCode: 'noAudio',
      stage: 'prepare',
    })
    expect((await store.get('b2'))?.status).toBe('ready')
  })

  it('cancels the running job and queued jobs', async () => {
    await project('a1')
    await project('b2')
    const { q } = makeQueue(() => [
      {
        name: 'transcribe',
        run: (s) =>
          new Promise((_, reject) => {
            // The cancel can land while the job is still starting (a busy machine).
            if (s.signal.aborted) reject(new Error('aborted'))
            s.signal.addEventListener('abort', () => reject(new Error('aborted')))
          }),
      },
    ])
    await q.enqueue('a1')
    await q.enqueue('b2')
    await q.cancel('b2')
    await new Promise((r) => setTimeout(r, 10))
    await q.cancel('a1')
    await q.whenIdle()
    expect(await store.get('a1')).toMatchObject({ status: 'failed', errorCode: 'cancelled' })
    expect(await store.get('b2')).toMatchObject({ status: 'failed', errorCode: 'cancelled' })
  })

  it('resumes projects left queued or processing', async () => {
    await project('a1')
    await project('b2')
    await store.setState('a1', { status: 'processing', stage: 'transcribe' })
    await store.setState('b2', { status: 'ready' })
    const ran: string[] = []
    const { q } = makeQueue((id) => [{ name: 'prepare', run: async () => void ran.push(id) }])
    expect(await q.resume()).toEqual(['a1'])
    await q.whenIdle()
    expect(ran).toEqual(['a1'])
  })
})

describe('JobQueue ETA', () => {
  it('counts only the progress made in this stage when it begins partway', async () => {
    await project('e1')
    let t = 0
    const progress: JobProgress[] = []
    const q = new JobQueue({
      projects: store,
      log,
      now: () => t,
      stagesFor: async () => [
        {
          name: 'preview',
          run: async (s) => {
            // The encode was already 60% done when this stage began.
            s.progress(0.6)
            t = 10_000
            s.progress(0.7)
          },
        },
      ],
      onProgress: (p) => progress.push(p),
      onChanged: () => {},
      keepAwake: () => () => {},
    })
    await q.enqueue('e1')
    await q.whenIdle()
    // 10% in 10 s, 30% left: 30 s, not the 4 s a 70%-from-zero estimate would give.
    expect(progress.at(-1)?.etaSec).toBe(30)
  })
})
