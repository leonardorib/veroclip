/**
 * JASSUB draws captions on a `desynchronized` (low-latency) canvas. On Windows Chromium
 * presents such a canvas through its own overlay layer, which lost the transparency: the
 * editor preview turned black under the captions. patches/jassub@*.patch turns it off;
 * this fails if an upgrade drops the patch.
 */
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const renderers = path.join(
  path.dirname(require.resolve('jassub/package.json')),
  'dist',
  'worker',
  'renderers',
)

describe('jassub patch', () => {
  it('no caption canvas is desynchronized', () => {
    const files = fs.readdirSync(renderers).filter((f) => f.endsWith('-renderer.js'))
    expect(files.length).toBeGreaterThan(0)
    for (const f of files) {
      const code = fs.readFileSync(path.join(renderers, f), 'utf8')
      expect(code, f).not.toMatch(/desynchronized:\s*true/)
    }
  })
})
