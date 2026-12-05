#!/usr/bin/env node
// Runs the robustness sources (make-sources.mjs) through the whole pipeline with the dev
// CLI: import → ingest → transcribe → find-clips --sample → layout → render (9:16, and
// 1:1 for some), and checks every step against what the source should produce.
//
//   node scripts/robustness/run.mjs [--sources <dir>] [--out <dir>] [--only a.mp4,b.mov]
//                                   [--skip-build] [--keep-data]
//
// Writes <out>/results.md and <out>/results.json, contact sheets and renders under <out>.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import {
  beepOnsets,
  bestLagMs,
  cli,
  decodeErrors,
  desktop,
  ffmpeg,
  flashOnsets,
  pcm8k,
  probeJson,
  rotationOf,
  SCRATCH,
  sliceRanges,
} from './lib.mjs'

const { values: opts } = parseArgs({
  options: {
    sources: { type: 'string' },
    out: { type: 'string' },
    only: { type: 'string' },
    'skip-build': { type: 'boolean' },
    'keep-data': { type: 'boolean' },
  },
})
const base = path.join(SCRATCH, 'robustness')
const sourcesDir = path.resolve(opts.sources ?? path.join(base, 'sources'))
const outRoot = path.resolve(opts.out ?? path.join(base, 'out'))
const dataDir = path.join(base, 'data')
const only = opts.only ? new Set(opts.only.split(',')) : null
const manifest = JSON.parse(fs.readFileSync(path.join(sourcesDir, 'manifest.json'), 'utf8')).filter(
  (e) => !only || only.has(e.name),
)

if (!opts['skip-build']) {
  console.log('building…')
  execFileSync('pnpm', ['exec', 'electron-vite', 'build', '--logLevel', 'warn'], {
    cwd: desktop,
    stdio: 'inherit',
  })
}
if (!opts['keep-data']) fs.rmSync(dataDir, { recursive: true, force: true })
fs.mkdirSync(dataDir, { recursive: true })
fs.rmSync(path.join(outRoot, 'renders'), { recursive: true, force: true })
fs.mkdirSync(path.join(outRoot, 'renders'), { recursive: true })

const ALL_STAGES = ['import', 'ingest', 'transcribe', 'find-clips', 'layout', 'render']
const SIZES = { '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350] }
const even = (n) => Math.round(n / 2) * 2
const frac = (r) => {
  const [n, d] = r.split('/').map(Number)
  return d ? n / d : n
}

function mergeRanges(ranges) {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0])
  const out = []
  for (const r of sorted) {
    const last = out[out.length - 1]
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else out.push([...r])
  }
  return out
}
const sumRanges = (rs) => rs.reduce((n, [s, e]) => n + (e - s), 0)
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))
const tailOf = (r) => r.stderr.trim().split('\n').slice(-4).join(' | ').slice(0, 300)

async function runSource(entry, index) {
  const R = {
    name: entry.name,
    note: entry.note ?? '',
    expect: entry.expect,
    outcome: '',
    failures: [],
    info: [],
    renders: [],
    sec: 0,
  }
  const t0 = Date.now()
  const fail = (m) => R.failures.push(m)
  const allowed = entry.expect.split('|')
  const stages = entry.stages ?? ALL_STAGES
  const C = (args, o) => cli(args, { dataDir, ...o })

  // A stage failed: fine when the failure is the expected, clear error.
  const stageFailed = (stage, r) => {
    if (r.errorCode && allowed.includes(r.errorCode)) {
      R.outcome = `rejected (${r.errorCode}) at ${stage}`
      return
    }
    R.outcome = `FAILED at ${stage}${r.errorCode ? ` (${r.errorCode})` : ''}`
    fail(`${stage} failed${r.errorCode ? ` with ${r.errorCode}` : ''}: ${tailOf(r)}`)
  }

  // ── import ──
  const imp = await C(['import', entry.file, '--lang', entry.lang, '--new'])
  if (!imp.ok) {
    stageFailed('import', imp)
    if (imp.errorCode === 'generic') fail('import gave the generic error instead of a specific one')
    return finish()
  }
  if (!allowed.includes('ok')) {
    // Expected a rejection, but import accepted the file: later stages may still reject it.
    R.info.push('import accepted it')
  }
  const { id, folder } = imp.json
  const manifestJson = readJson(path.join(folder, 'project.json'))
  const media = manifestJson.media
  if (entry.size && (media.width !== entry.size[0] || media.height !== entry.size[1]))
    fail(`probe says ${media.width}x${media.height}, expected ${entry.size.join('x')}`)
  const duration = media.durationSec
  R.info.push(
    `${media.width}x${media.height}${media.rotation ? ` rot${media.rotation}` : ''} ${media.videoCodec}/${media.audioCodec} ${media.audioChannels}ch ${media.fps}fps${media.variableFrameRate ? ' VFR' : ''} ${duration.toFixed(0)}s`,
  )
  const src = probeJson(entry.file)
  const srcAudioMap = `0:a:${entry.audioIndex ?? 0}`

  // ── ingest ──
  const ing = await C(['ingest', id])
  if (!ing.ok) {
    stageFailed('ingest', ing)
    return finish()
  }
  const aStream = src?.streams.filter((x) => x.codec_type === 'audio')[entry.audioIndex ?? 0]
  const audioEnd = aStream?.duration
    ? Number(aStream.start_time ?? 0) -
      Number(src.format.start_time ?? 0) +
      Number(aStream.duration)
    : duration
  // The container can run longer than the sound when the picture starts late.
  const videoLead = Math.max(
    0,
    Number(src?.streams.find((x) => x.codec_type === 'video')?.start_time ?? 0) -
      Number(src?.format.start_time ?? 0),
  )
  const wavFile = path.join(folder, 'media', 'audio.wav')
  const previewFile = path.join(folder, 'media', 'preview.mp4')
  const wav = probeJson(wavFile)
  if (wav) {
    const wd = Number(wav.format.duration)
    if (Math.abs(wd - audioEnd) > 0.25 + videoLead)
      fail(`audio.wav is ${wd.toFixed(2)} s, the source audio ends at ${audioEnd.toFixed(2)} s`)
    const a = wav.streams[0]
    if (a.sample_rate !== '16000' || a.channels !== 1)
      fail(`audio.wav is ${a.sample_rate} Hz ${a.channels}ch`)
  } else fail('no audio.wav')
  const prev = probeJson(previewFile)
  if (prev) {
    const v = prev.streams.find((s) => s.codec_type === 'video')
    const shortSide = Math.min(v.width, v.height)
    if (v.codec_name !== 'h264') fail(`preview codec ${v.codec_name}`)
    if (shortSide !== 360) fail(`preview is ${v.width}x${v.height}`)
    if (
      Math.sign(v.width - v.height) !== Math.sign(media.width - media.height) &&
      media.width !== media.height
    )
      fail(
        `preview orientation ${v.width}x${v.height} differs from the source ${media.width}x${media.height}`,
      )
    if (Math.abs(Number(prev.format.duration) - duration) > 0.6)
      fail(
        `preview is ${Number(prev.format.duration).toFixed(1)} s, source ${duration.toFixed(1)} s`,
      )
    if (!prev.streams.some((s) => s.codec_type === 'audio')) fail('preview has no audio')
    const fps = frac(v.avg_frame_rate)
    if (fps > 30.5) fail(`preview fps ${fps}`)
  } else fail('no preview.mp4')
  const srcPcm = pcm8k(entry.file, srcAudioMap)
  if (entry.speech || !entry.marker) {
    const wavPcm = pcm8k(wavFile, '0:a:0')
    const { lagMs, r } = bestLagMs(srcPcm, wavPcm)
    R.info.push(`wav lag ${lagMs} ms`)
    if (Math.abs(lagMs) > 30)
      fail(`audio.wav is ${lagMs} ms off the source audio (r=${r.toFixed(2)})`)
  }

  // ── transcribe ──
  let words = []
  if (stages.includes('transcribe')) {
    const tr = await C(['transcribe', id, '--lang', entry.lang])
    if (!tr.ok) {
      stageFailed('transcribe', tr)
      return finish()
    }
    const transcript = readJson(path.join(folder, 'transcript.json'))
    words = transcript.words
    if (entry.speech && words.length < 5) fail(`transcript has only ${words.length} words`)
    if (words.some((w) => w.start < 0 || w.end > duration + 0.6))
      fail('word times outside the video')
    if (entry.silenceMiddle) {
      if (!words.some((w) => w.start < 12) || !words.some((w) => w.start > 45))
        fail('silence-middle: speech missing before or after the silence')
      const inside = words.filter((w) => w.start > 15 && w.end < 45)
      if (inside.length > 2) fail(`${inside.length} words inside the silence (hallucination)`)
    }
    if (entry.name.startsWith('audio-late') && words[0] && words[0].start < 2.8)
      fail(`first word at ${words[0].start.toFixed(2)} s but audio starts at 3 s`)
    R.info.push(`${words.length} words`)
  }

  // ── find-clips ──
  let clip = null
  if (stages.includes('find-clips')) {
    const fc = await C(['find-clips', id, '--sample'])
    if (!fc.ok) {
      stageFailed('find-clips', fc)
      return finish()
    }
    const clips = readJson(path.join(folder, 'clips.json')).clips
    R.info.push(`${clips.length} clips`)
    clip = clips[0] ?? null
  }

  // ── choose what to render ──
  let ranges
  if (entry.marker) ranges = [entry.marker.range]
  else if (clip) ranges = mergeRanges(clip.ranges)
  else {
    const s = duration > 10 ? 2 : 0.2
    ranges = [[s, Math.max(s + 0.5, Math.min(duration - 0.2, s + 25))]]
  }
  let srcMarkers = null
  const useClip = clip && !entry.marker
  const key = useClip
    ? clip.id
    : `adhoc-${ranges[0][0].toFixed(1)}-${ranges[ranges.length - 1][1].toFixed(1)}`
  const rangesArg = ranges.map(([s, e]) => `${s}-${e}`).join(',')
  R.info.push(useClip ? `clip ${clip.id} ${rangesArg}` : `adhoc ${rangesArg}`)

  for (const aspect of entry.aspects) {
    const tag = aspect.replace(':', 'x')
    const quality = aspect === '9:16' ? 'high' : 'standard'
    const target = useClip ? ['--clip', clip.id] : ['--ranges', rangesArg]

    // ── layout ──
    let layoutSummary = 'n/a'
    if (stages.includes('layout')) {
      const lay = await C(['layout', id, ...target, '--aspect', aspect])
      if (!lay.ok) {
        stageFailed(`layout ${aspect}`, lay)
        return finish()
      }
      layoutSummary = `${lay.json.speech} ${[...new Set((lay.json.layout ?? []).map((l) => l.split(' ')[1]))].join('+')}`
    }

    // ── render ──
    const outFile = path.join(
      outRoot,
      'renders',
      `${String(index).padStart(2, '0')}-${safe(entry.name)}-${tag}.mp4`,
    )
    const rArgs = [
      'render',
      id,
      ...target,
      '--aspect',
      aspect,
      '--quality',
      quality,
      '--out',
      outFile,
    ]
    if (!useClip) {
      const lf = path.join(folder, 'layout.json')
      const saved = fs.existsSync(lf) ? readJson(lf).clips?.[key] : null
      if (saved) {
        const lfile = path.join(outRoot, 'renders', `${safe(entry.name)}-${tag}.layout.json`)
        fs.writeFileSync(lfile, JSON.stringify(saved))
        rArgs.push('--layout-file', lfile)
      }
    }
    if (entry.marker) rArgs.push('--no-captions')
    const rr = await C(rArgs)
    const rec = { aspect, layout: layoutSummary, checks: [] }
    R.renders.push(rec)
    if (!rr.ok) {
      stageFailed(`render ${aspect}`, rr)
      return finish()
    }
    rec.sec = rr.json.renderSec
    rec.speed = rr.json.speed
    srcMarkers ??= entry.marker
      ? { flashes: flashOnsets(entry.file), beeps: beepOnsets(srcPcm) }
      : null
    checkRender(outFile, aspect, quality, ranges, entry, srcPcm, srcMarkers, rec)
    if (fs.readdirSync(path.dirname(outFile)).some((f) => f.includes('.partial')))
      fail('a .partial file was left in the renders folder')
    rec.sheet = makeSheet(outFile)
    for (const m of rec.checks) fail(`${aspect}: ${m}`)
  }
  return finish()

  function finish() {
    R.sec = Math.round((Date.now() - t0) / 1000)
    if (!R.outcome) R.outcome = 'completed'
    // An expected rejection that never happened.
    if (!allowed.includes('ok') && !R.outcome.startsWith('rejected'))
      fail(`expected ${entry.expect} but the pipeline completed`)
    if (
      R.outcome.startsWith('rejected') &&
      R.renders.length === 0 &&
      !allowed.includes(R.outcome.match(/\((\w+)\)/)[1])
    )
      fail('rejected with an unexpected code')
    R.pass = R.failures.length === 0
    return R
  }
}

function safe(name) {
  return name.replace(/[^A-Za-z0-9._-]+/g, '_')
}

function checkRender(file, aspect, quality, ranges, entry, srcPcm, srcMarkers, rec) {
  const bad = (m) => rec.checks.push(m)
  const p = probeJson(file)
  if (!p) return bad('ffprobe cannot read the render')
  const v = p.streams.find((s) => s.codec_type === 'video')
  const a = p.streams.find((s) => s.codec_type === 'audio')
  const scale = quality === 'high' ? 1 : 2 / 3
  const want = SIZES[aspect].map((n) => even(n * scale))
  rec.size = `${v.width}x${v.height}`
  if (v.codec_name !== 'h264') bad(`video codec ${v.codec_name}`)
  if (v.pix_fmt !== 'yuv420p') bad(`pix_fmt ${v.pix_fmt}`)
  if (v.width % 2 || v.height % 2) bad(`odd size ${v.width}x${v.height}`)
  if (v.width !== want[0] || v.height !== want[1])
    bad(`size ${v.width}x${v.height}, expected ${want.join('x')}`)
  if (rotationOf(v) !== 0) bad(`output has a rotation flag (${rotationOf(v)})`)
  if (!a) bad('no audio stream')
  else {
    if (a.codec_name !== 'aac') bad(`audio codec ${a.codec_name}`)
    if (a.channels !== 2) bad(`audio channels ${a.channels}`)
    if (a.sample_rate !== '48000') bad(`audio rate ${a.sample_rate}`)
  }
  const fps = frac(v.avg_frame_rate)
  const expected = sumRanges(ranges)
  const dur = Number(p.format.duration)
  const tol = 1 / fps + 0.03
  rec.dur = `${dur.toFixed(2)} (want ${expected.toFixed(2)})`
  if (Math.abs(dur - expected) > tol)
    bad(`duration ${dur.toFixed(3)} s, expected ${expected.toFixed(3)} ±${tol.toFixed(3)}`)
  if (a) {
    const vs = Number(v.start_time)
    const as = Number(a.start_time)
    rec.avStart = `${vs.toFixed(3)}/${as.toFixed(3)}`
    if (Math.abs(vs - as) > 0.06) bad(`A/V start differs: video ${vs}, audio ${as}`)
    const vd = Number(v.duration)
    const ad = Number(a.duration)
    if (Math.abs(vd - ad) > 0.06) bad(`A/V durations differ: video ${vd}, audio ${ad}`)
  }
  const errs = decodeErrors(file)
  if (errs) bad(`decode errors: ${errs.split('\n')[0].slice(0, 120)}`)

  // Where sound lands against the source's own audio (speech sources).
  if (a && !entry.marker) {
    const ref = sliceRanges(srcPcm, ranges)
    const test = pcm8k(file, '0:a:0', { padStart: false })
    const { lagMs, r } = bestLagMs(ref, test)
    rec.syncMs = lagMs
    rec.corr = Number(r.toFixed(2))
    if (Math.abs(lagMs) > 40) bad(`audio is ${lagMs} ms off the source audio (r=${r.toFixed(2)})`)
    else if (r < 0.5 && entry.speech) bad(`audio hardly matches the source (r=${r.toFixed(2)})`)
  }
  // Picture against sound, with the flash/beep markers.
  if (a && entry.marker) {
    const cs = ranges[0][0]
    // The held first frame (picture starting after the range) is itself a flash here: skip it.
    const flashes = flashOnsets(file).filter((t) => !(t === 0 && entry.marker.offV > 0))
    const beeps = beepOnsets(pcm8k(file, '0:a:0', { padStart: false }))
    // Against where the source itself shows its flashes and beeps (a VFR source drops
    // frames, so a flash can start a few frames late in the source already).
    const nearest = (xs, t) =>
      xs.reduce((m, x) => Math.min(m, Math.abs(x - t)), Number.POSITIVE_INFINITY)
    const fe = flashes.map((t) => nearest(srcMarkers.flashes, t + cs))
    const be = beeps.map((t) => nearest(srcMarkers.beeps, t + cs))
    const worst = (xs) => xs.reduce((m, x) => Math.max(m, Math.abs(x)), 0)
    rec.markers = `flash ${flashes.length} (±${(worst(fe) * 1000).toFixed(0)} ms), beep ${beeps.length} (±${(worst(be) * 1000).toFixed(0)} ms)`
    if (flashes.length < 3 || beeps.length < 3) bad(`markers missing: ${rec.markers}`)
    if (worst(fe) > 0.07)
      bad(`flashes off their source times by ${(worst(fe) * 1000).toFixed(0)} ms`)
    if (worst(be) > 0.07) bad(`beeps off their source times by ${(worst(be) * 1000).toFixed(0)} ms`)
  }
}

function makeSheet(file) {
  const p = probeJson(file)
  const dur = Number(p?.format.duration ?? 0)
  const sheet = file.replace(/\.mp4$/, '.sheet.png')
  try {
    execFileSync(
      ffmpeg,
      [
        '-v',
        'error',
        '-y',
        '-i',
        file,
        '-vf',
        `fps=8/${Math.max(1, dur).toFixed(2)},scale=-2:300,tile=8x1`,
        '-frames:v',
        '1',
        sheet,
      ],
      { stdio: 'ignore' },
    )
    return sheet
  } catch {
    return null
  }
}

const results = []
for (const [i, entry] of manifest.entries()) {
  process.stdout.write(`[${i + 1}/${manifest.length}] ${entry.name} … `)
  const r = await runSource(entry, i + 1)
  results.push(r)
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.outcome}  (${r.sec}s)`)
  for (const f of r.failures) console.log(`      - ${f}`)
}

// ── report ──
const rows = results.map((r) => {
  const rs = r.renders.map((x) => `${x.aspect}: ${x.size ?? '-'}`).join('; ')
  const sync = r.renders
    .map((x) => x.markers ?? (x.syncMs !== undefined ? `${x.syncMs} ms` : ''))
    .filter(Boolean)
    .join('; ')
  return `| ${r.name} | ${r.note} | ${r.expect} | ${r.pass ? 'PASS' : 'FAIL'} | ${r.outcome} | ${rs || '-'} | ${sync || '-'} | ${r.failures.join('; ') || '-'} |`
})
const md = [
  '| Source | What | Expected | Result | Outcome | Renders | Sync | Problems |',
  '|---|---|---|---|---|---|---|---|',
  ...rows,
  '',
  `${results.filter((r) => r.pass).length}/${results.length} passed.`,
].join('\n')
fs.writeFileSync(path.join(outRoot, 'results.md'), `${md}\n`)
fs.writeFileSync(path.join(outRoot, 'results.json'), JSON.stringify(results, null, 2))
console.log(`\n${md}\n\nresults in ${outRoot}`)
process.exit(results.every((r) => r.pass) ? 0 : 1)
