import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FONT_FACES, FONT_FAMILIES, fontMetrics, resolveFontFace } from '../src/fonts'

const fontsRoot = join(import.meta.dirname, '..', 'fonts')
const manifest = JSON.parse(readFileSync(join(fontsRoot, 'manifest.json'), 'utf8')) as {
  fontsDir: string
  fonts: {
    id: string
    familyId: string
    family: string
    weight: number
    file: string
    source: string
    sha256: string
    license: string
    licenseFile: string
  }[]
}
const fontsDir = join(fontsRoot, manifest.fontsDir)

describe('bundled fonts', () => {
  it('matches the manifest', () => {
    expect(
      manifest.fonts.map(({ id, familyId, family, weight, file }) => ({
        id,
        familyId,
        family,
        weight,
        file,
      })),
    ).toEqual(FONT_FACES)
  })

  it('has every file with its checksum, license and metrics', () => {
    for (const f of manifest.fonts) {
      const bytes = readFileSync(join(fontsDir, f.file))
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(f.sha256)
      expect(f.license).toBe('OFL-1.1')
      expect(readFileSync(join(fontsRoot, f.licenseFile), 'utf8')).toContain(
        'SIL OPEN FONT LICENSE Version 1.1',
      )
      expect(f.source).toMatch(/^https:\/\/github\.com\/google\/fonts\/raw\/[0-9a-f]{40}\//)
      expect(fontMetrics(f.id).family).toBe(f.family)
    }
  })

  it('keeps only font files in the fonts folder handed to libass', () => {
    const files = readdirSync(fontsDir)
    expect(files.every((n) => n.endsWith('.ttf'))).toBe(true)
    expect(files.sort()).toEqual(manifest.fonts.map((f) => f.file).sort())
  })

  it('stays small', () => {
    const total = manifest.fonts.reduce((s, f) => s + statSync(join(fontsDir, f.file)).size, 0)
    expect(total).toBeLessThan(3 * 1024 * 1024)
  })

  it('lists families and weights for the font picker', () => {
    expect(FONT_FAMILIES.find((f) => f.id === 'poppins')!.weights).toEqual([600, 800, 900])
    expect(existsSync(fontsDir)).toBe(true)
  })

  it('resolves the nearest bundled weight', () => {
    expect(resolveFontFace('poppins', 800).id).toBe('poppins-800')
    expect(resolveFontFace('poppins', 700).id).toBe('poppins-800')
    expect(resolveFontFace('poppins', 400).id).toBe('poppins-600')
    expect(resolveFontFace('anton', 900).id).toBe('anton-400')
  })
})
