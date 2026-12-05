/** Pure helpers for the caption preview (caption-renderer.ts), kept apart so they can be unit-tested. */
import { FONT_FACES } from '@veroclip/captions'

/**
 * The URL of every bundled caption face, in FONT_FACES order, from an
 * `import.meta.glob` of the fonts folder. Throws if a face is missing.
 */
export function captionFontUrls(modules: Record<string, string>): string[] {
  return FONT_FACES.map((face) => {
    const key = Object.keys(modules).find((k) => k.endsWith(`/${face.file}`))
    if (!key) throw new Error(`caption font not bundled: ${face.file}`)
    return modules[key]!
  })
}

/** Used when the ASS asks for a font we don't bundle (it never should). */
export const CAPTION_DEFAULT_FONT = FONT_FACES.find((f) => f.id === 'poppins-800')!.family

export interface ScriptSize {
  width: number
  height: number
}

/** The script resolution (PlayResX/Y) of an ASS file. Our generator always writes it. */
export function assPlayRes(ass: string): ScriptSize {
  const w = /^PlayResX:\s*(\d+)/m.exec(ass)
  const h = /^PlayResY:\s*(\d+)/m.exec(ass)
  return { width: w ? Number(w[1]) : 1080, height: h ? Number(h[1]) : 1920 }
}
