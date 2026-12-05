import { FONT_FACES, generateAss, getTemplate } from '@veroclip/captions'
import { describe, expect, it } from 'vitest'
import { assPlayRes, CAPTION_DEFAULT_FONT, captionFontUrls } from './caption-assets'

describe('caption preview assets', () => {
  it('finds a URL for every bundled face, and fails loudly when one is missing', () => {
    // As import.meta.glob('@caption-fonts/*.ttf') returns them, plus a stray file.
    const modules: Record<string, string> = { '@caption-fonts/Other.ttf': '/assets/Other.ttf' }
    for (const f of [...FONT_FACES].reverse()) {
      modules[`@caption-fonts/${f.file}`] = `/assets/${f.file}`
    }
    expect(captionFontUrls(modules)).toEqual(FONT_FACES.map((f) => `/assets/${f.file}`))
    const { [`@caption-fonts/${FONT_FACES[0]!.file}`]: _, ...missing } = modules
    expect(() => captionFontUrls(missing)).toThrow(FONT_FACES[0]!.file)
  })

  it('uses a bundled face as the default font', () => {
    expect(FONT_FACES.map((f) => f.family)).toContain(CAPTION_DEFAULT_FONT)
  })

  it('reads the script size from generated captions', () => {
    const ass = generateAss({
      template: getTemplate('pop'),
      words: [{ text: 'hello', start: 0, end: 0.5 }],
      ranges: [[0, 1]],
      output: { width: 720, height: 1280 },
    })
    expect(assPlayRes(ass)).toEqual({ width: 720, height: 1280 })
    expect(assPlayRes('[Script Info]\n')).toEqual({ width: 1080, height: 1920 })
  })
})
