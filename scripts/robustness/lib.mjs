// Shared helpers for the robustness scripts: running the dev CLI, ffprobe, and the
// audio/video measurements (speech alignment by envelope correlation, flash/beep onsets).
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const desktop = path.join(root, 'apps/desktop')
export const binDir = path.join(desktop, 'resources/bin', `${process.platform}-${process.arch}`)
/** The Electron binary itself, so a signal sent to a spawned CLI reaches the app (not a node wrapper). */
export const electronBin = createRequire(path.join(desktop, 'package.json'))('electron')
export const ffmpeg = path.join(binDir, 'ffmpeg')
export const ffprobe = path.join(binDir, 'ffprobe')
/** Where generated media, data folders and reports go (never the repo). */
export const SCRATCH = process.env.VEROCLIP_SCRATCH ?? path.join(os.tmpdir(), 'veroclip-scratch')
export const MODELS_DIR =
  process.env.VEROCLIP_MODELS_DIR ?? path.join(SCRATCH, 'transcribe-data/Models')
/** The two real podcasts the scripts take pictures from (git-ignored, in local/). */
export const REAL_AV1_NAME = 'local/podcast-b.webm'
export const REAL_VP9_NAME = 'local/podcast-a.webm'

/**
 * Runs `electron . --cli <args>` in apps/desktop (build first: `pnpm -C apps/desktop exec
 * electron-vite build`). Resolves with the exit code, output, the AppError code the CLI
 * printed (`error-code: x`) and the last JSON line of stdout.
 */
export function cli(args, { dataDir, timeoutMs = 600_000, onSpawn } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const child = spawn(electronBin, ['.', '--cli', ...args], {
      cwd: desktop,
      env: { ...process.env, VEROCLIP_DATA_DIR: dataDir, VEROCLIP_MODELS_DIR: MODELS_DIR },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    onSpawn?.(child)
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => {
      stdout += d
    })
    child.stderr.on('data', (d) => {
      stderr += d
    })
    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      const jsonLine = stdout
        .split('\n')
        .reverse()
        .find((l) => l.startsWith('{'))
      let json = null
      try {
        json = jsonLine ? JSON.parse(jsonLine) : null
      } catch {}
      const errorCode = /^error-code: (\w+)$/m.exec(stderr)?.[1] ?? null
      resolve({
        code,
        signal,
        stdout,
        stderr,
        json,
        errorCode,
        sec: (Date.now() - t0) / 1000,
        ok: code === 0,
      })
    })
  })
}

export function probeJson(file) {
  try {
    return JSON.parse(
      execFileSync(
        ffprobe,
        ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      ),
    )
  } catch {
    return null
  }
}

export function rotationOf(stream) {
  return stream.side_data_list?.find((d) => 'rotation' in d)?.rotation ?? 0
}

/** Decodes the whole file with ffmpeg; returns the error text (empty when clean). */
export function decodeErrors(file) {
  const r = spawnSyncText(ffmpeg, ['-v', 'error', '-i', file, '-f', 'null', '-'])
  return r.stderr.trim()
}

function spawnSyncText(cmd, args) {
  try {
    const out = execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 1 << 28,
    })
    return { stdout: out, stderr: '' }
  } catch (err) {
    return { stdout: err.stdout ?? '', stderr: String(err.stderr ?? err.message) }
  }
}

/** Mono s16le PCM at 8 kHz (Float32 in -1..1) of an audio stream; `map` like `0:a:0`. */
export function pcm8k(file, map = '0:a:0', { padStart = true } = {}) {
  const af = padStart ? ['-af', 'aresample=async=1:first_pts=0'] : []
  const buf = execFileSync(
    ffmpeg,
    ['-v', 'error', '-i', file, '-map', map, ...af, '-ac', '1', '-ar', '8000', '-f', 's16le', '-'],
    { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] },
  )
  const n = Math.floor(buf.length / 2)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2) / 32768
  return out
}

const BIN = 80 // samples per envelope bin at 8 kHz = 10 ms

export function envelope(samples) {
  const bins = Math.floor(samples.length / BIN)
  const env = new Float32Array(bins)
  for (let b = 0; b < bins; b++) {
    let s = 0
    for (let i = 0; i < BIN; i++) s += Math.abs(samples[b * BIN + i])
    env[b] = s / BIN
  }
  return env
}

/** Cuts ranges (seconds) out of a PCM buffer at 8 kHz and joins them. */
export function sliceRanges(samples, ranges) {
  const parts = ranges.map(([s, e]) =>
    samples.subarray(Math.round(s * 8000), Math.min(samples.length, Math.round(e * 8000))),
  )
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/**
 * How many milliseconds `test` lags behind `ref` (positive: late), by normalized
 * cross-correlation of their loudness envelopes, searched within ±maxLagSec.
 */
export function bestLagMs(ref, test, maxLagSec = 1.5) {
  const a = envelope(ref)
  const b = envelope(test)
  const n = Math.min(a.length, b.length)
  const maxLag = Math.round(maxLagSec * 100)
  const mean = (x) => x.reduce((s, v) => s + v, 0) / (x.length || 1)
  let best = { lag: 0, r: -2 }
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    const xs = []
    const ys = []
    for (let i = 0; i < n; i++) {
      const j = i + lag
      if (j < 0 || j >= b.length) continue
      xs.push(a[i])
      ys.push(b[j])
    }
    if (xs.length < 50) continue
    const mx = mean(xs)
    const my = mean(ys)
    let sxy = 0
    let sxx = 0
    let syy = 0
    for (let i = 0; i < xs.length; i++) {
      const dx = xs[i] - mx
      const dy = ys[i] - my
      sxy += dx * dy
      sxx += dx * dx
      syy += dy * dy
    }
    const r = sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0
    if (r > best.r) best = { lag, r }
  }
  return { lagMs: best.lag * 10, r: best.r }
}

/** Onset times (s) of loud bursts in a PCM buffer (rising edges of the envelope). */
export function beepOnsets(samples) {
  const env = envelope(samples)
  const max = Math.max(...env, 1e-9)
  const on = env.map((v) => v > max * 0.3)
  const out = []
  for (let i = 0; i < on.length; i++) if (on[i] && (i === 0 || !on[i - 1])) out.push(i / 100)
  return out
}

/** Onset times (s) of white flashes in a video (rising edges of the mean luma). */
export function flashOnsets(file) {
  const r = spawnSyncRaw(ffmpeg, [
    '-v',
    'error',
    '-i',
    file,
    '-map',
    '0:v:0',
    '-vf',
    'scale=16:16,format=gray,signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=-',
    '-f',
    'null',
    '-',
  ])
  const out = []
  let t = null
  let prevOn = false
  for (const line of r.split('\n')) {
    const m = /pts_time:([\d.]+)/.exec(line)
    if (m) t = Number(m[1])
    const y = /YAVG=([\d.]+)/.exec(line)
    if (y && t !== null) {
      const on = Number(y[1]) > 140
      if (on && !prevOn) out.push(t)
      prevOn = on
    }
  }
  return out
}

function spawnSyncRaw(cmd, args) {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 1 << 28,
    })
  } catch (err) {
    return String(err.stdout ?? '')
  }
}

/** Phase error in seconds of an onset time against a train of period P starting at `off`. */
export function phaseError(t, off, period) {
  const m = (((t - off) % period) + period) % period
  return m > period / 2 ? m - period : m
}
