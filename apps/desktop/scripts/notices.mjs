// Writes out/notices/THIRD_PARTY_NOTICES.txt, which the installer ships next to the app
// (electron-builder.yml) and Settings → About and licenses opens. Run after
// `electron-vite build` (`pnpm package` does):
//   node scripts/notices.mjs
// It lists, with their license texts:
// - the npm packages in the bundles (out/*/third-party.json, from scripts/vite-plugins.ts),
//   the code the build tools add, and the production dependencies packaged as files;
// - what notices/sources.json pins: what JASSUB compiles into its WebAssembly, runtimes
//   published without license texts, and the models.
// Plain Node >= 24 ESM, no dependencies.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Code the bundler and the CSS build add to the output, which no module id names. */
export const BUILD_TOOL_PACKAGES = ['vite', 'rolldown', 'tailwindcss', 'tw-animate-css']

const LICENSE_FILE = /^(licen[cs]e|copying|notice|copyright|unlicense)([.\-_].*)?$/i

/** A package's own license and notice files, top level only, sorted. */
export function licenseFiles(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && LICENSE_FILE.test(e.name))
    .map((e) => e.name)
    .sort()
}

/** Where `name` resolves from a package folder in pnpm's layout (or a hoisted one). */
function resolveFrom(dir, name) {
  for (let d = dir; ; d = path.dirname(d)) {
    const candidate = path.join(d, 'node_modules', name)
    if (fs.existsSync(path.join(candidate, 'package.json'))) return fs.realpathSync(candidate)
    // pnpm puts a package's dependencies next to it, in the node_modules folder holding it.
    if (path.basename(d) === 'node_modules') {
      const sibling = path.join(d, name)
      if (fs.existsSync(path.join(sibling, 'package.json'))) return fs.realpathSync(sibling)
    }
    if (path.dirname(d) === d) return null
  }
}

/** Folders of the production dependencies electron-builder packages as files (recursive). */
export function productionDirs(dir) {
  const seen = new Set()
  const visit = (pkgDir) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
      const found = resolveFrom(pkgDir, name) // optional ones for other systems aren't installed
      if (found && !seen.has(found)) {
        seen.add(found)
        visit(found)
      }
    }
  }
  visit(dir)
  return [...seen]
}

function repositoryUrl(pkg) {
  const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url
  if (!repo) return pkg.homepage ?? ''
  return repo
    .replace(/^git\+/, '')
    .replace(/\.git$/, '')
    .replace(/^git:\/\//, 'https://')
    .replace(/^github:/, 'https://github.com/')
    .replace(/^([\w.-]+\/[\w.-]+)$/, 'https://github.com/$1')
}

function authorOf(pkg) {
  const a = pkg.author
  return typeof a === 'string' ? a.replace(/\s*[<(].*$/, '') : (a?.name ?? '')
}

function licenseOf(pkg) {
  if (typeof pkg.license === 'string') return pkg.license
  if (pkg.license?.type) return pkg.license.type
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l) => l.type ?? l).join(' OR ')
  return 'unknown'
}

/** One record per package and version, sorted by name. */
export function packageRecords(dirs) {
  const byKey = new Map()
  for (const dir of dirs) {
    const real = fs.realpathSync(dir)
    const pkg = JSON.parse(fs.readFileSync(path.join(real, 'package.json'), 'utf8'))
    const key = `${pkg.name}@${pkg.version}`
    if (byKey.has(key)) continue
    byKey.set(key, {
      name: pkg.name,
      version: pkg.version,
      license: licenseOf(pkg),
      author: authorOf(pkg),
      source: repositoryUrl(pkg),
      texts: licenseFiles(real).map((f) => ({
        file: f,
        body: fs.readFileSync(path.join(real, f), 'utf8'),
      })),
    })
  }
  return [...byKey.values()].sort((a, b) =>
    a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name),
  )
}

const RULE = '-'.repeat(80)
const HEAVY = '='.repeat(80)
const tidy = (s) => `${s.replaceAll('\r\n', '\n').trimEnd()}\n`

function entry({ title, license, source, note, texts }) {
  const lines = [RULE, title, `License: ${license}`]
  if (source) lines.push(`Source: ${source}`)
  if (note) lines.push('', note)
  for (const t of texts) lines.push('', tidy(t.body).trimEnd())
  return `${lines.join('\n')}\n`
}

/**
 * The notices file. `packages` comes from packageRecords; `groups` from sources.json, with
 * each text's `body` filled in. A package without license files points at the group item
 * whose `for` names it; the names of packages with neither are returned in `missing`.
 */
export function noticesText({ version, packages, groups }) {
  const covered = new Map()
  for (const g of groups)
    for (const item of g.items) for (const n of item.for ?? []) covered.set(n, item.name)
  const missing = []
  const out = [
    `VeroClip ${version}: third-party notices`,
    HEAVY,
    '',
    'VeroClip is free software under the GNU Affero General Public License, version 3 or',
    'later; its source code is published with each release. It contains, or downloads when',
    'first needed, the third-party software below, each under its own license.',
    '',
    'Also in this installation, next to this file:',
    '- bin/licenses: FFmpeg and the libraries built into it (bin/BUILDINFO.txt lists their',
    '  exact sources, which are attached to each release);',
    '- fonts/licenses: the caption fonts;',
    '- LICENSE.electron.txt and LICENSES.chromium.html: Electron and Chromium.',
    '',
  ]
  for (const g of groups) {
    out.push(HEAVY, g.title, HEAVY, '')
    for (const item of g.items) {
      out.push(
        entry({
          title: item.name,
          license: item.license,
          source: item.source,
          note: item.note,
          texts: item.texts,
        }),
      )
    }
  }
  out.push(HEAVY, `npm packages (${packages.length})`, HEAVY, '')
  for (const p of packages) {
    let note
    if (p.texts.length === 0) {
      const item = covered.get(p.name)
      if (item) note = `Its license texts are above, under "${item}".`
      else {
        missing.push(`${p.name}@${p.version}`)
        const by = p.author ? ` Author: ${p.author}.` : ''
        note = `Neither the published package nor its repository includes a license text.${by}`
      }
    }
    out.push(
      entry({
        title: `${p.name} ${p.version}`,
        license: p.license,
        source: p.source,
        note,
        texts: p.texts,
      }),
    )
  }
  return { text: out.join('\n'), missing }
}

/** sources.json with each text's body read from notices/texts (or a repository file). */
export function loadGroups(noticesDir) {
  const { groups } = JSON.parse(fs.readFileSync(path.join(noticesDir, 'sources.json'), 'utf8'))
  for (const g of groups) {
    for (const item of g.items) {
      for (const t of item.texts) {
        const file =
          t.url || t.wheel ? path.join(noticesDir, 'texts', t.file) : path.join(noticesDir, t.file)
        t.body = fs.readFileSync(file, 'utf8')
      }
    }
  }
  return groups
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const outDir = path.join(appDir, 'out')
  const bundled = ['main', 'preload', 'renderer'].flatMap((t) => {
    const report = path.join(outDir, t, 'third-party.json')
    if (!fs.existsSync(report))
      throw new Error(`${report} is missing: run electron-vite build first`)
    return JSON.parse(fs.readFileSync(report, 'utf8'))
  })
  const vite = resolveFrom(appDir, 'vite')
  const tools = BUILD_TOOL_PACKAGES.map(
    (n) => resolveFrom(appDir, n) ?? (vite && resolveFrom(vite, n)),
  )
  if (tools.some((d) => !d))
    throw new Error(`not found: ${BUILD_TOOL_PACKAGES.filter((_, i) => !tools[i]).join(', ')}`)
  const packages = packageRecords([...bundled, ...tools, ...productionDirs(appDir)])
  const { version } = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'))
  const { text, missing } = noticesText({
    version,
    packages,
    groups: loadGroups(path.join(appDir, 'notices')),
  })
  fs.mkdirSync(path.join(outDir, 'notices'), { recursive: true })
  const file = path.join(outDir, 'notices', 'THIRD_PARTY_NOTICES.txt')
  fs.writeFileSync(file, text)
  console.log(
    `${path.relative(appDir, file)}: ${packages.length} npm packages, ${Math.round(text.length / 1024)} KB`,
  )
  if (missing.length) console.warn(`No license text anywhere for: ${missing.join(', ')}`)
}
