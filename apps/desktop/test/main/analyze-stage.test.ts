import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SCHEMA_VERSION } from '@veroclip/core'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {}, BrowserWindow: class {}, ipcMain: {}, protocol: {} }))
const runLayoutStage = vi.hoisted(() => vi.fn())
vi.mock('../../src/main/analysis/stages', () => ({ runLayoutStage }))

const { analyzeFacesStage, clipLogFields } = await import('../../src/main/jobs/analyze-stage')
const { AppError } = await import('../../src/shared/errors')

const ms = { shots: 900, faces: 30_000, speech: 40, plan: 12 }

describe('the face stage log', () => {
  it('records where an analyzed clip spent its time, as numbers only', () => {
    const fields = clipLogFields({
      analyzedSec: 64.04,
      detector: 'mediapipe',
      fps: 10,
      ms,
      faces: {
        faces: {} as never,
        stats: {
          frameSize: { width: 640, height: 360 },
          detector: 'mediapipe',
          delegate: 'CPU',
          analyzedFrames: 192,
          decodedFrames: 1920,
          wallMs: 29_000,
          detectMs: 25_000,
          readMs: 0,
          mainMs: 15_000,
          tileMs: 6000,
          roiMs: 4000,
          setupMs: 400,
          tileRuns: 96,
          roiRuns: 300,
          gpu: 'ANGLE (AMD, AMD Radeon(TM) Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)',
          videoDecode: 'any',
        },
      },
    })
    expect(fields).toMatchObject({
      sourceSec: 64,
      fps: 10,
      cached: false,
      shotsMs: 900,
      facesMs: 30_000,
      detector: 'mediapipe',
      delegate: 'CPU',
      videoDecode: 'any',
      frames: 192,
      mainMs: 15_000,
      tileMs: 6000,
      roiMs: 4000,
      msPerFrame: 130.2,
    })
    // The GPU name goes in the stage summary once, not on every clip line.
    expect(fields).not.toHaveProperty('gpu')
    const strings = Object.values(fields).filter((v) => typeof v === 'string')
    expect(strings).toEqual(['mediapipe', 'CPU', 'any'])
  })

  it('marks a clip whose faces came from the cache', () => {
    const fields = clipLogFields({
      analyzedSec: 30,
      detector: 'yunet',
      fps: 3,
      ms,
      faces: { faces: {} as never, stats: null },
    })
    expect(fields.cached).toBe(true)
    expect(fields.detector).toBe('yunet')
    expect(fields).not.toHaveProperty('delegate')
  })
})

describe('the face stage on a computer where analysis is too slow', () => {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
  const ctxFor = (folder: string) =>
    ({
      projects: { folderOf: () => folder },
      log: { ...log, child: () => log },
    }) as never
  const clip = (id: string, at: number) => ({
    id,
    ranges: [[at, at + 30]],
    title: id,
    score: 80,
  })

  function project(ids: string[]): string {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-faces-'))
    fs.writeFileSync(
      path.join(folder, 'clips.json'),
      JSON.stringify({
        version: SCHEMA_VERSION,
        sourceHash: 'h',
        finder: { provider: 'sample', model: 'sample', promptVersion: '1' },
        clips: ids.map((id, i) => clip(id, i * 60)),
      }),
    )
    return folder
  }
  const run = (analyzedSec: number) => ({
    analyzedSec,
    detector: 'yunet',
    fps: 3,
    ms,
    faces: { faces: {}, stats: null },
  })

  it('stops at the first clip out of time; it and the clips left keep the default layout', async () => {
    const folder = project(['c1', 'c2', 'c3', 'c4', 'c5'])
    runLayoutStage.mockReset()
    runLayoutStage
      .mockResolvedValueOnce(run(30))
      .mockRejectedValueOnce(new Error('the page threw'))
      .mockRejectedValueOnce(new AppError('faceAnalysisTooSlow', 'over the limit'))
    const progress: number[] = []
    await analyzeFacesStage(ctxFor(folder))({
      projectId: 'p',
      signal: new AbortController().signal,
      progress: (f: number) => progress.push(f),
    } as never)

    // c4 and c5 were never sent to the analyzer.
    expect(runLayoutStage).toHaveBeenCalledTimes(3)
    const framing = JSON.parse(fs.readFileSync(path.join(folder, 'framing.json'), 'utf8'))
    expect(framing).toMatchObject({ tooSlow: ['c3', 'c4', 'c5'], failed: ['c2'] })
    expect(progress.at(-1)).toBe(1)
    fs.rmSync(folder, { recursive: true, force: true })
  })

  it('records nothing skipped when every clip is analyzed', async () => {
    const folder = project(['c1', 'c2'])
    runLayoutStage.mockReset()
    runLayoutStage.mockResolvedValue(run(30))
    await analyzeFacesStage(ctxFor(folder))({
      projectId: 'p',
      signal: new AbortController().signal,
      progress: () => {},
    } as never)
    const framing = JSON.parse(fs.readFileSync(path.join(folder, 'framing.json'), 'utf8'))
    expect(framing).toMatchObject({ tooSlow: [], failed: [] })
    fs.rmSync(folder, { recursive: true, force: true })
  })
})
