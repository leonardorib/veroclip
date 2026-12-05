import { describe, expect, it } from 'vitest'
import { resolveFontFace } from '../src/fonts'
import {
  CaptionTemplateSchema,
  parseStyleOverrides,
  resolveStyle,
  STYLE_KEYS,
} from '../src/template'
import { DEFAULT_TEMPLATE_ID, getTemplate, TEMPLATES } from '../src/templates'

describe('templates', () => {
  it('has 3–5 valid templates with unique ids and i18n name keys', () => {
    expect(TEMPLATES.length).toBeGreaterThanOrEqual(3)
    expect(TEMPLATES.length).toBeLessThanOrEqual(5)
    const ids = TEMPLATES.map((t) => t.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const t of TEMPLATES) {
      expect(CaptionTemplateSchema.parse(t)).toEqual(t)
      expect(t.nameKey).toMatch(/^captions\.templates\.[a-zA-Z]+$/)
    }
  })

  it('keeps stored template ids stable', () => {
    expect(TEMPLATES.map((t) => t.id)).toEqual(['karaoke', 'pop', 'one-word', 'boxed', 'clean'])
  })

  it('uses bundled faces at their exact weight', () => {
    for (const t of TEMPLATES) {
      expect(resolveFontFace(t.style.fontFamily, t.style.fontWeight).weight).toBe(
        t.style.fontWeight,
      )
    }
  })

  it('falls back to the default template for unknown ids', () => {
    expect(getTemplate('nope').id).toBe(DEFAULT_TEMPLATE_ID)
    expect(getTemplate(undefined).id).toBe(DEFAULT_TEMPLATE_ID)
    expect(getTemplate('boxed').id).toBe('boxed')
  })
})

describe('style overrides', () => {
  it('keeps valid fields and drops invalid or unknown ones', () => {
    expect(
      parseStyleOverrides({
        position: 40,
        highlightColor: '#ff0000',
        fontSize: -3,
        maxLines: 9,
        fontFamily: 'Comic Sans',
        bogus: true,
      }),
    ).toEqual({ position: 40, highlightColor: '#FF0000' })
    expect(parseStyleOverrides(null)).toEqual({})
    expect(parseStyleOverrides('x')).toEqual({})
  })

  it('allows clearing nullable colors', () => {
    expect(parseStyleOverrides({ highlightBoxColor: null })).toEqual({ highlightBoxColor: null })
  })

  it('merges overrides over the template style', () => {
    const style = resolveStyle(getTemplate('karaoke'), { uppercase: false, wordsPerPage: 3 })
    expect(style.uppercase).toBe(false)
    expect(style.wordsPerPage).toBe(3)
    expect(style.fontFamily).toBe('poppins')
    expect(Object.keys(style).sort()).toEqual([...STYLE_KEYS].sort())
  })
})
