import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

// scripts/release/notes.mjs writes a GitHub Release's notes (PLAN.md §6): the installers to
// download, and the exact FFmpeg sources, read from the URLs the build scripts pin (D-012).

interface Source {
  key: string
  name: string
  version: string
  url: string
  sha256: string
}
interface NotesInput {
  version: string
  tag: string
  repoUrl: string
  mac: Source[]
  win: Source[]
}

const repoRoot = resolve(import.meta.dirname, '..', '..', '..', '..')
const read = (...parts: string[]) => readFileSync(join(repoRoot, ...parts), 'utf8')

let pinnedSources: (script: string) => Source[]
let installerNames: (version: string) => { mac: string; win: string }
let releaseNotes: (input: NotesInput) => string
beforeAll(async () => {
  const script = pathToFileURL(join(repoRoot, 'scripts', 'release', 'notes.mjs')).href
  ;({ pinnedSources, installerNames, releaseNotes } = await import(script))
})

const source = (key: string, version: string, url: string): Source => ({
  key,
  name: key.toLowerCase(),
  version,
  url,
  sha256: 'x',
})

describe('pinnedSources', () => {
  it('expands shell variables, keeps only URLs with a checksum, and skips license texts', () => {
    const script = [
      'FFMPEG_VERSION=8.1.3',
      `FFMPEG_URL="https://ffmpeg.org/releases/ffmpeg-\${FFMPEG_VERSION}.tar.xz"`,
      'FFMPEG_SHA256=abc',
      'NOSUM_URL="https://example.com/a.tar.xz"',
      'TAG=v1',
      `THING_LICENSE_URL="https://example.com/\${TAG}/COPYING"`,
      'THING_LICENSE_SHA256=def',
      'OUT_DIR="$ROOT/out" # not a source',
    ].join('\n')
    expect(pinnedSources(script)).toEqual([
      {
        key: 'FFMPEG',
        name: 'FFmpeg',
        version: '8.1.3',
        url: 'https://ffmpeg.org/releases/ffmpeg-8.1.3.tar.xz',
        sha256: 'abc',
      },
    ])
  })

  it('reads every library from the real build scripts', () => {
    const mac = pinnedSources(read('scripts', 'ffmpeg', 'build-macos.sh'))
    const win = pinnedSources(read('scripts', 'ffmpeg', 'build-windows.sh'))
    expect(mac.map((s) => s.key)).toEqual([
      'FFMPEG',
      'FREETYPE',
      'FRIBIDI',
      'HARFBUZZ',
      'LIBASS',
      'DAV1D',
    ])
    expect(win.map((s) => s.key)).toEqual([
      ...mac.map((s) => s.key),
      'ZLIB',
      'NVCODEC',
      'AMF',
      'LIBVPL',
    ])
    for (const s of [...mac, ...win]) {
      expect(s.url).toMatch(/^https:\/\/[^$\s]+$/)
      expect(s.version).not.toBe('')
      expect(s.sha256).toMatch(/^[0-9a-f]{64}$/)
    }
    const ffmpeg = mac[0]!
    expect(ffmpeg.url).toBe(`https://ffmpeg.org/releases/ffmpeg-${ffmpeg.version}.tar.xz`)
  })
})

describe('installerNames', () => {
  it('matches the artifact names in electron-builder.yml', () => {
    const yml = read('apps', 'desktop', 'electron-builder.yml')
    const artifactName = (section: string) => {
      const block = yml.split(/^(?=\S)/m).find((b) => b.startsWith(`${section}:`)) ?? ''
      return block.match(/^\s+artifactName:\s*(\S+)\s*$/m)?.[1] ?? ''
    }
    const fill = (template: string, arch: string, ext: string) =>
      template.replace(`\${version}`, '1.2.3').replace(`\${arch}`, arch).replace(`\${ext}`, ext)
    expect(installerNames('1.2.3')).toEqual({
      mac: fill(artifactName('mac'), 'arm64', 'dmg'),
      win: fill(artifactName('win'), 'x64', 'exe'),
    })
  })
})

describe('releaseNotes', () => {
  const notes = () =>
    releaseNotes({
      version: '0.1.0',
      tag: 'v0.1.0',
      repoUrl: 'https://github.com/example/veroclip',
      mac: [
        source('FFMPEG', '8.1.3', 'https://ffmpeg.org/ffmpeg-8.1.3.tar.xz'),
        source('LIBASS', '0.17.5', 'https://example.com/libass-0.17.5.tar.xz'),
      ],
      win: [
        source('FFMPEG', '8.1.3', 'https://ffmpeg.org/ffmpeg-8.1.3.tar.xz'),
        source('LIBASS', '0.17.6', 'https://example.com/libass-0.17.6.tar.xz'),
        source('ZLIB', '1.3.2', 'https://example.com/zlib-1.3.2.tar.xz'),
      ],
    })

  it('names both installers, in English and Portuguese', () => {
    const text = notes()
    expect(text.match(/VeroClip-0\.1\.0-mac-arm64\.dmg/g)).toHaveLength(2)
    expect(text.match(/VeroClip-0\.1\.0-win-x64-setup\.exe/g)).toHaveLength(2)
    expect(text).toContain('### Em português')
    expect(text).toContain('Open Anyway')
    expect(text).toContain('Abrir Mesmo Assim')
  })

  it('links the source and the build scripts at the tag', () => {
    const text = notes()
    expect(text).toContain('(https://github.com/example/veroclip/tree/v0.1.0)')
    expect(text).toContain(
      '(https://github.com/example/veroclip/blob/v0.1.0/scripts/ffmpeg/build-windows.sh)',
    )
  })

  it('lists a shared library once and labels what differs between the builds', () => {
    const text = notes()
    expect(
      text.match(/^- ffmpeg 8\.1\.3: https:\/\/ffmpeg\.org\/ffmpeg-8\.1\.3\.tar\.xz$/gm),
    ).toHaveLength(1)
    expect(text).toContain(
      '- libass 0.17.5 (macOS build): https://example.com/libass-0.17.5.tar.xz',
    )
    expect(text).toContain(
      '- libass 0.17.6 (Windows build): https://example.com/libass-0.17.6.tar.xz',
    )
    expect(text).toContain(
      '- zlib 1.3.2 (Windows build only): https://example.com/zlib-1.3.2.tar.xz',
    )
  })
})
