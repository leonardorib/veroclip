import { describe, expect, it } from 'vitest'
import { fontMetrics } from '../src/fonts'
import { assFontSize, measureText, measureUnits, verticalMetrics } from '../src/measure'

describe('measureText', () => {
  it('sums advances and scales linearly with the size', () => {
    const m = fontMetrics('poppins-800')
    const units = ['H', 'E', 'L', 'L', 'O'].reduce((s, c) => s + m.advances[c]!, 0)
    expect(measureUnits('poppins-800', 'HELLO')).toBe(units)
    expect(measureText('poppins-800', 'HELLO', 100)).toBeCloseTo((units * 100) / m.unitsPerEm)
    expect(measureText('poppins-800', 'HELLO', 50)).toBeCloseTo(
      measureText('poppins-800', 'HELLO', 100) / 2,
    )
  })

  it('applies kerning pairs', () => {
    const m = fontMetrics('bebas-neue-400')
    const kern = m.kerning.AV
    expect(kern).toBeLessThan(0)
    expect(measureUnits('bebas-neue-400', 'AV')).toBe(m.advances.A! + m.advances.V! + kern!)
  })

  it('gives sensible relative widths', () => {
    for (const face of ['poppins-600', 'anton-400', 'archivo-black-400']) {
      expect(measureText(face, 'W', 100)).toBeGreaterThan(measureText(face, 'i', 100))
      expect(measureText(face, 'MMMM', 100)).toBeGreaterThan(measureText(face, 'MMM', 100))
      expect(measureText(face, ' ', 100)).toBeGreaterThan(0)
      // A typical uppercase letter is between a third of an em and an em wide.
      const avg = measureText(face, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 100) / 26
      expect(avg).toBeGreaterThan(33)
      expect(avg).toBeLessThan(100)
    }
  })

  it('measures accented text the same in NFC and NFD', () => {
    expect(measureUnits('poppins-800', 'AVIÃO')).toBe(
      measureUnits('poppins-800', 'AVIÃO'.normalize('NFD')),
    )
    const atilde = 'Ã'
    expect(measureUnits('poppins-800', atilde)).toBe(fontMetrics('poppins-800').advances[atilde])
  })

  it('falls back for characters the table lacks', () => {
    const m = fontMetrics('poppins-800')
    expect(measureUnits('poppins-800', '日')).toBe(m.unitsPerEm)
    expect(measureUnits('poppins-800', '😀')).toBe(m.unitsPerEm)
    expect(measureUnits('poppins-800', 'ж')).toBeGreaterThan(0)
    expect(measureUnits('poppins-800', 'a⁠b')).toBe(measureUnits('poppins-800', 'ab'))
  })
})

describe('vertical metrics', () => {
  it('follows libass sizing: \\fs is winAscent + winDescent', () => {
    const m = fontMetrics('poppins-800')
    const fs = assFontSize('poppins-800', 100)
    expect(fs).toBeCloseTo((100 * (m.winAscent + m.winDescent)) / m.unitsPerEm)
    const v = verticalMetrics('poppins-800', 100)
    expect(v.ascent + v.descent).toBeCloseTo(fs)
    expect(v.capHeight).toBeGreaterThan(60)
    expect(v.capHeight).toBeLessThan(80)
  })
})
