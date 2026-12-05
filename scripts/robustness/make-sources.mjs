#!/usr/bin/env node
// Generates the robustness test sources (v0.md §6) into a scratch folder, never the repo.
//
//   node scripts/robustness/make-sources.mjs [--out <dir>] [--only name1,name2]
//
// macOS only: speech comes from `say`, picture from the real WebM files in local/ (a
// talking head, so face tracking and reframing have something to find), encodes use the
// LGPL ffmpeg's VideoToolbox encoders. Writes <out>/manifest.json, which run.mjs reads.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { REAL_AV1_NAME, REAL_VP9_NAME, SCRATCH } from './lib.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
// local/ (the owner's real videos) is git-ignored, so a git worktree looks for it in the
// main checkout that holds the worktree.
const mainCheckout =
  process.env.VEROCLIP_MAIN_CHECKOUT ??
  root.split(`${path.sep}.claude${path.sep}worktrees${path.sep}`)[0]
const binDir = path.join(root, 'apps/desktop/resources/bin', `${process.platform}-${process.arch}`)
const ffmpeg = path.join(binDir, 'ffmpeg')
const ffprobe = path.join(binDir, 'ffprobe')
// A 1080p60 AV1 and a 1080p30 VP9 podcast recording (talking heads), e.g. from link imports.
const REAL_AV1 = path.join(mainCheckout, REAL_AV1_NAME)
const REAL_VP9 = path.join(mainCheckout, REAL_VP9_NAME)

const { values } = parseArgs({
  options: { out: { type: 'string' }, only: { type: 'string' } },
})
if (process.platform !== 'darwin')
  throw new Error('make-sources runs on macOS only (it uses `say`)')
for (const f of [ffmpeg, ffprobe, REAL_AV1, REAL_VP9])
  if (!fs.existsSync(f)) throw new Error(`Missing ${f}`)
const out = path.resolve(values.out ?? path.join(SCRATCH, 'robustness/sources'))
if (out.startsWith(root + path.sep)) throw new Error('Generated media must not go into the repo')
const work = path.join(out, '_work')
fs.mkdirSync(work, { recursive: true })
const only = values.only ? new Set(values.only.split(',')) : null

function ff(args) {
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' })
}
function probeDuration(file) {
  return Number(
    execFileSync(
      ffprobe,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file],
      { encoding: 'utf8' },
    ),
  )
}
function say(text, file) {
  execFileSync('say', ['-v', 'Reed (English (US))', '-o', file, text])
}

// ── Speech ────────────────────────────────────────────────────────────────────
const LONG = [
  'Welcome to the show. Today we talk about how small habits change everything.',
  'Most people think success comes from one big decision. It does not.',
  'It comes from what you do every single morning, when nobody is watching.',
  'Here is the trick. Start so small that it feels almost silly.',
  'Two minutes of reading. One glass of water. Ten push ups.',
  'After a month, those tiny wins add up, and you become a different person.',
  'I learned this the hard way. Years ago I tried to change my whole life in a week.',
  'I woke up at five, ran ten kilometers, cooked every meal, and quit everything by Friday.',
  'The problem was never motivation. The problem was the size of the promise.',
  'When the promise is tiny, you keep it. When you keep it, you trust yourself.',
  'And trust is the real fuel. Not willpower, not discipline, not a perfect plan.',
  'So my advice is simple. Pick one habit tonight, and start tomorrow.',
  'Make it so easy that you cannot say no. Then do it again the day after.',
  'That is the whole secret. Thank you for listening, and see you next week.',
].join(' [[slnc 500]] ')
const PART_A =
  'This is the first part of the talk. We explain the main idea in a few clear sentences.'
const PART_B = 'And this is the second part, after a very long pause. The speaker is back, finally.'
const TINY = 'Hello there, this is a tiny test.'

const speech = path.join(work, 'speech.wav')
const speechA = path.join(work, 'speech-a.wav')
const speechB = path.join(work, 'speech-b.wav')
const speechTiny = path.join(work, 'speech-tiny.wav')
for (const [text, wav] of [
  [LONG, speech],
  [PART_A, speechA],
  [PART_B, speechB],
  [TINY, speechTiny],
]) {
  if (fs.existsSync(wav)) continue
  const aiff = wav.replace(/\.wav$/, '.aiff')
  say(text, aiff)
  ff(['-i', aiff, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', wav])
}
console.log(`speech: long ${probeDuration(speech).toFixed(1)} s`)

// ── Picture: a talking head from the real AV1 file (1080p), CFR 30, no audio ──
const BASE_SEC = 75
const base = path.join(work, 'base-1080p30.mp4')
if (!fs.existsSync(base)) {
  ff([
    '-ss',
    '1500',
    '-t',
    String(BASE_SEC),
    '-i',
    REAL_AV1,
    '-an',
    '-vf',
    'fps=30,format=yuv420p',
    '-c:v',
    'h264_videotoolbox',
    '-b:v',
    '10M',
    '-g',
    '60',
    base,
  ])
}

const VENC = ['-c:v', 'h264_videotoolbox', '-b:v', '6M', '-pix_fmt', 'yuv420p']
const AENC = ['-c:a', 'aac', '-b:a', '128k']
const manifest = []

/**
 * Registers a source. `expect` is 'ok' or the AppError code the import/ingest must
 * give. `size` is the displayed size (after rotation) a successful import must report.
 */
function source(name, meta, build) {
  const file = path.join(out, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const entry = { name, file, expect: 'ok', lang: 'en', speech: true, aspects: ['9:16'], ...meta }
  manifest.push(entry)
  if (only && !only.has(name)) return
  console.log(`make ${name}`)
  build(file)
  entry.sizeBytes = fs.statSync(file).size
}

// 1. Variable frame rate, phone style: irregular timestamps (random frames dropped).
source(
  'vfr-h264-phone.mp4',
  { size: [1920, 1080], note: 'VFR H.264', aspects: ['9:16', '1:1'] },
  (f) =>
    ff([
      '-i',
      base,
      '-i',
      speech,
      '-t',
      '60',
      '-vf',
      "select='gte(random(0)\\,0.35)'",
      '-fps_mode',
      'vfr',
      ...VENC,
      ...AENC,
      '-shortest',
      f,
    ]),
)

// 2. iPhone style: portrait recorded as rotated landscape HEVC in MOV (display matrix).
source(
  'iphone-hevc-rotated.mov',
  {
    size: [1080, 1920],
    note: 'HEVC MOV, display-matrix rotation',
    aspects: ['9:16', '1:1'],
    frames: 'upright',
  },
  (f) => {
    const stored = path.join(work, 'iphone-stored.mov')
    ff([
      '-i',
      base,
      '-i',
      speech,
      '-t',
      '60',
      '-vf',
      'crop=608:1080:656:0,scale=1080:1920,transpose=2',
      '-c:v',
      'hevc_videotoolbox',
      '-tag:v',
      'hvc1',
      '-b:v',
      '8M',
      ...AENC,
      '-shortest',
      stored,
    ])
    ff(['-display_rotation', '-90', '-i', stored, '-c', 'copy', f])
  },
)

// 3. ProRes MOV (422, 10-bit) with PCM audio.
source('prores-422.mov', { size: [1280, 720], note: 'ProRes 422 Proxy + PCM' }, (f) =>
  ff([
    '-i',
    base,
    '-i',
    speech,
    '-t',
    '30',
    '-vf',
    'scale=1280:720,format=yuv422p10le',
    '-c:v',
    'prores_ks',
    '-profile:v',
    '0',
    '-c:a',
    'pcm_s16le',
    '-shortest',
    f,
  ]),
)

// 4. Real VP9 and AV1 (Opus audio, Portuguese speech) in MKV/WebM, stream-copied slices.
source('vp9-opus.mkv', { size: [1920, 1080], lang: 'pt', note: 'real VP9 + Opus, 3 people' }, (f) =>
  ff(['-ss', '600', '-t', '60', '-i', REAL_VP9, '-c', 'copy', f]),
)
source('av1-opus.webm', { size: [1920, 1080], lang: 'pt', note: 'real AV1 60 fps + Opus' }, (f) =>
  ff(['-ss', '1500', '-t', '60', '-i', REAL_AV1, '-c', 'copy', f]),
)

// 5. 4K, 720p.
source('uhd-4k-h264.mp4', { size: [3840, 2160], note: '3840x2160 H.264' }, (f) =>
  ff([
    '-i',
    base,
    '-i',
    speech,
    '-t',
    '20',
    '-vf',
    'scale=3840:2160:flags=bicubic',
    '-c:v',
    'h264_videotoolbox',
    '-b:v',
    '30M',
    '-pix_fmt',
    'yuv420p',
    ...AENC,
    '-shortest',
    f,
  ]),
)
source('hd-720p.mp4', { size: [1280, 720], note: '1280x720' }, (f) =>
  ff([
    '-i',
    base,
    '-i',
    speech,
    '-t',
    '60',
    '-vf',
    'scale=1280:720',
    ...VENC,
    ...AENC,
    '-shortest',
    f,
  ]),
)

// 6. Already vertical and square.
source(
  'vertical-1080x1920.mp4',
  { size: [1080, 1920], note: 'already 9:16', aspects: ['9:16', '1:1'], frames: 'upright' },
  (f) =>
    ff([
      '-i',
      base,
      '-i',
      speech,
      '-t',
      '60',
      '-vf',
      'crop=608:1080:656:0,scale=1080:1920',
      ...VENC,
      ...AENC,
      '-shortest',
      f,
    ]),
)
source(
  'square-1080.mp4',
  { size: [1080, 1080], note: 'already 1:1', aspects: ['9:16', '1:1'] },
  (f) =>
    ff([
      '-i',
      base,
      '-i',
      speech,
      '-t',
      '60',
      '-vf',
      'crop=1080:1080:420:0',
      ...VENC,
      ...AENC,
      '-shortest',
      f,
    ]),
)

// 7. Audio layouts: 5.1 (speech on the center channel only), two tracks (the default
// one second), no audio, audio starting late, video starting late.
source(
  'surround-5.1.mp4',
  { size: [1920, 1080], note: '5.1 AAC, speech in the center channel' },
  (f) =>
    ff([
      '-i',
      base,
      '-i',
      speech,
      '-t',
      '60',
      '-filter_complex',
      '[1:a]pan=5.1|FC=c0[a]',
      '-map',
      '0:v',
      '-map',
      '[a]',
      ...VENC,
      '-c:a',
      'aac',
      '-b:a',
      '384k',
      '-shortest',
      f,
    ]),
)
source(
  'two-audio-default-second.mkv',
  { size: [1920, 1080], audioIndex: 1, note: 'tone first, speech second (default)' },
  (f) =>
    ff([
      '-i',
      base,
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000',
      '-i',
      speech,
      '-t',
      '60',
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-map',
      '2:a',
      ...VENC,
      ...AENC,
      '-disposition:a:0',
      '0',
      '-disposition:a:1',
      'default',
      f,
    ]),
)
source('no-audio.mp4', { expect: 'noAudio', speech: false, note: 'video only' }, (f) =>
  ff(['-i', base, '-t', '20', '-an', ...VENC, f]),
)
source('audio-late-3s.mp4', { size: [1920, 1080], note: 'audio starts 3 s after the video' }, (f) =>
  ff(['-i', base, '-itsoffset', '3', '-i', speech, '-t', '50', ...VENC, ...AENC, f]),
)
source('video-late-2s.mkv', { size: [1920, 1080], note: 'video starts 2 s after the audio' }, (f) =>
  ff(['-itsoffset', '2', '-i', base, '-i', speech, '-t', '50', ...VENC, ...AENC, f]),
)

// 7b. Sync markers: a white flash and a 1 kHz beep every 2 s, so run.mjs can measure
// exactly where picture and sound land after a cut. Flashes are at offV + 2k seconds,
// beeps at offA + 2k, on the container timeline.
const FLASH =
  "color=c=black:s=640x360:r=30:d=40,drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='lt(mod(t,2),0.2)'"
const BEEP = "aevalsrc='sin(2*PI*1000*t)*lt(mod(t,2),0.2)':s=48000:d=40"
function marker(name, { offV = 0, offA = 0, vfr = false, range }, note, ext = 'mp4') {
  source(
    `sync-${name}.${ext}`,
    {
      size: [640, 360],
      speech: false,
      stages: ['import', 'ingest', 'layout', 'render'],
      marker: { offV, offA, period: 2, range },
      note,
    },
    (f) =>
      ff([
        '-itsoffset',
        String(offV),
        '-f',
        'lavfi',
        '-i',
        FLASH,
        '-itsoffset',
        String(offA),
        '-f',
        'lavfi',
        '-i',
        BEEP,
        ...(vfr ? ['-vf', "select='gte(random(0)\\,0.3)'", '-fps_mode', 'vfr'] : []),
        ...VENC,
        ...AENC,
        f,
      ]),
  )
}
marker('aligned', { range: [3.3, 21.3] }, 'control: picture and sound aligned')
marker('vfr', { vfr: true, range: [3.3, 21.3] }, 'VFR (random frames dropped), aligned')
marker('audio-late', { offA: 1.3, range: [0.4, 18.4] }, 'sound starts 1.3 s after the picture')
marker(
  'video-late',
  { offV: 1.3, range: [0.4, 18.4] },
  'picture starts 1.3 s after the sound',
  'mkv',
)

// 8. Content: a long silence in the middle, a tiny file.
source(
  'silence-middle.mp4',
  { size: [1920, 1080], note: '10 s speech, 45 s silence, 10 s speech', silenceMiddle: true },
  (f) =>
    ff([
      '-i',
      base,
      '-i',
      speechA,
      '-f',
      'lavfi',
      '-t',
      '45',
      '-i',
      'anullsrc=r=48000:cl=stereo',
      '-i',
      speechB,
      '-filter_complex',
      '[1:a][2:a][3:a]concat=n=3:v=0:a=1[a]',
      '-map',
      '0:v',
      '-map',
      '[a]',
      ...VENC,
      ...AENC,
      '-shortest',
      f,
    ]),
)
source('tiny-3s.mp4', { size: [1920, 1080], note: 'under 5 seconds' }, (f) =>
  ff(['-i', base, '-i', speechTiny, '-t', '3', ...VENC, ...AENC, '-shortest', f]),
)

// 9. Files that must be rejected (or cleanly handled).
source('audio-only.m4a', { expect: 'unsupportedFile', note: 'audio-only AAC' }, (f) =>
  ff(['-i', speech, '-c:a', 'aac', '-b:a', '128k', f]),
)
source('audio-only.wav', { expect: 'unsupportedFile', note: 'audio-only WAV' }, (f) =>
  fs.copyFileSync(speech, f),
)
source(
  'truncated-nomoov.mp4',
  { expect: 'unsupportedFile', note: 'mp4 cut at 40%, moov atom missing' },
  (f) => {
    const full = path.join(work, 'whole.mp4')
    ff(['-i', base, '-i', speech, '-t', '40', ...VENC, ...AENC, '-shortest', full])
    const data = fs.readFileSync(full)
    fs.writeFileSync(f, data.subarray(0, Math.floor(data.length * 0.4)))
  },
)
source(
  'truncated-faststart.mp4',
  { expect: 'unsupportedFile|ok', note: 'faststart mp4 cut at 50% (header intact)' },
  (f) => {
    const full = path.join(work, 'whole-fs.mp4')
    ff([
      '-i',
      base,
      '-i',
      speech,
      '-t',
      '40',
      ...VENC,
      ...AENC,
      '-shortest',
      '-movflags',
      '+faststart',
      full,
    ])
    const data = fs.readFileSync(full)
    fs.writeFileSync(f, data.subarray(0, Math.floor(data.length * 0.5)))
  },
)
source('garbage.mp4', { expect: 'unsupportedFile', note: 'random bytes' }, (f) =>
  fs.writeFileSync(f, Buffer.from(Array.from({ length: 200000 }, (_, i) => (i * 7919 + 13) % 251))),
)
source('empty.mp4', { expect: 'unsupportedFile', note: 'zero bytes' }, (f) =>
  fs.writeFileSync(f, ''),
)

// 10. Accents and spaces, as on Windows: C:\Users\João\Área de Trabalho\vídeo – teste (1).mov
source(
  path.join('João', 'Área de Trabalho', 'vídeo – teste (1).mov'),
  { size: [1280, 720], note: 'accents, spaces, en dash, parentheses', aspects: ['9:16', '1:1'] },
  (f) =>
    ff([
      '-i',
      base,
      '-i',
      speech,
      '-t',
      '40',
      '-vf',
      'scale=1280:720',
      ...VENC,
      ...AENC,
      '-shortest',
      f,
    ]),
)

fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`\n${manifest.length} sources in ${out}`)
