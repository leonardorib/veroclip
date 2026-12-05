import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  contentTypeFor,
  isInside,
  mediaUrl,
  parseRange,
  resolveMediaPath,
  serveMedia,
} from '../../src/main/media-protocol'

describe('resolveMediaPath (POSIX)', () => {
  const root = '/data/VeroClip/Projects'
  const r = (url: string) => resolveMediaPath(root, url, path.posix)

  it('maps a project URL to a file inside the projects root', () => {
    expect(r('veroclip-media://project/20261108-31bd7e7d7f/media/preview.mp4')).toBe(
      '/data/VeroClip/Projects/20261108-31bd7e7d7f/media/preview.mp4',
    )
  })
  it('round-trips mediaUrl, encoding odd characters', () => {
    expect(r(mediaUrl('p1', 'media/a b#c.mp4'))).toBe('/data/VeroClip/Projects/p1/media/a b#c.mp4')
    expect(r(mediaUrl('p1', 'media\\preview.mp4'))).toBe(
      '/data/VeroClip/Projects/p1/media/preview.mp4',
    )
  })
  it.each([
    'veroclip-media://project/../etc/passwd',
    'veroclip-media://project/p1/../../etc/passwd',
    'veroclip-media://project/p1/%2e%2e/%2e%2e/etc/passwd',
    'veroclip-media://project/p1/media%2F..%2F..%2Fx',
    'veroclip-media://project/p1/..%5C..%5Cx',
    'veroclip-media://project/p1//etc/passwd',
    'veroclip-media://project/p1/C:%5CWindows%5Cwin.ini',
    'veroclip-media://project/p1/media/x%00.mp4',
    'veroclip-media://project/p1',
    'veroclip-media://project/',
    'veroclip-media://other/p1/media/preview.mp4',
    'veroclip-media://user:pw@project/p1/a.mp4',
    'veroclip-media://project/bad.id/a.mp4',
    'veroclip-media://project/p1/media./a.mp4',
    'veroclip-media://project/p1/%E0%A4%A',
    'file:///etc/passwd',
    'not a url',
  ])('rejects %s', (url) => {
    expect(r(url)).toBeNull()
  })
})

describe('resolveMediaPath (Windows)', () => {
  const root = 'C:\\Users\\João\\AppData\\Local\\VeroClip\\Projects'
  const r = (url: string) => resolveMediaPath(root, url, path.win32)

  it('maps to a path under a root with accents and spaces', () => {
    expect(r('veroclip-media://project/p1/media/preview.mp4')).toBe(
      'C:\\Users\\João\\AppData\\Local\\VeroClip\\Projects\\p1\\media\\preview.mp4',
    )
    expect(
      resolveMediaPath(
        'C:\\Users\\João\\Área de Trabalho\\Projects',
        mediaUrl('p1', 'media/preview.mp4'),
        path.win32,
      ),
    ).toBe('C:\\Users\\João\\Área de Trabalho\\Projects\\p1\\media\\preview.mp4')
  })
  it.each([
    'veroclip-media://project/p1/..%5C..%5C..%5Cwin.ini',
    'veroclip-media://project/p1/C:%5Cwin.ini',
    'veroclip-media://project/p1/D:win.ini',
    'veroclip-media://project/p1/%5C%5Cserver%5Cshare',
    'veroclip-media://project/p1/media%20/a.mp4',
    'veroclip-media://project/p1/file.mp4::$DATA',
  ])('rejects %s', (url) => {
    expect(r(url)).toBeNull()
  })
})

describe('isInside', () => {
  it('handles both path flavors', () => {
    expect(isInside('/a/b', '/a/b/c', path.posix)).toBe(true)
    expect(isInside('/a/b', '/a/b', path.posix)).toBe(false)
    expect(isInside('/a/b', '/a/bc', path.posix)).toBe(false)
    expect(isInside('C:\\a', 'C:\\a\\b', path.win32)).toBe(true)
    expect(isInside('C:\\a', 'D:\\a\\b', path.win32)).toBe(false)
    expect(isInside('C:\\a', 'c:\\A\\b', path.win32)).toBe(true)
  })
})

describe('parseRange', () => {
  it('parses single byte ranges', () => {
    expect(parseRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 })
    expect(parseRange('bytes=500-', 1000)).toEqual({ start: 500, end: 999 })
    expect(parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 })
    expect(parseRange('bytes=900-5000', 1000)).toEqual({ start: 900, end: 999 })
    expect(parseRange('bytes=-5000', 1000)).toEqual({ start: 0, end: 999 })
  })
  it('serves the whole file for no header, bad syntax or multiple ranges', () => {
    expect(parseRange(null, 1000)).toBeNull()
    expect(parseRange('items=0-1', 1000)).toBeNull()
    expect(parseRange('bytes=0-1,5-6', 1000)).toBeNull()
    expect(parseRange('bytes=-', 1000)).toBeNull()
  })
  it('flags unsatisfiable ranges', () => {
    expect(parseRange('bytes=1000-', 1000)).toBe('unsatisfiable')
    expect(parseRange('bytes=5-2', 1000)).toBe('unsatisfiable')
    expect(parseRange('bytes=-0', 1000)).toBe('unsatisfiable')
    expect(parseRange('bytes=0-1', 0)).toBe('unsatisfiable')
  })
})

describe('contentTypeFor', () => {
  it('knows our media types', () => {
    expect(contentTypeFor('a/preview.MP4')).toBe('video/mp4')
    expect(contentTypeFor('thumb.jpg')).toBe('image/jpeg')
    expect(contentTypeFor('x.bin')).toBe('application/octet-stream')
  })
})

describe('serveMedia', () => {
  let tmp: string
  let root: string
  let canSymlink = false
  const data = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256))

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-media-'))
    root = path.join(tmp, 'Projects')
    fs.mkdirSync(path.join(root, 'p1', 'media'), { recursive: true })
    fs.writeFileSync(path.join(root, 'p1', 'media', 'preview.mp4'), data)
    fs.writeFileSync(path.join(tmp, 'secret.txt'), 'secret')
    try {
      fs.symlinkSync(path.join(tmp, 'secret.txt'), path.join(root, 'p1', 'media', 'link.mp4'))
      canSymlink = true
    } catch (err) {
      // Windows only lets admins (or Developer Mode) create symlinks.
      if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err
    }
  })
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

  const get = (p: string, headers: Record<string, string> = {}, method = 'GET') =>
    serveMedia(root, new Request(`veroclip-media://project/p1/${p}`, { headers, method }))

  it('serves the whole file with 200', async () => {
    const res = await get('media/preview.mp4')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('video/mp4')
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(Buffer.from(await res.arrayBuffer())).toEqual(data)
  })

  it('answers a range with 206 and exactly those bytes', async () => {
    const res = await get('media/preview.mp4', { Range: 'bytes=100-199' })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe('bytes 100-199/1000')
    expect(res.headers.get('content-length')).toBe('100')
    expect(Buffer.from(await res.arrayBuffer())).toEqual(data.subarray(100, 200))
  })

  it('answers 416 for a range past the end', async () => {
    const res = await get('media/preview.mp4', { Range: 'bytes=5000-' })
    expect(res.status).toBe(416)
    expect(res.headers.get('content-range')).toBe('bytes */1000')
  })

  it('answers HEAD without a body', async () => {
    const res = await get('media/preview.mp4', {}, 'HEAD')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-length')).toBe('1000')
  })

  it('refuses symlinks that lead out of the projects root', async (ctx) => {
    if (!canSymlink) ctx.skip()
    expect((await get('media/link.mp4')).status).toBe(404)
  })

  it('answers 404 for missing files and folders', async () => {
    expect((await get('media/none.mp4')).status).toBe(404)
    expect((await get('media')).status).toBe(404)
  })

  it('refuses methods other than GET and HEAD', async () => {
    expect((await get('media/preview.mp4', {}, 'POST')).status).toBe(405)
  })
})
