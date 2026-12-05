import type { Range, Word } from '@veroclip/core'

export const w = (text: string, start: number, end: number): Word => ({ text, start, end })

/**
 * A short Portuguese excerpt. Source times start at 100 s; the clip keeps [100, 104.2]
 * and [105, 109], so "cortado" (104.4–104.9) falls inside the cut.
 */
export const WORDS: Word[] = [
  w('Então,', 100.0, 100.35),
  w('a', 100.4, 100.5),
  w('inteligência', 100.55, 101.2),
  w('artificial', 101.25, 101.85),
  w('vai', 101.9, 102.1),
  w('mudar', 102.15, 102.5),
  w('tudo.', 102.55, 103.0),
  w('Quem', 103.3, 103.5),
  w('aprende', 103.55, 103.95),
  w('rápido', 104.0, 104.35),
  w('cortado', 104.4, 104.9),
  w('ganha', 105.0, 105.3),
  w('vantagem', 105.35, 105.9),
  w('no', 106.0, 106.1),
  w('mercado', 106.15, 106.6),
  w('de', 106.65, 106.75),
  w('trabalho,', 106.8, 107.3),
  w('sem', 107.4, 107.6),
  w('dúvida', 107.65, 108.1),
  w('nenhuma.', 108.15, 108.8),
]

export const RANGES: Range[] = [
  [100, 104.2],
  [105, 109],
]

export const PORTRAIT = { width: 1080, height: 1920 }
