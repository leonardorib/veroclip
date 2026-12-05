#!/usr/bin/env node
// The notes of a GitHub Release (PLAN.md §6), in English and Portuguese: what to download, how
// to get past the warnings that unsigned builds raise (Q-022), and the exact third-party
// sources attached to the release (sources.mjs downloads them): the bundled FFmpeg and the
// libraries built into it (D-012), as scripts/ffmpeg/build-macos.sh and build-windows.sh pin
// them, and JASSUB with the FriBidi in its WebAssembly (apps/desktop/notices/sources.json).
//
//   node scripts/release/notes.mjs <tag> <repository URL>   (prints Markdown)
//
// The tag must be `v` followed by apps/desktop/package.json's version.
// Plain Node >= 24 ESM, no dependencies.

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pinnedSources, releaseArchives } from './pins.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** The installers a release ships, as electron-builder.yml's `artifactName`s produce them. */
export function installerNames(version) {
  return {
    mac: `VeroClip-${version}-mac-arm64.dmg`,
    win: `VeroClip-${version}-win-x64-setup.exe`,
  }
}

/**
 * One line per FFmpeg-build source, with its attached file and where it came from; a library
 * both builds share at the same URL is listed once.
 */
function sourceLines(mac, win, archives) {
  const fileOf = new Map(archives.map((a) => [a.url, a.file]))
  const line = (s, label) =>
    `- ${s.name}${s.version ? ` ${s.version}` : ''}${label ? ` (${label})` : ''}: \`${fileOf.get(s.url)}\` (${s.url})`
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

/**
 * The release notes, in Markdown. `extra`: the other attached sources (notices/sources.json
 * `archives`), each `{ name, version, file, url, sha256 }`.
 */
export function releaseNotes({ version, tag, repoUrl, mac, win, extra }) {
  const files = installerNames(version)
  const archives = releaseArchives({ mac, win, extra })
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

The third-party sources below are attached to this release, exactly as VeroClip's builds use them.

VeroClip runs FFmpeg as a separate program, built under the LGPL by [build-macos.sh](${repoUrl}/blob/${tag}/scripts/ffmpeg/build-macos.sh) and [build-windows.sh](${repoUrl}/blob/${tag}/scripts/ffmpeg/build-windows.sh) from:

${sourceLines(mac, win, archives).join('\n')}

The caption preview runs JASSUB, a WebAssembly build of libass that includes GNU FriBidi (LGPL-2.1-or-later):

${extra.map((a) => `- ${a.name} ${a.version}: \`${a.file}\` (${a.url})`).join('\n')}

Every bundled component's license text is in \`THIRD_PARTY_NOTICES.txt\`, installed next to the app: in VeroClip, open **Settings → About and licenses → Open all license texts**.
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
  const notices = JSON.parse(
    readFileSync(join(repoRoot, 'apps', 'desktop', 'notices', 'sources.json'), 'utf8'),
  )
  process.stdout.write(
    releaseNotes({
      version: pkg.version,
      tag,
      repoUrl: repoUrl.replace(/\/+$/, ''),
      mac: read('build-macos.sh'),
      win: read('build-windows.sh'),
      extra: notices.groups.flatMap((g) => g.archives ?? []),
    }),
  )
}
