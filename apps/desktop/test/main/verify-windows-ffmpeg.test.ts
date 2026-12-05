import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

// scripts/ffmpeg/verify-windows.mjs checks our Windows ffmpeg (D-030) by reading its import
// table, so a MinGW runtime DLL or mfplat.dll can't slip in unseen. Its PE reader is tested
// here on a tiny hand-made executable, and on the real build when one is present.

const repoRoot = resolve(import.meta.dirname, '..', '..', '..', '..')
const winBin = join(repoRoot, 'apps', 'desktop', 'resources', 'bin', 'win32-x64')

let peImports: (buf: Buffer) => string[]
beforeAll(async () => {
  const script = pathToFileURL(join(repoRoot, 'scripts', 'ffmpeg', 'verify-windows.mjs')).href
  ;({ peImports } = await import(script))
})

/** A minimal PE32+ file: one section holding an import directory that names `dlls`. */
function fakePe(dlls: string[]): Buffer {
  const buf = Buffer.alloc(0x400)
  buf.writeUInt16LE(0x5a4d, 0) // "MZ"
  buf.writeUInt32LE(0x80, 0x3c) // where the PE header starts
  buf.writeUInt32LE(0x00004550, 0x80) // "PE\0\0"
  const coff = 0x84
  buf.writeUInt16LE(0x8664, coff) // x86-64
  buf.writeUInt16LE(1, coff + 2) // one section
  buf.writeUInt16LE(240, coff + 16) // optional header size (PE32+)
  const optional = coff + 20
  buf.writeUInt16LE(0x20b, optional) // PE32+
  buf.writeUInt32LE(0x1000, optional + 112 + 8) // import directory RVA
  buf.writeUInt32LE(20 * (dlls.length + 1), optional + 112 + 12)
  const section = optional + 240
  buf.write('.idata', section, 'latin1')
  buf.writeUInt32LE(0x200, section + 8) // virtual size
  buf.writeUInt32LE(0x1000, section + 12) // virtual address
  buf.writeUInt32LE(0x200, section + 16) // raw size
  buf.writeUInt32LE(0x200, section + 20) // file offset
  dlls.forEach((name, i) => {
    const nameRva = 0x1100 + i * 0x20
    buf.writeUInt32LE(nameRva, 0x200 + i * 20 + 12)
    buf.write(`${name}\0`, nameRva - 0x1000 + 0x200, 'latin1')
  })
  return buf
}

describe('verify-windows.mjs: peImports', () => {
  it('lists the DLLs a PE file imports, in order', () => {
    expect(
      peImports(fakePe(['KERNEL32.dll', 'mfplat.dll', 'api-ms-win-crt-runtime-l1-1-0.dll'])),
    ).toEqual(['KERNEL32.dll', 'mfplat.dll', 'api-ms-win-crt-runtime-l1-1-0.dll'])
  })

  it('returns nothing for a file without imports', () => {
    expect(peImports(fakePe([]))).toEqual([])
  })

  it('rejects files that are not PE executables', () => {
    expect(() => peImports(Buffer.from('#!/bin/sh\necho hi\n'.padEnd(0x80)))).toThrow(/MZ/)
    const noSignature = fakePe(['KERNEL32.dll'])
    noSignature.writeUInt32LE(0, 0x80)
    expect(() => peImports(noSignature)).toThrow(/PE signature/)
  })

  it.skipIf(!existsSync(join(winBin, 'ffmpeg.exe')))(
    'the real build imports only Windows system DLLs, and not mfplat.dll',
    () => {
      for (const exe of ['ffmpeg.exe', 'ffprobe.exe']) {
        const dlls = peImports(readFileSync(join(winBin, exe))).map((d) => d.toLowerCase())
        expect(dlls).toContain('kernel32.dll')
        expect(dlls).not.toContain('mfplat.dll')
        expect(dlls.filter((d) => /^lib|mingw|pthread/.test(d))).toEqual([])
      }
    },
  )
})
