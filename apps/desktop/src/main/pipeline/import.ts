/**
 * Import a local video file as a project (the entry point for both the app and the CLI).
 * The original file is not copied; the project references it and caches everything
 * derived from it by its content hash.
 */
import fs from 'node:fs'
import path from 'node:path'
import { AppError } from '@shared/errors'
import type { ProjectManifest } from '@veroclip/core'
import type { MainContext } from '../context'
import { sourceHash } from '../media/hash'
import { probeFile } from '../media/probe'
import { newProjectId } from '../storage/projects'
import { mediaTools } from './media'

export interface ImportOptions {
  file: string
  language: string
  name?: string
  /** Reuse an existing project with the same source hash and language (the CLI does). */
  reuse?: boolean
  /** Only this part of the video (D-025), clamped to its duration. */
  range?: [number, number] | null
}

export async function importLocalFile(
  ctx: MainContext,
  o: ImportOptions,
): Promise<{ id: string; reused: boolean }> {
  const file = path.resolve(o.file)
  ctx.scrubber.addRedaction(path.basename(file))
  try {
    const st = await fs.promises.stat(file)
    if (!st.isFile()) throw new AppError('unsupportedFile')
  } catch (err) {
    if (err instanceof AppError) throw err
    throw new AppError('fileNotFound')
  }
  const tools = await mediaTools(ctx)
  const probe = await probeFile(tools.ffprobe, file)
  if (probe.audioStream === null) throw new AppError('noAudio')
  const { hash, sizeBytes } = await sourceHash(file)

  if (o.reuse) {
    for (const p of await ctx.projects.list()) {
      const m = await ctx.projects.manifest(p.id).catch(() => null)
      if (m && m.source.hash === hash && m.language === o.language)
        return { id: p.id, reused: true }
    }
  }

  const id = newProjectId()
  const manifest: ProjectManifest = {
    schemaVersion: 1,
    id,
    name: o.name ?? path.basename(file, path.extname(file)),
    createdAt: new Date().toISOString(),
    language: o.language,
    source: { kind: 'file', path: file, hash, sizeBytes },
    media: probe.info,
  }
  const range = clampRange(o.range ?? null, probe.info.durationSec)
  if (range) manifest.range = range
  await ctx.projects.create(manifest)
  ctx.log.info('project imported', { id, durationSec: Math.round(probe.info.durationSec) })
  return { id, reused: false }
}

/** A usable part of a video, or null for all of it (anything under 10 s is ignored). */
export function clampRange(
  range: [number, number] | null,
  durationSec: number,
): [number, number] | null {
  if (!range) return null
  const a = Math.max(0, Math.min(range[0], durationSec))
  const b = Math.max(0, Math.min(range[1], durationSec))
  if (b - a < 10) return null
  if (a <= 0 && b >= durationSec - 0.5) return null
  return [a, b]
}
