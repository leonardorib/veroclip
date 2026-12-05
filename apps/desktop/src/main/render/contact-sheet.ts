/**
 * Contact sheets: a grid of frames sampled every few seconds, so a render can be
 * reviewed at a glance (by agents and by the owner).
 */
import fs from 'node:fs'
import path from 'node:path'
import { runFfmpeg } from '../media/ffmpeg'

export interface ContactSheetOptions {
  /** Seconds between frames. */
  every: number
  /** Frames per row. */
  cols: number
  /** Width of each frame in the sheet, pixels. */
  width: number
}

export const CONTACT_SHEET_DEFAULTS: ContactSheetOptions = { every: 2, cols: 4, width: 270 }

export function contactSheetArgs(
  video: string,
  durationSec: number,
  out: string,
  o: ContactSheetOptions = CONTACT_SHEET_DEFAULTS,
): string[] {
  const every = Math.max(0.05, o.every)
  const cols = Math.max(1, Math.round(o.cols))
  const count = Math.max(1, Math.ceil(durationSec / every))
  const rows = Math.max(1, Math.ceil(count / cols))
  const width = Math.max(16, Math.round(o.width / 2) * 2)
  return [
    '-i',
    video,
    '-an',
    '-sn',
    '-vf',
    `fps=1/${every},scale=${width}:-2:flags=bicubic,tile=${cols}x${rows}:padding=4:margin=4:color=0x202020`,
    '-frames:v',
    '1',
    '-update',
    '1',
    '-c:v',
    'png',
    '-f',
    'image2',
    out,
  ]
}

export async function makeContactSheet(
  ffmpeg: string,
  video: string,
  durationSec: number,
  out: string,
  o: ContactSheetOptions = CONTACT_SHEET_DEFAULTS,
  signal?: AbortSignal,
): Promise<void> {
  await fs.promises.mkdir(path.dirname(out), { recursive: true })
  await runFfmpeg(ffmpeg, contactSheetArgs(video, durationSec, out, o), { signal })
}
