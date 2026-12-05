import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { dropJassubDefaultFont, packageDirOf } from '../../scripts/vite-plugins'

// THIRD_PARTY_NOTICES.txt (scripts/notices.mjs) ships in the installer with every
// third-party license text; notices/sources.json pins the texts that aren't in node_modules.

interface Text {
  file: string
  url?: string
  wheel?: string
  body?: string
}
interface Item {
  name: string
  license: string
  for?: string[]
  texts: Text[]
}
interface Group {
  id: string
  title: string
  npm: Record<string, string>
  items: Item[]
}
interface PackageRecord {
  name: string
  version: string
  license: string
  author: string
  source: string
  texts: { file: string; body: string }[]
}

const appDir = path.resolve(import.meta.dirname, '..', '..')
const noticesDir = path.join(appDir, 'notices')
const sources = JSON.parse(fs.readFileSync(path.join(noticesDir, 'sources.json'), 'utf8')) as {
  groups: Group[]
}

let noticesText: (input: { version: string; packages: PackageRecord[]; groups: Group[] }) => {
  text: string
  missing: string[]
}
let licenseFiles: (dir: string) => string[]
let loadGroups: (dir: string) => Group[]
beforeAll(async () => {
  const script = pathToFileURL(path.join(appDir, 'scripts', 'notices.mjs')).href
  ;({ noticesText, licenseFiles, loadGroups } = await import(script))
})

/**
 * The installed version of a package, from its package.json in pnpm's store. The folder
 * name can't be trusted for it: on Windows pnpm shortens long ones to a hash
 * (`react-remove-scroll-bar@2.3_<hash>`).
 */
function installedVersion(name: string): string | undefined {
  const store = path.join(appDir, '..', '..', 'node_modules', '.pnpm')
  const prefix = `${name.replace('/', '+')}@`
  const versions = new Set(
    fs
      .readdirSync(store)
      .filter((e) => e.startsWith(prefix))
      .map((e) => path.join(store, e, 'node_modules', name, 'package.json'))
      .filter((file) => fs.existsSync(file))
      .map((file) => JSON.parse(fs.readFileSync(file, 'utf8')).version as string),
  )
  return versions.size === 1 ? [...versions][0] : [...versions].join(' and ')
}

describe('notices/sources.json', () => {
  it('pins the installed version of every package it covers', () => {
    for (const group of sources.groups) {
      for (const [name, version] of Object.entries(group.npm)) {
        expect(installedVersion(name), `${group.id}: ${name}`).toBe(version)
      }
    }
  })

  it('has every listed text, as fetched or as a repository file', () => {
    for (const group of loadGroups(noticesDir)) {
      for (const item of group.items) {
        expect(item.texts.length, item.name).toBeGreaterThan(0)
        for (const t of item.texts)
          expect(t.body?.length, `${item.name}: ${t.file}`).toBeGreaterThan(200)
      }
    }
    const listed = sources.groups.flatMap((g) =>
      g.items.flatMap((i) => i.texts.filter((t) => t.url || t.wheel).map((t) => t.file)),
    )
    expect(fs.readdirSync(path.join(noticesDir, 'texts')).sort()).toEqual([...listed].sort())
  })

  it('credits FreeType and covers FriBidi, the LGPL library in the caption preview', () => {
    const jassub = sources.groups.find((g) => g.id === 'jassub')!
    expect(jassub.title).toContain(`JASSUB ${jassub.npm.jassub}`)
    const names = jassub.items.map((i) => i.name)
    expect(names).toEqual(expect.arrayContaining(['libass', 'GNU FriBidi', 'FreeType', 'HarfBuzz']))
    expect(jassub.items.find((i) => i.name === 'GNU FriBidi')!.license).toBe('LGPL-2.1-or-later')
  })
})

describe('packageDirOf', () => {
  it('finds the package folder in pnpm and hoisted layouts', () => {
    expect(packageDirOf('/r/node_modules/.pnpm/react@19.3.1/node_modules/react/index.js')).toBe(
      '/r/node_modules/.pnpm/react@19.3.1/node_modules/react',
    )
    expect(packageDirOf('/r/node_modules/@radix-ui/react-dialog/dist/index.mjs?commonjs-es')).toBe(
      '/r/node_modules/@radix-ui/react-dialog',
    )
    expect(packageDirOf('\0/r/node_modules/zod/v4/index.js')).toBe('/r/node_modules/zod')
  })

  it('reads Windows paths', () => {
    expect(packageDirOf('C:\\Users\\João\\app\\node_modules\\jassub\\dist\\wasm\\a.wasm')).toBe(
      'C:/Users/João/app/node_modules/jassub',
    )
  })

  it('leaves our own code and the workspace packages out', () => {
    expect(packageDirOf('/r/apps/desktop/src/main/index.ts')).toBeNull()
    expect(packageDirOf('/r/packages/core/src/time.ts')).toBeNull()
    expect(packageDirOf('\0vite/preload-helper.js')).toBeNull()
  })
})

describe('licenseFiles', () => {
  it('finds license and notice files, whatever their case and extension', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veroclip-licenses-'))
    try {
      for (const f of [
        'LICENSE',
        'license.md',
        'LICENCE-MIT',
        'COPYING.txt',
        'NOTICE',
        'index.js',
        'licensed.js',
      ]) {
        fs.writeFileSync(path.join(dir, f), 'x')
      }
      fs.mkdirSync(path.join(dir, 'licenses'))
      expect(licenseFiles(dir)).toEqual([
        'COPYING.txt',
        'LICENCE-MIT',
        'LICENSE',
        'NOTICE',
        'license.md',
      ])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('noticesText', () => {
  const pkg = (name: string, texts: PackageRecord['texts'] = []): PackageRecord => ({
    name,
    version: '1.0.0',
    license: 'MIT',
    author: 'Someone',
    source: `https://example.com/${name}`,
    texts,
  })
  const groups: Group[] = [
    {
      id: 'runtimes',
      title: 'Runtimes',
      npm: {},
      items: [
        {
          name: 'Runtime X',
          license: 'MIT',
          for: ['runtime-x'],
          texts: [{ file: 'x', body: 'X LICENSE TEXT' }],
        },
      ],
    },
  ]

  it('includes each text, points uncovered packages at their group, and reports the rest', () => {
    const { text, missing } = noticesText({
      version: '0.1.0',
      groups,
      packages: [
        pkg('has-text', [{ file: 'LICENSE', body: 'HAS TEXT LICENSE' }]),
        pkg('runtime-x'),
        pkg('bare'),
      ],
    })
    expect(text.startsWith('VeroClip 0.1.0: third-party notices\n')).toBe(true)
    expect(text).toContain('X LICENSE TEXT')
    expect(text).toContain('HAS TEXT LICENSE')
    expect(text).toContain('Its license texts are above, under "Runtime X".')
    expect(text).toContain('Author: Someone.')
    expect(text).toContain('npm packages (3)')
    expect(missing).toEqual(['bare@1.0.0'])
  })
})

describe('dropJassubDefaultFont', () => {
  const plugin = dropJassubDefaultFont()
  const transform = plugin.transform as (this: unknown, code: string, id: string) => unknown
  const ctx = {
    error: vi.fn((m: string) => {
      throw new Error(m)
    }),
  }

  it("removes the reference to JASSUB's unused default font", () => {
    const code = "x = new URL('./default.woff2', import.meta.url).href;"
    const out = transform.call(ctx, code, '/r/node_modules/jassub/dist/jassub.js?v=1') as {
      code: string
    }
    expect(out.code).toBe("x = '';")
  })

  it('fails the build when a new JASSUB changes that code', () => {
    expect(() =>
      transform.call(ctx, 'x = 1', 'C:\\r\\node_modules\\jassub\\dist\\jassub.js'),
    ).toThrow(/update dropJassubDefaultFont/)
  })

  it('leaves other modules alone', () => {
    expect(transform.call(ctx, 'x', '/r/node_modules/react/index.js')).toBeNull()
  })
})
