/**
 * Caption text edits (design.md "Captions panel → Text"). Edits are stored in
 * `CaptionSettings.textEdits`, keyed by the word's index in the FULL transcript, and keep
 * the word's timing. The editor only has a window of the transcript (`EditorData.words`),
 * which starts at `offset` in the full one.
 */
import type { Word } from '@veroclip/core'

/** Full-transcript edits → edits keyed by index in the editor's window of words. */
export function localTextEdits(
  edits: Readonly<Record<string, string>>,
  offset: number,
  count: number,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, text] of Object.entries(edits)) {
    const i = Number(key) - offset
    if (Number.isInteger(i) && i >= 0 && i < count) out[String(i)] = text
  }
  return out
}

/**
 * Sets (or clears) the edit of the window's word `local`. Typing the original text back
 * removes the edit; an empty text hides the word (the caption generator skips it).
 */
export function withTextEdit(
  edits: Readonly<Record<string, string>>,
  words: readonly Word[],
  offset: number,
  local: number,
  text: string,
): Record<string, string> {
  const key = String(local + offset)
  const next = { ...edits }
  const original = words[local]?.text.trim() ?? ''
  const value = text.replace(/\s+/g, ' ').trim()
  if (value === original) delete next[key]
  else next[key] = value
  return next
}

/** The text shown for the window's word `local` (its edit, or the transcript's text). */
export function wordText(
  edits: Readonly<Record<string, string>>,
  words: readonly Word[],
  offset: number,
  local: number,
): string {
  const key = String(local + offset)
  return Object.hasOwn(edits, key) ? edits[key]! : (words[local]?.text.trim() ?? '')
}
