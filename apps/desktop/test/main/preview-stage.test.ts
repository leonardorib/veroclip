import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {}, safeStorage: {}, utilityProcess: {} }))

const { previewStageKey, runPreviewStage } = await import('../../src/main/pipeline/ingest-stage')
const { markStageDone } = await import('../../src/main/pipeline/stages')

let dir: string | null = null
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  dir = null
})

/** A project whose source video is gone (moved or deleted after processing). */
function projectWithoutSource() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip préview '))
  fs.mkdirSync(path.join(dir, 'media'))
  const redactions: string[] = []
  const ctx = {
    projects: {
      folderOf: () => dir!,
      manifest: async () => ({
        source: { kind: 'file', path: path.join(dir!, 'gone', 'Entrevista João.mp4'), hash: 'h1' },
      }),
      index: async () => {},
    },
    scrubber: { addRedaction: (s: string) => redactions.push(s) },
  }
  return { ctx: ctx as never, folder: dir, redactions }
}

describe('the preview stage', () => {
  it('serves a finished copy without the source video', async () => {
    const { ctx, folder, redactions } = projectWithoutSource()
    fs.writeFileSync(path.join(folder, 'media', 'preview.mp4'), 'mp4')
    fs.writeFileSync(path.join(folder, 'media', 'thumb.jpg'), 'jpg')
    await markStageDone(folder, 'preview', previewStageKey('h1'))
    expect(await runPreviewStage(ctx, 'p1')).toBe(path.join(folder, 'media', 'preview.mp4'))
    // The source's file name is still kept out of the logs.
    expect(redactions).toEqual(['Entrevista João.mp4'])
  })

  it('needs the source when the copy must be made', async () => {
    const { ctx } = projectWithoutSource()
    await expect(runPreviewStage(ctx, 'p1')).rejects.toMatchObject({ code: 'fileNotFound' })
  })
})
