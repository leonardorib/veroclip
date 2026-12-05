/**
 * The bundled caption fonts (D-013). The files live in `packages/captions/fonts/`, listed
 * in `fonts/manifest.json`; a test keeps this registry and the manifest in sync. The app
 * passes that folder to libass (ffmpeg's `fontsdir`) and to JASSUB, so captions never
 * depend on system fonts.
 */
import { FONT_METRICS } from './font-metrics.gen'
import type { FontMetrics } from './font-types'

export const FONT_FAMILY_IDS = ['poppins', 'anton', 'archivo-black', 'bebas-neue'] as const
export type FontFamilyId = (typeof FONT_FAMILY_IDS)[number]

/** One static font file. */
export interface FontFace {
  /** Stable id, also the key into the metrics table. */
  id: string
  familyId: FontFamilyId
  /** The family name libass matches (the font's name ID 1). */
  family: string
  weight: number
  /** File name inside the fonts folder. */
  file: string
}

export const FONT_FACES: readonly FontFace[] = [
  {
    id: 'poppins-600',
    familyId: 'poppins',
    family: 'Poppins SemiBold',
    weight: 600,
    file: 'Poppins-SemiBold.ttf',
  },
  {
    id: 'poppins-800',
    familyId: 'poppins',
    family: 'Poppins ExtraBold',
    weight: 800,
    file: 'Poppins-ExtraBold.ttf',
  },
  {
    id: 'poppins-900',
    familyId: 'poppins',
    family: 'Poppins Black',
    weight: 900,
    file: 'Poppins-Black.ttf',
  },
  { id: 'anton-400', familyId: 'anton', family: 'Anton', weight: 400, file: 'Anton-Regular.ttf' },
  {
    id: 'archivo-black-400',
    familyId: 'archivo-black',
    family: 'Archivo Black',
    weight: 400,
    file: 'ArchivoBlack-Regular.ttf',
  },
  {
    id: 'bebas-neue-400',
    familyId: 'bebas-neue',
    family: 'Bebas Neue',
    weight: 400,
    file: 'BebasNeue-Regular.ttf',
  },
]

/** For the Style tab's font picker. Font names are proper names, so they aren't translated. */
export interface FontFamilyInfo {
  id: FontFamilyId
  /** Display name. */
  name: string
  /** Weights available for this family, ascending. */
  weights: number[]
}

const FAMILY_NAMES: Record<FontFamilyId, string> = {
  poppins: 'Poppins',
  anton: 'Anton',
  'archivo-black': 'Archivo Black',
  'bebas-neue': 'Bebas Neue',
}

export const FONT_FAMILIES: readonly FontFamilyInfo[] = FONT_FAMILY_IDS.map((id) => ({
  id,
  name: FAMILY_NAMES[id],
  weights: FONT_FACES.filter((f) => f.familyId === id)
    .map((f) => f.weight)
    .sort((a, b) => a - b),
}))

/**
 * The bundled face for a family and weight: the exact weight when bundled, otherwise the
 * nearest one (ties go to the heavier face, since captions favor bold).
 */
export function resolveFontFace(familyId: FontFamilyId, weight: number): FontFace {
  const faces = FONT_FACES.filter((f) => f.familyId === familyId)
  let best = faces[0]
  if (!best) throw new Error(`unknown font family: ${familyId}`)
  for (const f of faces) {
    const d = Math.abs(f.weight - weight)
    const bd = Math.abs(best.weight - weight)
    if (d < bd || (d === bd && f.weight > best.weight)) best = f
  }
  return best
}

export function fontMetrics(faceId: string): FontMetrics {
  const m = FONT_METRICS[faceId]
  if (!m) throw new Error(`no metrics for font face: ${faceId}`)
  return m
}
