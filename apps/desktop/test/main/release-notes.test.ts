import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

// scripts/release/notes.mjs writes a GitHub Release's notes (PLAN.md §6): the installers to
// download, and the exact third-party sources the release attaches (scripts/release/pins.mjs):
// FFmpeg's, read from the URLs the build scripts pin (D-012), and JASSUB's.

interface Source {
  key: string
  name: string
  version: string
  url: string
  sha256: string
}
interface Archive {
  name: string
  version: string
  file: string
  url: string
  sha256: string
}
interface NotesInput {
  version: string
  tag: string
  repoUrl: string
  mac: Source[]
  win: Source[]
  extra: Archive[]
}

const repoRoot = resolve(import.meta.dirname, '..', '..', '..', '..')
const read = (...parts: string[]) => readFileSync(join(repoRoot, ...parts), 'utf8')

let pinnedSources: (script: string) => Source[]
let releaseArchives: (input: { mac: Source[]; win: Source[]; extra: Archive[] }) => Archive[]
let installerNames: (version: string) => { mac: string; win: string }
let releaseNotes: (input: NotesInput) => string
let currentArchives: () => Archive[]
beforeAll(async () => {
  const url = (file: string) => pathToFileURL(join(repoRoot, 'scripts', 'release', file)).href
  ;({ pinnedSources, releaseArchives } = await import(url('pins.mjs')))
  ;({ installerNames, releaseNotes } = await import(url('notes.mjs')))
  ;({ currentArchives } = await import(url('sources.mjs')))
})

const jassub: Archive = {
  name: 'JASSUB',
  version: '2.5.36 (commit abc)',
  file: 'source-jassub-2.5.36-abc.tar.gz',
  url: 'https://example.com/jassub/abc.tar.gz',
  sha256: 'y',
}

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

describe('releaseArchives', () => {
  it('names each source once, by library and version, and keeps the extra ones', () => {
    const ffmpeg = source('FFMPEG', '8.1.3', 'https://ffmpeg.org/ffmpeg-8.1.3.tar.xz')
    const vpl = source('LIBVPL', '2.17.0', 'https://example.com/archive/refs/tags/v2.17.0.tar.gz')
    expect(
      releaseArchives({ mac: [ffmpeg], win: [ffmpeg, vpl], extra: [jassub] }).map((a) => a.file),
    ).toEqual([
      'source-ffmpeg-8.1.3.tar.xz',
      'source-libvpl-2.17.0.tar.gz',
      'source-jassub-2.5.36-abc.tar.gz',
    ])
  })

  it('refuses an unknown archive type and two files of the same name', () => {
    expect(() =>
      releaseArchives({ mac: [source('X', '1', 'https://e.com/x.exe')], win: [], extra: [] }),
    ).toThrow(/unknown archive type/)
    const a = source('X', '1', 'https://e.com/a/x.tar.xz')
    const b = source('X', '1', 'https://e.com/b/x.tar.xz')
    expect(() => releaseArchives({ mac: [a], win: [b], extra: [] })).toThrow(/two sources named/)
  })

  it("covers both build scripts and JASSUB's FriBidi, each with a checksum", () => {
    const archives = currentArchives()
    const files = archives.map((a) => a.file)
    expect(files).toContain('source-ffmpeg-8.1.3.tar.xz')
    expect(files.some((f) => /^source-fribidi-[0-9a-f]{10}\.tar\.gz$/.test(f))).toBe(true)
    expect(files.some((f) => /^source-jassub-/.test(f))).toBe(true)
    for (const a of archives) expect(a.sha256, a.file).toMatch(/^[0-9a-f]{64}$/)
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
      extra: [jassub],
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

  it('names each attached source once and labels what differs between the builds', () => {
    const text = notes()
    expect(
      text.match(
        /^- ffmpeg 8\.1\.3: `source-ffmpeg-8\.1\.3\.tar\.xz` \(https:\/\/ffmpeg\.org\/ffmpeg-8\.1\.3\.tar\.xz\)$/gm,
      ),
    ).toHaveLength(1)
    expect(text).toContain(
      '- libass 0.17.5 (macOS build): `source-libass-0.17.5.tar.xz` (https://example.com/libass-0.17.5.tar.xz)',
    )
    expect(text).toContain(
      '- libass 0.17.6 (Windows build): `source-libass-0.17.6.tar.xz` (https://example.com/libass-0.17.6.tar.xz)',
    )
    expect(text).toContain(
      '- zlib 1.3.2 (Windows build only): `source-zlib-1.3.2.tar.xz` (https://example.com/zlib-1.3.2.tar.xz)',
    )
    expect(text).toContain(
      '- JASSUB 2.5.36 (commit abc): `source-jassub-2.5.36-abc.tar.gz` (https://example.com/jassub/abc.tar.gz)',
    )
    expect(text).toContain('THIRD_PARTY_NOTICES.txt')
  })
})
