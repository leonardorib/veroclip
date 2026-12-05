/**
 * Captions (D-013): templates as data, word timing on the output timeline, layout, and
 * the ASS writer used for both the export (libass in ffmpeg) and the preview (JASSUB).
 * Platform-neutral: no Node, Electron or DOM APIs.
 */
export * from './ass'
export type { FontMetrics } from './font-types'
export * from './fonts'
export * from './layout'
export * from './measure'
export * from './template'
export * from './templates'
export * from './timing'
