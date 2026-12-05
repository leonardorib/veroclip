import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { mimeType, resolveInside } from '../../src/main/protocols'

describe('resolveInside', () => {
  it('serves files under the root and index.html for /', () => {
    expect(resolveInside('/app/out/renderer', '/assets/index.js', path.posix)).toBe(
      '/app/out/renderer/assets/index.js',
    )
    expect(resolveInside('/app/out/renderer', '/', path.posix)).toBe('/app/out/renderer/index.html')
  })
  it('refuses traversal, encoded traversal and NUL bytes', () => {
    expect(resolveInside('/app/out/renderer', '/../main/index.cjs', path.posix)).toBeNull()
    expect(resolveInside('/app/out/renderer', '/%2e%2e/%2e%2e/etc/passwd', path.posix)).toBeNull()
    expect(resolveInside('/app/out/renderer', '/a%00b', path.posix)).toBeNull()
    expect(resolveInside('/app/out/renderer', '/%E0%A4%A', path.posix)).toBeNull()
  })
  it('works with Windows paths, accents and spaces', () => {
    const root =
      'C:\\Users\\João\\AppData\\Local\\Programs\\VeroClip\\resources\\app.asar\\out\\renderer'
    expect(resolveInside(root, '/assets/a%20b.js', path.win32)).toBe(`${root}\\assets\\a b.js`)
    expect(resolveInside(root, '/..%5C..%5Cmain', path.win32)).toBeNull()
  })
  it('knows the content types the renderer needs', () => {
    expect(mimeType('x.wasm')).toBe('application/wasm')
    expect(mimeType('x.JS')).toBe('text/javascript; charset=utf-8')
  })
})
