/**
 * The built-in caption templates (PLAN.md §4 "Captions"). Ids are stored in clips, so
 * they never change; display names come from i18n (`nameKey`).
 *
 * None marks the clip's keywords: a second color next to the spoken word's read as noise
 * (owner, 2026-11-09). The Style tab can still turn it on.
 */
import { type CaptionTemplate, CaptionTemplateSchema } from './template'

const DEFAULT_PAGING = { pauseBreak: 0.6, breakAtSentenceEnd: true, linger: 0.5 }

const templates: CaptionTemplate[] = [
  {
    // Bold uppercase lines; the spoken word turns yellow.
    id: 'karaoke',
    nameKey: 'captions.templates.karaoke',
    style: {
      fontFamily: 'poppins',
      fontWeight: 800,
      fontSize: 74,
      uppercase: true,
      textColor: '#FFFFFF',
      highlightColor: '#FFE14D',
      highlightBoxColor: null,
      keywordColor: null,
      outlineColor: '#000000',
      outlineWidth: 7,
      shadowColor: '#00000099',
      shadowDepth: 4,
      backgroundColor: null,
      boxPadding: 14,
      boxRadius: 16,
      position: 70,
      positionX: 50,
      maxLines: 2,
      maxCharsPerLine: 18,
      wordsPerPage: 5,
      marginX: 70,
      lineSpacing: 1.18,
    },
    pop: null,
    paging: DEFAULT_PAGING,
  },
  {
    // A few heavy words at a time; the spoken word turns green and pops.
    id: 'pop',
    nameKey: 'captions.templates.pop',
    style: {
      fontFamily: 'archivo-black',
      fontWeight: 400,
      fontSize: 76,
      uppercase: true,
      textColor: '#FFFFFF',
      highlightColor: '#3EF0A0',
      highlightBoxColor: null,
      keywordColor: null,
      outlineColor: '#000000',
      outlineWidth: 8,
      shadowColor: '#000000AA',
      shadowDepth: 5,
      backgroundColor: null,
      boxPadding: 14,
      boxRadius: 16,
      position: 68,
      positionX: 50,
      maxLines: 2,
      maxCharsPerLine: 16,
      wordsPerPage: 3,
      marginX: 80,
      lineSpacing: 1.25,
    },
    pop: { peakScale: 1.18, restScale: 1.08, riseMs: 80, settleMs: 140 },
    paging: { ...DEFAULT_PAGING, pauseBreak: 0.5 },
  },
  {
    // One big word at a time, popping in.
    id: 'one-word',
    nameKey: 'captions.templates.oneWord',
    style: {
      fontFamily: 'anton',
      fontWeight: 400,
      fontSize: 150,
      uppercase: true,
      textColor: '#FFFFFF',
      highlightColor: null,
      highlightBoxColor: null,
      keywordColor: null,
      outlineColor: '#000000',
      outlineWidth: 10,
      shadowColor: '#000000AA',
      shadowDepth: 6,
      backgroundColor: null,
      boxPadding: 14,
      boxRadius: 16,
      position: 64,
      positionX: 50,
      maxLines: 1,
      maxCharsPerLine: 16,
      wordsPerPage: 1,
      marginX: 60,
      lineSpacing: 1.1,
    },
    pop: { peakScale: 1.12, restScale: 1, riseMs: 70, settleMs: 110 },
    paging: { pauseBreak: 0.6, breakAtSentenceEnd: true, linger: 0.3 },
  },
  {
    // White uppercase lines; a rounded colored box sits behind the spoken word.
    id: 'boxed',
    nameKey: 'captions.templates.boxed',
    style: {
      fontFamily: 'poppins',
      fontWeight: 800,
      fontSize: 70,
      uppercase: true,
      textColor: '#FFFFFF',
      highlightColor: null,
      highlightBoxColor: '#8B5CF6',
      keywordColor: null,
      outlineColor: '#000000',
      outlineWidth: 6,
      shadowColor: '#00000080',
      shadowDepth: 3,
      backgroundColor: null,
      boxPadding: 14,
      boxRadius: 14,
      position: 70,
      positionX: 50,
      maxLines: 2,
      maxCharsPerLine: 18,
      wordsPerPage: 5,
      marginX: 70,
      lineSpacing: 1.3,
    },
    pop: null,
    paging: DEFAULT_PAGING,
  },
  {
    // Sentence-case lines on a soft dark background, no animation: reads like subtitles.
    id: 'clean',
    nameKey: 'captions.templates.clean',
    style: {
      fontFamily: 'poppins',
      fontWeight: 600,
      fontSize: 60,
      uppercase: false,
      textColor: '#FFFFFF',
      highlightColor: null,
      highlightBoxColor: null,
      keywordColor: null,
      outlineColor: '#000000',
      outlineWidth: 0,
      shadowColor: '#00000000',
      shadowDepth: 0,
      backgroundColor: '#000000B3',
      boxPadding: 16,
      boxRadius: 14,
      position: 76,
      positionX: 50,
      maxLines: 2,
      maxCharsPerLine: 28,
      wordsPerPage: 12,
      marginX: 80,
      lineSpacing: 1.45,
    },
    pop: null,
    paging: { pauseBreak: 0.8, breakAtSentenceEnd: true, linger: 0.6 },
  },
]

/** The built-in templates, in the order the Presets tab shows them. */
export const TEMPLATES: readonly CaptionTemplate[] = templates.map((t) =>
  CaptionTemplateSchema.parse(t),
)

export const DEFAULT_TEMPLATE_ID = 'karaoke'

/** A template by id; unknown ids fall back to the default template. */
export function getTemplate(id: string | undefined): CaptionTemplate {
  return TEMPLATES.find((t) => t.id === id) ?? TEMPLATES.find((t) => t.id === DEFAULT_TEMPLATE_ID)!
}
