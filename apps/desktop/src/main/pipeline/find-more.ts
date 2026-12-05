/**
 * "Find more clips" on the Clips screen (design.md §3): asks the finder for more clips
 * than the project has, and keeps only those that are new (ClipEdits.appendClips).
 */
import fs from 'node:fs'
import { AppError } from '@shared/errors'
import { type ClipFinderRunner, findClips } from '@veroclip/clip-finder'
import { TranscriptSchema } from '@veroclip/core'
import type { MainContext } from '../context'
import { readJson } from '../storage/atomic'
import type { ClipEdits } from '../storage/clip-edits'
import { projectFile } from '../storage/project-files'
import { toAppError } from './find-clips-stage'

export async function findMoreClips(
  ctx: MainContext,
  edits: ClipEdits,
  projectId: string,
  runner: ClipFinderRunner,
  signal?: AbortSignal,
): Promise<number> {
  const folder = ctx.projects.folderOf(projectId)
  const transcriptFile = projectFile(folder, 'transcript')
  if (!fs.existsSync(transcriptFile)) throw new AppError('transcriptMissing')
  const transcript = await readJson(transcriptFile, TranscriptSchema)
  if (!transcript) throw new AppError('transcriptMissing')
  const current = (await ctx.projects.clips(projectId))?.clips ?? []
  try {
    const result = await findClips(transcript, runner, {
      maxClips: Math.min(40, current.length + 8),
      ...(signal ? { signal } : {}),
    })
    const added = await edits.appendClips(projectId, result.file.clips)
    await ctx.projects.index(projectId)
    ctx.log.info('found more clips', { added: added.length, calls: result.calls })
    return added.length
  } catch (err) {
    throw toAppError(err)
  }
}
