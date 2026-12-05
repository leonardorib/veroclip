#!/usr/bin/env node
// Interruption scenarios on the Mac (v0.md §6): killing the CLI mid-render, killing it
// mid-transcription and re-running, and a full disk (a 60 MB disk image, mounted and
// removed again). Only processes this script started are ever signalled.
//
//   node scripts/robustness/scenarios.mjs [--only kill-render,kill-transcribe,disk-full]
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import {
  cli,
  desktop,
  electronBin,
  ffmpeg,
  MODELS_DIR,
  probeJson,
  REAL_VP9_NAME,
  SCRATCH,
} from './lib.mjs'

const { values: opts } = parseArgs({ options: { only: { type: 'string' } } })
const only = opts.only ? new Set(opts.only.split(',')) : null
const base = path.join(SCRATCH, 'robustness')
const sources = path.join(base, 'sources')
const work = path.join(base, 'scenarios')
fs.rmSync(work, { recursive: true, force: true })
fs.mkdirSync(work, { recursive: true })
const report = []
const say = (m) => {
  console.log(m)
  report.push(m)
}
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))

function ffmpegChildrenOf(pid) {
  const out = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' })
  return out
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter((m) => m && Number(m[2]) === pid && /\/resources\/bin\/.*ffmpeg /.test(m[3]))
    .map((m) => Number(m[1]))
}
function childPids(pid) {
  try {
    return execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .map(Number)
  } catch {
    return []
  }
}
function commandOf(pid) {
  try {
    return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })
      .trim()
      .replace(/.*Contents\//, '')
      .slice(0, 90)
  } catch {
    return '?'
  }
}
function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
function find(dir, pred, acc = []) {
  if (!fs.existsSync(dir)) return acc
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (pred(e.name)) acc.push(p)
    if (e.isDirectory()) find(p, pred, acc)
  }
  return acc
}

/** Spawns the CLI and resolves once `ready(stderrText)` is true; returns the child. */
function spawnCli(args, dataDir, ready) {
  return new Promise((resolve, reject) => {
    const child = spawn(electronBin, ['.', '--cli', ...args], {
      cwd: desktop,
      env: { ...process.env, VEROCLIP_DATA_DIR: dataDir, VEROCLIP_MODELS_DIR: MODELS_DIR },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let err = ''
    child.stderr.on('data', (d) => {
      err += d
    })
    const poll = setInterval(() => {
      if (ready(err)) {
        clearInterval(poll)
        resolve({ child, err: () => err })
      }
    }, 20)
    child.on('close', () => clearInterval(poll))
    child.on('close', () => reject(new Error(`CLI ended before it was ready:\n${err.slice(-500)}`)))
    setTimeout(() => reject(new Error('timeout waiting for the CLI')), 240_000)
  })
}

// ── 1. Kill the CLI in the middle of a render ────────────────────────────────────
async function killRender(signal = 'SIGKILL') {
  say(
    `\n### Kill the CLI mid-render (${signal === 'SIGKILL' ? 'hard kill, like a crash' : 'SIGTERM, like a quit'})`,
  )
  const data = path.join(work, `data-render-${signal}`)
  const imp = await cli(['import', path.join(sources, 'uhd-4k-h264.mp4'), '--lang', 'en'], {
    dataDir: data,
  })
  const { id, folder } = imp.json
  await cli(['ingest', id], { dataDir: data })
  const outDir = path.join(work, 'render-out')
  fs.mkdirSync(outDir, { recursive: true })
  const outFile = path.join(outDir, `killed-${signal}.mp4`)
  const { child } = await spawnCli(
    ['render', id, '--ranges', '0.5-19', '--aspect', '9:16', '--no-captions', '--out', outFile],
    data,
    () => fs.existsSync(path.join(outDir, `.killed-${signal}.partial.mp4`)),
  )
  const partial = path.join(outDir, `.killed-${signal}.partial.mp4`)
  const ffs = ffmpegChildrenOf(child.pid)
  const sizeAtKill = fs.existsSync(partial) ? fs.statSync(partial).size : 0
  say(`- electron pid ${child.pid}, children ${ffs.join(',') || '(none seen)'}`)
  child.kill(signal)
  await wait(2500)
  say(`- ffmpeg still running 2.5 s after the kill: ${ffs.filter(alive).join(',') || 'none'}`)
  const sizeLater = fs.existsSync(partial) ? fs.statSync(partial).size : 0
  say(`- partial file: ${sizeAtKill} bytes at the kill, ${sizeLater} bytes 2.5 s later`)
  for (const p of ffs.filter(alive)) {
    try {
      process.kill(p, 'SIGKILL') // cleanup of our own orphan only
    } catch {}
  }
  say(`- files in the output folder: ${fs.readdirSync(outDir).join(', ') || '(empty)'}`)
  say(
    `- job folders left in the project: ${find(path.join(folder, 'jobs'), (n) => n.startsWith('render-')).length}`,
  )
  // The next render of the same file must succeed and replace everything.
  const again = await cli(
    ['render', id, '--ranges', '0.5-5', '--aspect', '9:16', '--no-captions', '--out', outFile],
    { dataDir: data },
  )
  say(`- re-render after the kill: ${again.ok ? 'ok' : `FAILED (${again.errorCode})`}`)
  say(`- output folder after the re-render: ${fs.readdirSync(outDir).join(', ')}`)
}

// ── 2. Kill the CLI in the middle of transcription, then re-run ───────────────────
async function killTranscribe() {
  say('\n### Kill the CLI mid-transcription, then re-run')
  const data = path.join(work, 'data-transcribe')
  const long = path.join(work, 'long-vp9-10min.mkv')
  const realVp9 = path.join(process.cwd().split('/.claude/worktrees/')[0], REAL_VP9_NAME)
  execFileSync(ffmpeg, [
    '-v',
    'error',
    '-y',
    '-ss',
    '600',
    '-t',
    '600',
    '-i',
    realVp9,
    '-c',
    'copy',
    long,
  ])
  const { child, err } = await spawnCli(['transcribe', long, '--lang', 'pt'], data, (e) =>
    /transcribe [2-9]\d%/.test(e),
  )
  const pid = child.pid
  const kids = childPids(pid)
  child.kill('SIGKILL')
  await wait(2500)
  say(`- killed pid ${pid} at: ${err().trim().split('\n').slice(-1)[0]}`)
  say(
    `- child processes alive 2.5 s after the kill: ${
      kids
        .filter(alive)
        .map((p) => `${p} (${commandOf(p)})`)
        .join(', ') || 'none'
    }`,
  )
  const orphans = kids.filter(alive)
  const t1 = Date.now()
  while (orphans.some(alive) && Date.now() - t1 < 60000) await wait(1000)
  say(
    `- orphans gone after ${((Date.now() - t1) / 1000).toFixed(0)} s more: ${!orphans.some(alive)}`,
  )
  for (const p of kids.filter(alive)) {
    try {
      process.kill(p, 'SIGKILL')
    } catch {}
  }
  const folders = fs.readdirSync(path.join(data, 'Projects')).filter((n) => !n.startsWith('.'))
  const folder = path.join(data, 'Projects', folders[0])
  const wav = path.join(folder, 'media', 'audio.wav')
  const wavM = fs.statSync(wav).mtimeMs
  say(
    `- after the kill: audio.wav ${fs.existsSync(wav) ? 'present' : 'MISSING'}, transcript.json ${fs.existsSync(path.join(folder, 'transcript.json')) ? 'present' : 'absent'}, stamps: ${fs.readdirSync(path.join(folder, 'stages')).join(', ')}`,
  )
  const r = await cli(['transcribe', long, '--lang', 'pt'], { dataDir: data })
  const t = fs.existsSync(path.join(folder, 'transcript.json'))
    ? readJson(path.join(folder, 'transcript.json'))
    : null
  say(
    `- re-run: ${r.ok ? 'ok' : `FAILED (${r.errorCode})`} in ${r.sec.toFixed(0)} s, ${t?.words.length ?? 0} words, project reused: ${/Using project/.test(r.stderr)}`,
  )
  say(
    `- audio.wav untouched by the re-run (resumed from the cached stage): ${fs.statSync(wav).mtimeMs === wavM}`,
  )
  say(
    `- stale lock files left: ${find(path.join(folder, 'stages'), (n) => n.endsWith('.lock')).length}`,
  )
}

// ── 3. Full disk ──────────────────────────────────────────────────────────────────
async function diskFull() {
  say('\n### Full disk (60 MB disk image as the data folder / export folder)')
  if (process.platform !== 'darwin') return say('- skipped: macOS only')
  const dmg = path.join(work, 'tiny.dmg')
  const mnt = path.join(work, 'mnt')
  fs.mkdirSync(mnt, { recursive: true })
  execFileSync(
    'hdiutil',
    ['create', '-size', '60m', '-fs', 'APFS', '-volname', 'VCFull', '-ov', dmg],
    { stdio: 'ignore' },
  )
  execFileSync('hdiutil', ['attach', dmg, '-mountpoint', mnt, '-nobrowse', '-noverify'], {
    stdio: 'ignore',
  })
  try {
    // 1. Export to a full volume: the free-space check should refuse before ffmpeg starts.
    const src = path.join(sources, 'hd-720p.mp4')
    const data = path.join(work, 'data-disk')
    const imp = await cli(['import', src, '--lang', 'en'], { dataDir: data })
    await cli(['ingest', imp.json.id], { dataDir: data })
    const filler = path.join(mnt, 'filler.bin')
    const leave = 400 * 1024
    const fd = fs.openSync(filler, 'w')
    const chunk = Buffer.alloc(1 << 20, 1)
    try {
      for (;;) {
        const s = fs.statfsSync(mnt)
        const free = Number(s.bavail) * Number(s.bsize)
        if (free <= leave + chunk.length) break
        try {
          fs.writeSync(fd, chunk)
        } catch (e) {
          if (e.code === 'ENOSPC') break
          throw e
        }
      }
    } finally {
      fs.closeSync(fd)
    }
    const s = fs.statfsSync(mnt)
    say(`- volume free space: ${((Number(s.bavail) * Number(s.bsize)) / 1024).toFixed(0)} KB`)
    const r1 = await cli(
      [
        'render',
        imp.json.id,
        '--ranges',
        '1-20',
        '--no-captions',
        '--out',
        path.join(mnt, 'out.mp4'),
      ],
      { dataDir: data },
    )
    say(
      `- render to the full volume: ${r1.ok ? 'UNEXPECTEDLY OK' : `failed with ${r1.errorCode}`}; files on the volume: ${
        fs
          .readdirSync(mnt)
          .filter((f) => f !== 'filler.bin' && !f.startsWith('.fseventsd'))
          .join(', ') || 'only the filler'
      }`,
    )

    // 2. The data folder on the volume, which fills up while the app is working: ingest has
    // to fail cleanly (ENOSPC from ffmpeg), and later launches must not hang.
    const data2 = path.join(mnt, 'data')
    fs.rmSync(filler)
    const imp2 = await cli(['import', src, '--lang', 'en'], { dataDir: data2, timeoutMs: 60_000 })
    const fd2 = fs.openSync(filler, 'w')
    const leave2 = 1 * 1024 * 1024
    try {
      for (;;) {
        const st = fs.statfsSync(mnt)
        const free = Number(st.bavail) * Number(st.bsize)
        if (free <= leave2 + chunk.length) break
        try {
          fs.writeSync(fd2, chunk)
        } catch (e) {
          if (e.code === 'ENOSPC') break
          throw e
        }
      }
    } finally {
      fs.closeSync(fd2)
    }
    const describe = (r, limitSec) =>
      r.sec >= limitSec - 1
        ? `HUNG (killed after ${r.sec.toFixed(0)} s): ${r.stderr.match(/Error: [^\n]*/)?.[0] ?? 'no output'}`
        : r.ok
          ? 'ok'
          : `failed with ${r.errorCode ?? 'no error code'}`
    const ing = await cli(['ingest', imp2.json.id], { dataDir: data2, timeoutMs: 60_000 })
    say(`- ingest with the volume full: ${describe(ing, 60)}`)
    say(
      `- partial files left in the project: ${find(imp2.json.folder, (n) => n.includes('.partial')).length}`,
    )
    for (const name of ['square-1080.mp4', 'tiny-3s.mp4']) {
      const again = await cli(['import', path.join(sources, name), '--lang', 'en', '--new'], {
        dataDir: data2,
        timeoutMs: 40_000,
      })
      say(`- another import when even the database cannot grow: ${describe(again, 40)}`)
    }
    say(
      `- database files: ${fs
        .readdirSync(data2)
        .filter((f) => f.startsWith('veroclip.db'))
        .join(', ')}`,
    )
  } finally {
    try {
      execFileSync('hdiutil', ['detach', mnt, '-force'], { stdio: 'ignore' })
    } catch (e) {
      say(`- WARNING: could not detach ${mnt}: ${e.message}`)
    }
    fs.rmSync(dmg, { force: true })
  }
}

for (const [name, fn] of [
  ['kill-render', () => killRender('SIGKILL')],
  ['term-render', () => killRender('SIGTERM')],
  ['kill-transcribe', killTranscribe],
  ['disk-full', diskFull],
]) {
  if (only && !only.has(name)) continue
  try {
    await fn()
  } catch (e) {
    say(`- SCENARIO ERROR (${name}): ${e.message}`)
  }
}
fs.writeFileSync(path.join(work, 'scenarios.md'), `${report.join('\n')}\n`)
void probeJson
