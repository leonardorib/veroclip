/**
 * One window of `audio.wav` as a small AAC file for upload (D-025): 32 kbps, 16 kHz mono,
 * 2.4 MB per 10 minutes. Measured on 2026-11-10: 1.8% of words differ from WAV, against
 * 5–10× the size for FLAC. Never ffmpeg's built-in Opus encoder: Groq can't transcribe its
 * files (research/cloud-transcription.md). The allowlist rejects it anyway.
 */
import fs from 'node:fs'
import path from 'node:path'
import { runFfmpeg } from '../../media/ffmpeg'

export const UPLOAD_MIME = 'audio/mp4'
export const UPLOAD_EXT = '.m4a'
export const UPLOAD_BITRATE = '32k'

export function windowAudioArgs(
  wav: string,
  startSec: number,
  endSec: number,
  out: string,
): string[] {
  return [
    '-ss',
    startSec.toFixed(3),
    '-t',
    Math.max(0.1, endSec - startSec).toFixed(3),
    '-i',
    wav,
    '-vn',
    '-ac',
    '1',
    '-ar',
    '16000',
    '-c:a',
    'aac',
    '-b:a',
    UPLOAD_BITRATE,
    '-f',
    'mp4',
    out,
  ]
}

/** A short silent clip for checking a key (quota headers, word-timing support). */
export function silenceArgs(seconds: number, out: string): string[] {
  return [
    '-f',
    'lavfi',
    '-i',
    `anullsrc=r=16000:cl=mono`,
    '-t',
    String(seconds),
    '-c:a',
    'aac',
    '-b:a',
    UPLOAD_BITRATE,
    '-f',
    'mp4',
    out,
  ]
}

/** Encodes `[startSec, endSec)` of the WAV and returns the file's bytes. The file is removed. */
export async function encodeWindow(
  ffmpeg: string,
  wav: string,
  w: { startSec: number; endSec: number },
  tmpDir: string,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  await fs.promises.mkdir(tmpDir, { recursive: true })
  const out = path.join(
    tmpDir,
    `cloud-${Math.round(w.startSec * 1000)}-${process.pid}${UPLOAD_EXT}`,
  )
  try {
    await runFfmpeg(
      ffmpeg,
      windowAudioArgs(wav, w.startSec, w.endSec, out),
      signal ? { signal } : {},
    )
    return new Uint8Array(await fs.promises.readFile(out))
  } finally {
    await fs.promises.rm(out, { force: true })
  }
}

/** A few seconds of silence as AAC bytes (for "Test key"). */
export async function encodeSilence(
  ffmpeg: string,
  tmpDir: string,
  seconds = 10,
): Promise<Uint8Array> {
  await fs.promises.mkdir(tmpDir, { recursive: true })
  const out = path.join(tmpDir, `cloud-test-${process.pid}${UPLOAD_EXT}`)
  try {
    await runFfmpeg(ffmpeg, silenceArgs(seconds, out))
    return new Uint8Array(await fs.promises.readFile(out))
  } finally {
    await fs.promises.rm(out, { force: true })
  }
}
