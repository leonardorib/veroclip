#!/usr/bin/env node
// Downloads the exact third-party sources a release attaches, each checked against its
// pinned SHA-256: what scripts/ffmpeg/build-macos.sh and build-windows.sh build FFmpeg from,
// and JASSUB's source with the FriBidi it compiles into the caption preview's WebAssembly
// (apps/desktop/notices/sources.json, `archives`).
//
//   node scripts/release/sources.mjs <out dir>
//
// Plain Node >= 24 ESM, no dependencies.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pinnedSources, releaseArchives } from './pins.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** The archives for this checkout: both build scripts and the notices' `archives`. */
export function currentArchives() {
  const read = (file) =>
    pinnedSources(fs.readFileSync(path.join(repoRoot, 'scripts', 'ffmpeg', file), 'utf8'))
  const notices = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'apps', 'desktop', 'notices', 'sources.json'), 'utf8'),
  )
  return releaseArchives({
    mac: read('build-macos.sh'),
    win: read('build-windows.sh'),
    extra: notices.groups.flatMap((g) => g.archives ?? []),
  })
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const [outDir] = process.argv.slice(2)
  if (!outDir) {
    console.error('usage: node scripts/release/sources.mjs <out dir>')
    process.exit(2)
  }
  fs.mkdirSync(outDir, { recursive: true })
  for (const a of currentArchives()) {
    const res = await fetch(a.url, { redirect: 'follow' })
    if (!res.ok) throw new Error(`${a.url}: HTTP ${res.status}`)
    const bytes = Buffer.from(await res.arrayBuffer())
    const sha = createHash('sha256').update(bytes).digest('hex')
    if (sha !== a.sha256) throw new Error(`${a.url}: SHA-256 ${sha}, expected ${a.sha256}`)
    fs.writeFileSync(path.join(outDir, a.file), bytes)
    console.log(`${a.file} (${(bytes.length / 1e6).toFixed(1)} MB)`)
  }
}
