import { generateAss, getTemplate } from '@veroclip/captions'
import { OUTPUT_SIZES, type Word } from '@veroclip/core'
import { describe, expect, it } from 'vitest'
import { cardCaptions, clipCaptionSettings } from '../../src/main/render/clip-captions'

// A clip from 10 s to 14 s; its first word starts 0.15 s in, like the clip finder's clips.
const words: Word[] = [
  { text: 'before', start: 9.2, end: 9.8 },
  { text: 'Hello', start: 10.15, end: 10.6 },
  { text: 'there,', start: 10.6, end: 11.1 },
  { text: 'friend.', start: 11.2, end: 12 },
  { text: 'after', start: 14.5, end: 15 },
]
const clip = { ranges: [[10, 14]] as [number, number][], keywords: ['friend'] }

describe('clip captions (export and card previews)', () => {
  it('gives a clip never opened in the editor the default template, on', () => {
    expect(clipCaptionSettings({})).toEqual({
      enabled: true,
      templateId: 'karaoke',
      style: {},
      textEdits: {},
    })
    const own = { enabled: false, templateId: 'clean', style: {}, textEdits: {} }
    expect(clipCaptionSettings({ captions: own })).toBe(own)
  })

  it('gives a card the ASS the export burns in, and when its first caption shows', () => {
    const settings = { enabled: true, templateId: 'pop', style: { position: 40 }, textEdits: {} }
    const card = cardCaptions({ ...clip, captions: settings }, words, '1:1')!
    expect(card.ass).toBe(
      generateAss({
        template: getTemplate('pop'),
        style: settings.style,
        words,
        ranges: clip.ranges,
        output: OUTPUT_SIZES['1:1'],
        keywords: clip.keywords,
        textEdits: settings.textEdits,
      }),
    )
    expect(card.ass).toContain('PlayResY: 1080')
    expect(card.firstStart).toBeCloseTo(0.15, 5)
  })

  it('has none when the clip has captions off or no words', () => {
    const off = { enabled: false, templateId: 'karaoke', style: {}, textEdits: {} }
    expect(cardCaptions({ ...clip, captions: off }, words, '9:16')).toBeNull()
    expect(cardCaptions(clip, [], '9:16')).toBeNull()
  })
})
