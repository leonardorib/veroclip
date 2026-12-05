#!/usr/bin/env node
// Checks a Windows ffmpeg.exe / ffprobe.exe pair before VeroClip bundles it (D-012, D-030).
//
//   node scripts/ffmpeg/verify-windows.mjs [dir]   (default: apps/desktop/resources/bin/win32-x64)
//
// Static checks, by reading the binaries (so they also run on macOS and Linux, where
// build-windows.sh cross-compiles):
// - the executables import only Windows system DLLs: no MinGW runtime DLL, no DLL next to
//   them, and not mfplat.dll (ffmpeg loads Media Foundation itself, so it still starts on
//   Windows "N" editions without the Media Feature Pack);
// - the configuration line has no --enable-gpl / --enable-nonfree / --enable-version3, and no
//   external library beyond the allowlist below. So no software H.264, HEVC or VVC encoder
//   (x264, OpenH264, Kvazaar, VVenC...) can be in the build: encoding stays with Windows
//   and the graphics card (D-012);
// - the LGPL v2.1+ license string, the OS and hardware encoders, and every filter we use.
// On Windows it also runs them: the same lists as scripts/ffmpeg/verify.sh (macOS).
//
// Plain Node >= 24 ESM, no dependencies. Exits 1 on any problem.

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dir = resolve(
  process.argv[2] ?? join(repoRoot, 'apps', 'desktop', 'resources', 'bin', 'win32-x64'),
)

// ---------------------------------------------------------------------------------------
// What the build must (and must not) contain
// ---------------------------------------------------------------------------------------
/** Windows' own DLLs (and the Universal CRT's API sets), present on every Windows 10 and 11. */
const SYSTEM_DLL =
  /^(kernel32|user32|gdi32|advapi32|ole32|oleaut32|shell32|shlwapi|bcrypt|crypt32|secur32|ws2_32|psapi|version|winmm|msvcrt|ucrtbase|ntdll|dwrite|usp10|setupapi|cfgmgr32)\.dll$|^api-ms-win-[a-z0-9-]+\.dll$/i
/** System DLLs that are missing on some Windows editions: ffmpeg must load them itself. */
const OPTIONAL_DLL =
  /^(mfplat|mf|mfreadwrite|evr|d3d11|d3d12|dxgi|dxva2|d3d9|nvcuda|nvencodeapi64)\.dll$/i

const FORBIDDEN_FLAG = /^--enable-(gpl|nonfree|version3)$/
/** The only external libraries allowed (the configure line's --enable-lib* flags). */
const ALLOWED_LIBRARIES = new Set([
  'libass',
  'libfreetype',
  'libharfbuzz',
  'libfribidi',
  'libdav1d',
  'libvpl',
])
const REQUIRED_FLAGS = [
  ['--enable-libass', 'libass (burned-in captions)'],
  ['--enable-libdav1d', 'AV1 decoding (libdav1d)'],
  ['--enable-mediafoundation', 'Media Foundation (the fallback encoder)'],
  ['--enable-nvenc', 'NVENC (NVIDIA)'],
  ['--enable-libvpl', 'Intel QSV (oneVPL)'],
  ['--enable-amf', 'AMF (AMD)'],
  ['--disable-network', 'no network protocols'],
]
// Codec names that exist in the binary only when the component is built in.
const REQUIRED_NAMES = [
  ['h264_mf', 'Media Foundation H.264 encoder (the fallback)'],
  ['hevc_mf', 'Media Foundation HEVC encoder'],
  ['h264_nvenc', 'NVENC H.264'],
  ['hevc_nvenc', 'NVENC HEVC'],
  ['h264_qsv', 'QSV H.264'],
  ['hevc_qsv', 'QSV HEVC'],
  ['h264_amf', 'AMF H.264'],
  ['hevc_amf', 'AMF HEVC'],
  ['dav1d AV1 decoder by VideoLAN', 'libdav1d decoder'],
  ['h264_metadata', 'bitstream filter every export uses to tag BT.709 (render/plan.ts)'],
]
// Long names of software encoders, which exist only in their own wrapper's code. Belt and
// braces: the library allowlist above already keeps them out.
const FORBIDDEN_NAMES = [
  'libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10',
  'OpenH264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10',
  'libx265 H.265 / HEVC',
  'libkvazaar H.265 / HEVC',
  'libvvenc H.266 / VVC',
]
// Filter descriptions (as printed by `ffmpeg -filters`): string constants in the binary.
const REQUIRED_FILTERS = [
  ['subtitles', 'Render text subtitles onto input video using the libass library.'],
  ['ass', 'Render ASS subtitles onto input video using the libass library.'],
  ['gblur', 'Apply Gaussian Blur filter.'],
  ['vstack', 'Stack video inputs vertically.'],
  ['hstack', 'Stack video inputs horizontally.'],
  ['concat', 'Concatenate audio and video streams.'],
  ['scdet', 'Detect video scene change'],
  ['showwavespic', 'Convert input audio to a video output single picture.'],
  ['loudnorm', 'EBU R128 loudness normalization'],
  ['drawbox', 'Draw a colored box on the input video.'],
  ['afade', 'Fade in/out input audio.'],
  ['amix', 'Audio mixing.'],
  ['pad', 'Pad the input video.'],
  ['fps', 'Force constant framerate.'],
  ['select', 'Select video frames to pass in output.'],
  ['color (lavfi source)', 'Provide an uniformly colored input.'],
]
const LICENSE_STRING = 'LGPL version 2.1 or later'

// ---------------------------------------------------------------------------------------
// Reading PE files
// ---------------------------------------------------------------------------------------
/** The DLL names in a PE executable's import table. */
export function peImports(buf) {
  if (buf.length < 0x40 || buf.readUInt16LE(0) !== 0x5a4d)
    throw new Error('not a PE file (no MZ header)')
  const pe = buf.readUInt32LE(0x3c)
  if (buf.readUInt32LE(pe) !== 0x00004550) throw new Error('not a PE file (no PE signature)')
  const coff = pe + 4
  const sectionCount = buf.readUInt16LE(coff + 2)
  const optionalSize = buf.readUInt16LE(coff + 16)
  const optional = coff + 20
  const pe32plus = buf.readUInt16LE(optional) === 0x20b
  const dataDirectories = optional + (pe32plus ? 112 : 96)
  const importRva = buf.readUInt32LE(dataDirectories + 8)
  if (!importRva) return []
  const sections = optional + optionalSize
  const offsetOf = (rva) => {
    for (let i = 0; i < sectionCount; i++) {
      const s = sections + i * 40
      const virtualSize = buf.readUInt32LE(s + 8)
      const virtualAddress = buf.readUInt32LE(s + 12)
      const rawSize = buf.readUInt32LE(s + 16)
      const rawPointer = buf.readUInt32LE(s + 20)
      if (rva >= virtualAddress && rva < virtualAddress + Math.max(virtualSize, rawSize))
        return rva - virtualAddress + rawPointer
    }
    throw new Error(`address 0x${rva.toString(16)} is in no section`)
  }
  const names = []
  for (let d = offsetOf(importRva); ; d += 20) {
    const nameRva = buf.readUInt32LE(d + 12)
    if (!nameRva) break
    const at = offsetOf(nameRva)
    names.push(buf.toString('latin1', at, buf.indexOf(0, at)))
  }
  return names
}

function findConfiguration(buf) {
  let i = buf.indexOf('--prefix=')
  while (i !== -1) {
    const end = buf.indexOf(0, i)
    const line = buf.toString('latin1', i, end === -1 ? undefined : end)
    if (line.includes('--arch=') && line.includes('--target-os=')) return line
    i = buf.indexOf('--prefix=', i + 1)
  }
  return null
}

// ---------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------
function verifyStatic() {
  const problems = []
  const report = []
  const exes = ['ffmpeg.exe', 'ffprobe.exe']
  for (const exe of exes) if (!existsSync(join(dir, exe))) problems.push(`${exe} is missing`)
  if (problems.length) return { problems, report, configuration: null }

  const dlls = readdirSync(dir).filter((n) => /\.dll$/i.test(n))
  if (dlls.length)
    problems.push(`DLLs next to the executables (expected a static build): ${dlls.join(', ')}`)

  const buffers = exes.map((name) => ({ name, buf: readFileSync(join(dir, name)) }))
  for (const { name, buf } of buffers) {
    let imports
    try {
      imports = peImports(buf)
    } catch (err) {
      problems.push(`${name}: ${err.message}`)
      continue
    }
    const optional = imports.filter((d) => OPTIONAL_DLL.test(d))
    const foreign = imports.filter((d) => !SYSTEM_DLL.test(d) && !OPTIONAL_DLL.test(d))
    if (optional.length)
      problems.push(
        `${name} links ${optional.join(', ')}, which some Windows editions lack (it must load them itself)`,
      )
    if (foreign.length) problems.push(`${name} imports non-system DLLs: ${foreign.join(', ')}`)
    if (!optional.length && !foreign.length)
      report.push(
        `${name} imports only Windows system DLLs: ${imports.map((d) => d.toLowerCase()).join(' ')}`,
      )
  }

  const ffmpeg = buffers[0].buf
  const has = (needle) => ffmpeg.includes(needle)
  const configuration = findConfiguration(ffmpeg)
  if (!configuration) {
    problems.push('could not find the configuration line in ffmpeg.exe')
    return { problems, report, configuration }
  }
  const flags = configuration.split(/\s+/).filter(Boolean)
  const forbidden = flags.filter((f) => FORBIDDEN_FLAG.test(f))
  if (forbidden.length) problems.push(`forbidden flags: ${forbidden.join(' ')}`)
  else report.push('no --enable-gpl, --enable-nonfree or --enable-version3')
  const libraries = flags
    .map((f) => /^--enable-(lib[a-z0-9_-]+)$/.exec(f)?.[1])
    .filter((l) => l !== undefined)
  const unexpected = libraries.filter((l) => !ALLOWED_LIBRARIES.has(l))
  if (unexpected.length)
    problems.push(`external libraries outside the allowlist: ${unexpected.join(' ')}`)
  else report.push(`external libraries: ${libraries.join(' ')}`)
  for (const [flag, what] of REQUIRED_FLAGS) {
    if (flags.includes(flag)) report.push(`${flag}: ${what}`)
    else problems.push(`missing ${flag}: ${what}`)
  }

  if (has(LICENSE_STRING)) report.push(`license string: "${LICENSE_STRING}"`)
  else problems.push(`ffmpeg.exe does not report "${LICENSE_STRING}"`)
  for (const [name, what] of REQUIRED_NAMES) {
    if (has(name)) report.push(`${name}: ${what}`)
    else problems.push(`missing ${name}: ${what}`)
  }
  for (const name of FORBIDDEN_NAMES)
    if (has(name)) problems.push(`a software encoder is built in: ${name}`)
  for (const [name, description] of REQUIRED_FILTERS) {
    if (has(description)) report.push(`filter ${name}`)
    else problems.push(`missing filter ${name}`)
  }
  return { problems, report, configuration }
}

/** On Windows: run them, with the lists scripts/ffmpeg/verify.sh uses on macOS. */
function verifyRuntime() {
  const problems = []
  const report = []
  const run = (exe, ...args) => {
    const r = spawnSync(join(dir, exe), ['-hide_banner', ...args], { encoding: 'utf8' })
    if (r.error || r.status !== 0) {
      problems.push(
        `${exe} ${args.join(' ')} failed: ${r.error?.message ?? r.stderr.trim().split('\n').pop()}`,
      )
      return ''
    }
    return r.stdout + r.stderr
  }
  const listed = (listing, want) =>
    listing.split('\n').some((line) => {
      const m = /^ +[A-Za-z.|]+ +(d +)?(\S+)/.exec(line)
      return m?.[2].split(',').includes(want)
    })
  const require = (label, listing, names) => {
    if (!listing) return
    const missing = names.filter((n) => !listed(listing, n))
    if (missing.length) problems.push(`missing ${label}: ${missing.join(' ')}`)
    else report.push(`${names.length} ${label} present`)
  }
  const bsfs = run('ffmpeg.exe', '-bsfs')
  if (bsfs && !bsfs.split(/\r?\n/).some((line) => line.trim() === 'h264_metadata'))
    problems.push('missing bitstream filter: h264_metadata')
  const license = run('ffmpeg.exe', '-L')
  // ffmpeg wraps the text: "GNU Lesser General Public\nLicense".
  if (license && !license.replace(/\s+/g, ' ').includes('GNU Lesser General Public License'))
    problems.push('ffmpeg -L does not report the LGPL')
  require('filters', run('ffmpeg.exe', '-filters'), [
    'subtitles',
    'ass',
    'scale',
    'crop',
    'gblur',
    'avgblur',
    'overlay',
    'vstack',
    'hstack',
    'split',
    'concat',
    'trim',
    'atrim',
    'setpts',
    'asetpts',
    'afade',
    'aresample',
    'select',
    'scdet',
    'fps',
    'format',
    'pad',
    'drawbox',
    'showwavespic',
    'loudnorm',
    'volume',
    'amix',
    'drawtext',
  ])
  require('encoders', run('ffmpeg.exe', '-encoders'), [
    'h264_mf',
    'hevc_mf',
    'h264_nvenc',
    'hevc_nvenc',
    'h264_qsv',
    'hevc_qsv',
    'h264_amf',
    'hevc_amf',
    'aac',
    'png',
    'mjpeg',
    'pcm_s16le',
  ])
  require('decoders', run('ffmpeg.exe', '-decoders'), [
    'h264',
    'hevc',
    'vp8',
    'vp9',
    'av1',
    'libdav1d',
    'prores',
    'mpeg4',
    'mjpeg',
    'aac',
    'mp3',
    'opus',
    'vorbis',
    'flac',
    'pcm_s16le',
    'pcm_s24le',
    'ac3',
    'eac3',
    'png',
  ])
  require('demuxers', run('ffmpeg.exe', '-demuxers'), [
    'mov',
    'matroska',
    'webm',
    'mpegts',
    'avi',
    'flv',
    'mp3',
    'ogg',
    'wav',
    'flac',
    'aac',
    'ac3',
    'eac3',
    'image2',
    'concat',
    'lavfi',
  ])
  require('muxers', run('ffmpeg.exe', '-muxers'), ['mp4', 'mov', 'image2', 'wav', 'null'])
  run('ffprobe.exe', '-version')
  return { problems, report }
}

// ---------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------
if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  if (!existsSync(dir)) {
    console.error(`error: ${dir} does not exist (build it with scripts/ffmpeg/build-windows.sh)`)
    process.exit(1)
  }
  const checks = [verifyStatic()]
  if (process.platform === 'win32' && !checks[0].problems.length) checks.push(verifyRuntime())
  if (checks[0].configuration) console.log(`Configuration line:\n  ${checks[0].configuration}\n`)
  for (const { report } of checks) for (const line of report) console.log(`  ok: ${line}`)
  const problems = checks.flatMap((c) => c.problems)
  for (const line of problems) console.error(`  FAIL: ${line}`)
  if (process.platform !== 'win32')
    console.log('  (not on Windows: the binaries were read, not run)')
  if (problems.length) process.exit(1)
  console.log('verify-windows: all checks passed')
}
