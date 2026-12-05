// The third-party sources a release names and attaches: the archives that
// scripts/ffmpeg/build-macos.sh and build-windows.sh pin, and the extra ones in
// apps/desktop/notices/sources.json. Shared by notes.mjs and sources.mjs.
// Plain Node >= 24 ESM, no dependencies.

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

const EXTENSION = /\.(tar\.xz|tar\.gz|tar\.bz2|tgz|zip)$/

/**
 * The archives a release attaches, one per URL: `{ name, version, file, url, sha256 }`.
 * The FFmpeg build's are named `source-<library>-<version>.<ext>`; `extra` (from
 * notices/sources.json) brings its own names.
 */
export function releaseArchives({ mac, win, extra }) {
  const byUrl = new Map()
  for (const s of [...mac, ...win]) {
    if (byUrl.has(s.url)) continue
    const ext = s.url.match(EXTENSION)?.[1]
    if (!ext) throw new Error(`${s.key}: unknown archive type in ${s.url}`)
    byUrl.set(s.url, {
      name: s.name,
      version: s.version,
      file: `source-${s.key.toLowerCase()}-${s.version}.${ext}`,
      url: s.url,
      sha256: s.sha256,
    })
  }
  for (const a of extra) if (!byUrl.has(a.url)) byUrl.set(a.url, a)
  const archives = [...byUrl.values()]
  const files = archives.map((a) => a.file)
  const twice = files.filter((f, i) => files.indexOf(f) !== i)
  if (twice.length) throw new Error(`two sources named ${twice.join(', ')}`)
  return archives
}
