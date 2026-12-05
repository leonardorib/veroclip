import { describe, expect, it } from 'vitest'
import { localTextEdits, withTextEdit, wordText } from '../../src/renderer/src/editor/caption-text'

const words = [
  { text: 'Hello', start: 0, end: 0.5 },
  { text: 'world.', start: 0.5, end: 1 },
  { text: 'Again', start: 2, end: 2.5 },
]

describe('caption text edits', () => {
  it('maps full-transcript keys to the editor window', () => {
    expect(localTextEdits({ '100': 'a', '102': 'c', '99': 'x', '103': 'y' }, 100, 3)).toEqual({
      '0': 'a',
      '2': 'c',
    })
  })
  it('stores edits by full index and drops edits equal to the original', () => {
    let edits = withTextEdit({}, words, 100, 1, '  planet. ')
    expect(edits).toEqual({ '101': 'planet.' })
    expect(wordText(edits, words, 100, 1)).toBe('planet.')
    edits = withTextEdit(edits, words, 100, 1, 'world.')
    expect(edits).toEqual({})
    expect(wordText(edits, words, 100, 1)).toBe('world.')
  })
  it('keeps an empty edit (it hides the word)', () => {
    expect(withTextEdit({}, words, 0, 0, '')).toEqual({ '0': '' })
    expect(wordText({ '0': '' }, words, 0, 0)).toBe('')
  })
})
