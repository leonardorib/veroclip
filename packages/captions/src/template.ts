/**
 * Caption templates as data (D-013). Nothing here is ASS-specific: the ASS writer is one
 * renderer of this format, and a canvas renderer could use the same templates later.
 *
 * Every size is in pixels against a 1080×1920 reference frame and scales with the output
 * width (a 720×1280 export draws everything at 2/3 size). Positions are percentages of
 * the frame, so they hold across formats (9:16, 1:1, 4:5).
 */
import { z } from 'zod'
import { FONT_FAMILY_IDS } from './fonts'

/** The width every template size is defined against. */
export const REFERENCE_WIDTH = 1080
export const REFERENCE_HEIGHT = 1920

/** `#RRGGBB` or `#RRGGBBAA` (alpha 00 = transparent, FF = opaque). Stored uppercase. */
export const ColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/, 'expected #RRGGBB or #RRGGBBAA')
  .transform((s) => s.toUpperCase())
export type Color = z.infer<typeof ColorSchema>

/**
 * Everything the Captions panel's Style tab edits. A template is a full style plus its
 * animation; a clip stores only the fields the user changed ({@link StyleOverrides}).
 */
export const CaptionStyleSchema = z.object({
  fontFamily: z.enum(FONT_FAMILY_IDS),
  /** CSS-like weight; the nearest bundled weight is used. */
  fontWeight: z.number().int().min(100).max(900),
  /** Font size in reference pixels (CSS `font-size`, i.e. the em). */
  fontSize: z.number().min(20).max(300),
  uppercase: z.boolean(),

  /** Fill of words that aren't being spoken. */
  textColor: ColorSchema,
  /** Fill of the word being spoken; `null` keeps the normal fill. */
  highlightColor: ColorSchema.nullable(),
  /** Rounded box behind the word being spoken; `null` for none. */
  highlightBoxColor: ColorSchema.nullable(),
  /** Fill of the clip's keywords (from clip finding); `null` to not mark them. */
  keywordColor: ColorSchema.nullable(),

  outlineColor: ColorSchema,
  outlineWidth: z.number().min(0).max(24),
  shadowColor: ColorSchema,
  /** Shadow offset (down and right), reference pixels. */
  shadowDepth: z.number().min(0).max(24),
  /** Rounded box behind each line; `null` for none. */
  backgroundColor: ColorSchema.nullable(),
  /** Padding around words inside the highlight box and the line background. */
  boxPadding: z.number().min(0).max(60),
  boxRadius: z.number().min(0).max(60),

  /** Vertical position of the caption block's center, % of the frame height from the top. */
  position: z.number().min(0).max(100),
  /**
   * Horizontal position of the caption block's center, % of the frame width from the
   * left. The block stays inside the side margins, so a wide page moves less.
   */
  positionX: z.number().min(0).max(100),
  maxLines: z.number().int().min(1).max(3),
  maxCharsPerLine: z.number().int().min(4).max(60),
  /** Words visible at once (at most). 1 = one word at a time. */
  wordsPerPage: z.number().int().min(1).max(12),
  /** Left and right margin, reference pixels. */
  marginX: z.number().min(0).max(300),
  /** Distance between baselines, as a multiple of the font size. */
  lineSpacing: z.number().min(0.8).max(2),
})
export type CaptionStyle = z.infer<typeof CaptionStyleSchema>

export const STYLE_KEYS = Object.keys(CaptionStyleSchema.shape) as (keyof CaptionStyle)[]

export const StyleOverridesSchema = CaptionStyleSchema.partial()
export type StyleOverrides = z.infer<typeof StyleOverridesSchema>

/** "Pop": the active word scales up quickly, then settles a little above normal size. */
export const PopEffectSchema = z.object({
  peakScale: z.number().min(1).max(2),
  restScale: z.number().min(1).max(2),
  /** Time to reach the peak, ms. */
  riseMs: z.number().int().min(0).max(1000),
  /** Time from the peak to the rest scale, ms. */
  settleMs: z.number().int().min(0).max(1000),
})
export type PopEffect = z.infer<typeof PopEffectSchema>

/** How words are grouped into pages (what's on screen at once). Not exposed in the Style tab. */
export const PagingSchema = z.object({
  /** A silence at least this long (output seconds) always starts a new page. */
  pauseBreak: z.number().min(0.1).max(5),
  /** A sentence end always starts a new page. */
  breakAtSentenceEnd: z.boolean(),
  /** How long a page stays after its last word when nothing follows right away, seconds. */
  linger: z.number().min(0).max(3),
})
export type Paging = z.infer<typeof PagingSchema>

export const CaptionTemplateSchema = z.object({
  /** Stable id, stored in clips (`CaptionSettings.templateId`). Never rename. */
  id: z.string().regex(/^[a-z0-9-]+$/),
  /** i18n key of the display name (strings live in packages/i18n). */
  nameKey: z.string().min(1),
  style: CaptionStyleSchema,
  pop: PopEffectSchema.nullable(),
  paging: PagingSchema,
})
export type CaptionTemplate = z.infer<typeof CaptionTemplateSchema>

/**
 * Reads stored overrides leniently: each field is validated on its own and invalid or
 * unknown fields are dropped, so an old or hand-edited project never breaks captions.
 */
export function parseStyleOverrides(raw: unknown): StyleOverrides {
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, unknown> = {}
  const shape = CaptionStyleSchema.shape
  for (const key of STYLE_KEYS) {
    if (!Object.hasOwn(raw, key)) continue
    const parsed = shape[key].safeParse((raw as Record<string, unknown>)[key])
    if (parsed.success) out[key] = parsed.data
  }
  return out as StyleOverrides
}

/** The template's style with the overrides applied. */
export function resolveStyle(template: CaptionTemplate, overrides?: unknown): CaptionStyle {
  return { ...template.style, ...parseStyleOverrides(overrides) }
}
