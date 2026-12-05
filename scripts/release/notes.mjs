#!/usr/bin/env node
// The notes of a GitHub Release (PLAN.md §6), in English and Portuguese: what to download, how
// to get past the warnings that unsigned builds raise (Q-022), and the exact sources of the
// bundled FFmpeg and the libraries built into it (D-012), read from the URLs that
// scripts/ffmpeg/build-macos.sh and build-windows.sh pin.
//
//   node scripts/release/notes.mjs <tag> <repository URL>   (prints Markdown)
//
// The tag must be `v` followed by apps/desktop/package.json's version.
// Plain Node >= 24 ESM, no dependencies.

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** How each pinned source's variable prefix is shown. Unknown prefixes show in lower case. */
const NAMES = {
  FFMPEG: 'FFmpeg',
  FREETYPE: 'FreeType',
  FRIBIDI: 'GNU FriBidi',
  HARFBUZZ: 'HarfBuzz',
  LIBASS: 'libass',
  DAV1D: 'dav1d',
  ZLIB: 'zlib',
  NVCODEC: 'NVIDIA codec headers',
  AMF: 'AMD AMF headers',
  LIBVPL: 'Intel oneVPL dispatcher (libvpl)',
}

/**
 * The source archives a build script pins: each `<NAME>_URL` that has a `<NAME>_SHA256`, with
 * `${VAR}` expanded from the script's own assignments. License texts (`*_LICENSE_URL`) aren't
 * sources, so they're left out.
 */
export function pinnedSources(script) {
  const vars = {}
  for (const m of script.matchAll(/^([A-Z][A-Z0-9_]*)=("?)([^"\n]*)\2[ \t]*$/gm)) {
    vars[m[1]] = m[3]
  }
  const expand = (s) => s.replace(/\$\{([A-Z][A-Z0-9_]*)\}/g, (_, name) => vars[name] ?? '')
  return Object.keys(vars)
    .filter((k) => k.endsWith('_URL') && !k.includes('LICENSE') && vars[`${k.slice(0, -4)}_SHA256`])
    .map((k) => {
      const key = k.slice(0, -4)
      return {
        key,
        name: NAMES[key] ?? key.toLowerCase(),
        version: expand(vars[`${key}_VERSION`] ?? ''),
        url: expand(vars[k]),
        sha256: vars[`${key}_SHA256`],
      }
    })
}

/** The installers a release ships, as electron-builder.yml's `artifactName`s produce them. */
export function installerNames(version) {
  return {
    mac: `VeroClip-${version}-mac-arm64.dmg`,
    win: `VeroClip-${version}-win-x64-setup.exe`,
  }
}

/** One line per source; a library both builds share at the same URL is listed once. */
function sourceLines(mac, win) {
  const line = (s, label) =>
    `- ${s.name}${s.version ? ` ${s.version}` : ''}${label ? ` (${label})` : ''}: ${s.url}`
  const lines = []
  const winByKey = new Map(win.map((s) => [s.key, s]))
  for (const m of mac) {
    const w = winByKey.get(m.key)
    winByKey.delete(m.key)
    if (w?.url === m.url) lines.push(line(m))
    else if (w) lines.push(line(m, 'macOS build'), line(w, 'Windows build'))
    else lines.push(line(m, 'macOS build only'))
  }
  for (const w of winByKey.values()) lines.push(line(w, 'Windows build only'))
  return lines
}

/** The release notes, in Markdown. */
export function releaseNotes({ version, tag, repoUrl, mac, win }) {
  const files = installerNames(version)
  const issues = `${repoUrl}/issues`
  return `**VeroClip ${version} is a preview.** It works from start to finish, but it's early, so expect rough edges. Please report problems in the [issues](${issues}).

### Download

| System | File |
|---|---|
| macOS on Apple Silicon (M1 or newer) | \`${files.mac}\` |
| Windows 10 or 11, 64-bit | \`${files.win}\` |

\`SHA256SUMS.txt\` lists the SHA-256 checksum of each file.

### Install

These builds aren't signed yet, so your system warns you the first time you open VeroClip.

- **macOS:** open the DMG, drag VeroClip into Applications and open it. When macOS says it can't verify the app, close the message. Then open **System Settings → Privacy & Security**, scroll down to the message about VeroClip, click **Open Anyway** and confirm.
- **Windows:** run the installer. If Windows says "Windows protected your PC", click **More info**, then **Run anyway**.

The first time it runs, VeroClip downloads its speech models (about 670 MB).

### Em português

**O VeroClip ${version} é uma prévia.** Ele funciona do início ao fim, mas ainda está no começo, então espere algumas arestas. Relate problemas nas [issues](${issues}).

| Sistema | Arquivo |
|---|---|
| macOS com Apple Silicon (M1 ou mais novo) | \`${files.mac}\` |
| Windows 10 ou 11, 64 bits | \`${files.win}\` |

Estas versões ainda não são assinadas, então o sistema avisa na primeira vez que você abre o VeroClip.

- **macOS:** abra o DMG, arraste o VeroClip para Aplicativos e abra o app. Quando o macOS disser que não conseguiu verificar o app, feche o aviso. Depois abra **Ajustes do Sistema → Privacidade e Segurança**, role até a mensagem sobre o VeroClip, clique em **Abrir Mesmo Assim** e confirme.
- **Windows:** rode o instalador. Se aparecer "O Windows protegeu o computador", clique em **Mais informações** e depois em **Executar assim mesmo**.

Na primeira vez, o VeroClip baixa os modelos de fala (cerca de 670 MB). O código-fonte está listado abaixo, em "Source code".

### Source code

VeroClip is free software under the AGPL-3.0: [the source of this version](${repoUrl}/tree/${tag}).

VeroClip runs FFmpeg as a separate program, built under the LGPL from these exact sources by [build-macos.sh](${repoUrl}/blob/${tag}/scripts/ffmpeg/build-macos.sh) and [build-windows.sh](${repoUrl}/blob/${tag}/scripts/ffmpeg/build-windows.sh):

${sourceLines(mac, win).join('\n')}

Every bundled component and its license is listed in the app under **Settings → About and licenses**.
`
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const [tag, repoUrl] = process.argv.slice(2)
  if (!tag || !repoUrl) {
    console.error('usage: node scripts/release/notes.mjs <tag> <repository URL>')
    process.exit(2)
  }
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'apps', 'desktop', 'package.json'), 'utf8'))
  if (tag !== `v${pkg.version}`) {
    console.error(`The tag ${tag} doesn't match apps/desktop/package.json's version (${pkg.version}).`)
    process.exit(1)
  }
  const read = (file) => pinnedSources(readFileSync(join(repoRoot, 'scripts', 'ffmpeg', file), 'utf8'))
  process.stdout.write(
    releaseNotes({
      version: pkg.version,
      tag,
      repoUrl: repoUrl.replace(/\/+$/, ''),
      mac: read('build-macos.sh'),
      win: read('build-windows.sh'),
    }),
  )
}
