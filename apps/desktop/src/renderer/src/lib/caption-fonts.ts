/**
 * The bundled caption fonts as CSS fonts, for the Presets tab's static tiles (D-013):
 * each face is registered under the family name libass uses ("Poppins ExtraBold"), so
 * a tile styled from a template uses the same font file as the burned-in captions.
 */
import { FONT_FACES } from '@veroclip/captions'
import { captionFontUrls } from './caption-assets'

const fontModules = import.meta.glob<string>('@caption-fonts/*.ttf', {
  query: '?url',
  import: 'default',
  eager: true,
})

let loading: Promise<void> | null = null

/** Registers every caption face once; resolves when they're loaded (or failed to). */
export function loadCaptionFonts(): Promise<void> {
  if (!loading) {
    const urls = captionFontUrls(fontModules)
    loading = Promise.all(
      FONT_FACES.map(async (face, i) => {
        const font = new FontFace(face.family, `url("${urls[i]}")`)
        document.fonts.add(font)
        await font.load()
      }),
    ).then(
      () => undefined,
      () => undefined,
    )
  }
  return loading
}
