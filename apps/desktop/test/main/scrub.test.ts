import { describe, expect, it } from 'vitest'
import { Scrubber } from '../../src/main/logging/scrub'

describe('Scrubber', () => {
  it('replaces the macOS home folder with ~', () => {
    const s = new Scrubber('/Users/joão')
    expect(s.scrub('opened /Users/joão/Movies/x.mp4')).toBe('opened ~/Movies/x.mp4')
  })
  it('replaces Windows home folders in any slash style and case', () => {
    const s = new Scrubber('C:\\Users\\João')
    expect(s.scrub('at C:\\Users\\João\\Área de Trabalho\\v.mp4')).toBe(
      'at ~\\Área de Trabalho\\v.mp4',
    )
    expect(s.scrub('at c:/users/joão/Vídeos')).toBe('at ~/Vídeos')
    expect(s.scrub('file:///C:/Users/Jo%C3%A3o/a.mp4')).toBe('file:///~/a.mp4')
  })
  it('redacts API keys', () => {
    const s = new Scrubber(null)
    for (const key of [
      'sk-proj-abcdefghijklmnopqrstuvwx1234',
      'sk-ant-api03-abcdefghijklmnopqrstuvwxyz',
      'sk-or-v1-0123456789abcdef0123456789abcdef',
      'AIzaSyA1234567890abcdefghijklmnopqrs',
    ]) {
      expect(s.scrub(`key=${key} end`)).not.toContain(key)
    }
    expect(s.scrub('Authorization: Bearer abcdefghijklmnopqrstuvwxyz')).not.toContain(
      'abcdefghijklmnop',
    )
  })
  it('redacts registered user file names', () => {
    const s = new Scrubber('/Users/ana')
    s.addRedaction('Entrevista secreta.mp4')
    expect(s.scrub('probe failed for /Volumes/X/Entrevista secreta.mp4')).toBe(
      'probe failed for /Volumes/X/<redacted>',
    )
  })
})
