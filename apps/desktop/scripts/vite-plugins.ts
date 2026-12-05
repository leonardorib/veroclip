/**
 * Build plugins for electron.vite.config.ts.
 * - dropJassubDefaultFont: JASSUB references its own fallback font, which the app never
 *   loads (it passes a bundled caption face as defaultFont), so the build leaves it out.
 * - thirdPartyReport: lists the npm packages whose code or files end up in a build, read
 *   from the bundle itself, as `third-party.json` next to the output. scripts/notices.mjs
 *   turns the lists into THIRD_PARTY_NOTICES.txt for the installer.
 */
import path from 'node:path'
import type { Plugin } from 'vite'

const DEFAULT_FONT = "new URL('./default.woff2', import.meta.url).href"

export function dropJassubDefaultFont(): Plugin {
  return {
    name: 'veroclip:drop-jassub-default-font',
    enforce: 'pre',
    transform(code, id) {
      if (!/[\\/]jassub[\\/]dist[\\/]jassub\.js$/.test(id.split('?')[0] ?? '')) return null
      if (!code.includes(DEFAULT_FONT)) {
        this.error(
          'jassub.js no longer references its default font as expected: check the new version and update dropJassubDefaultFont',
        )
      }
      return { code: code.replace(DEFAULT_FONT, "''"), map: null }
    },
  }
}

/**
 * The folder of the npm package a module or asset comes from, or null for our own code and
 * the workspace packages. Handles pnpm's nested layout, Windows separators and query strings.
 */
export function packageDirOf(id: string): string | null {
  const file = (id.startsWith('\0') ? id.slice(1) : id).split('?')[0]?.replaceAll('\\', '/') ?? ''
  const marker = '/node_modules/'
  const at = file.lastIndexOf(marker)
  if (at < 0) return null
  const rest = file.slice(at + marker.length).split('/')
  const depth = rest[0]?.startsWith('@') ? 2 : 1
  if (rest.length <= depth) return null
  return file.slice(0, at + marker.length) + rest.slice(0, depth).join('/')
}

// Worker bundles are built while the renderer's own bundle is transformed, before its
// generateBundle, so the renderer's report includes what its workers collected.
const fromWorkers = new Set<string>()

/** `target` names the report; 'worker' adds to the renderer's report instead of writing one. */
export function thirdPartyReport(target: 'main' | 'preload' | 'renderer' | 'worker'): Plugin {
  let root = process.cwd()
  return {
    name: `veroclip:third-party-report-${target}`,
    apply: 'build',
    configResolved(config) {
      root = config.root
    },
    generateBundle(_options, bundle) {
      const dirs = target === 'worker' ? fromWorkers : new Set<string>()
      for (const out of Object.values(bundle)) {
        // Module ids are absolute; an asset's original file names are relative to the root.
        const ids =
          out.type === 'chunk'
            ? out.moduleIds
            : (out.originalFileNames ?? []).map((f) => path.resolve(root, f))
        for (const id of ids) {
          const dir = packageDirOf(id)
          if (dir) dirs.add(dir)
        }
      }
      if (target === 'worker') return
      if (target === 'renderer') for (const d of fromWorkers) dirs.add(d)
      this.emitFile({
        type: 'asset',
        fileName: 'third-party.json',
        source: `${JSON.stringify([...dirs].sort(), null, 2)}\n`,
      })
    },
  }
}
