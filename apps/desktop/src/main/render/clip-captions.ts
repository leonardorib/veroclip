/**
 * A clip's captions as the export burns them in. The export and the Clips screen's card
 * previews both use these, so a card shows the captions the exported file will have.
 * Pure (no Electron imports), so it's unit-tested directly.
 */
import { DEFAULT_TEMPLATE_ID, getTemplate, layoutCaptions, layoutToAss } from '@veroclip/captions'
import {
  type AspectId,
  type CaptionSettings,
  type Clip,
  normalizeRanges,
  OUTPUT_SIZES,
  type Word,
} from '@veroclip/core'

/** The clip's settings; a clip never opened in the editor gets the default template, on. */
export function clipCaptionSettings(
  clip: Pick<Clip, 'captions'>,
  defaultTemplateId: string = DEFAULT_TEMPLATE_ID,
): CaptionSettings {
  return clip.captions ?? { enabled: true, templateId: defaultTemplateId, style: {}, textEdits: {} }
}

export interface CardCaptions {
  /** The ASS file, on the output timeline, at the format's full size (the overlay scales it). */
  ass: string
  /** When the first caption appears, output seconds (a card that hasn't played shows it). */
  firstStart: number
}

/** A card preview's captions; null when the clip has them off or has no words. */
export function cardCaptions(
  clip: Pick<Clip, 'captions' | 'ranges' | 'keywords'>,
  words: readonly Word[],
  aspect: AspectId,
): CardCaptions | null {
  const settings = clipCaptionSettings(clip)
  if (!settings.enabled) return null
  const template = getTemplate(settings.templateId)
  const layout = layoutCaptions({
    template,
    style: settings.style,
    words,
    ranges: normalizeRanges(clip.ranges),
    output: OUTPUT_SIZES[aspect],
    keywords: clip.keywords,
    textEdits: settings.textEdits,
  })
  const first = layout.pages[0]
  if (!first) return null
  return { ass: layoutToAss(layout, { template }), firstStart: first.start }
}
