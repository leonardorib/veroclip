import { defaultLayout, layoutProblems } from '@veroclip/core'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  beginGesture,
  endGesture,
  redo,
  undo,
  useEditor,
} from '../../src/renderer/src/editor/store'
import type { EditorData } from '../../src/shared/editor'

function data(): EditorData {
  // Sentences of 4 words at 1 word/s with a 1 s pause: 0–3.8, 5–8.8, 10–13.8, …
  const words = Array.from({ length: 40 }, (_, i) => {
    const sentence = Math.floor(i / 4)
    const k = i % 4
    const start = sentence * 5 + k
    return { text: k === 3 ? `w${i}.` : `w${i}`, start, end: start + 0.8 }
  })
  const ranges: [number, number][] = [[10, 28.8]]
  return {
    clip: {
      id: 'c1',
      ranges,
      title: 'T',
      score: 80,
      hook: '',
      reason: '',
      keywords: [],
      favorite: false,
      origin: 'ai',
    },
    rank: 1,
    clipIds: ['c1'],
    layout: defaultLayout(ranges),
    media: null,
    language: 'pt',
    words,
    shots: [15],
  }
}

beforeEach(() => {
  useEditor.getState().open('p1', 'c1', data())
})

describe('editor store', () => {
  it('opens a clip with sentences and an empty history', () => {
    const s = useEditor.getState()
    expect(s.sentences).toHaveLength(10)
    expect(s.doc?.ranges).toEqual([[10, 28.8]])
    expect(useEditor.temporal.getState().pastStates).toHaveLength(0)
  })

  it('trims by sentence, keeps the layout valid, and undoes/redoes', () => {
    useEditor.getState().toggleSentence(3) // 15–18.8 (+ pause) becomes a cut
    let doc = useEditor.getState().doc!
    expect(doc.ranges).toEqual([
      [10, 15],
      [20, 28.8],
    ])
    expect(layoutProblems(doc.layout, doc.ranges)).toEqual([])
    useEditor.getState().toggleSentence(0) // before the clip: extends it
    doc = useEditor.getState().doc!
    expect(doc.ranges[0]![0]).toBe(0)
    expect(layoutProblems(doc.layout, doc.ranges)).toEqual([])
    undo()
    expect(useEditor.getState().doc!.ranges[0]![0]).toBe(10)
    undo()
    expect(useEditor.getState().doc!.ranges).toEqual([[10, 28.8]])
    redo()
    expect(useEditor.getState().doc!.ranges).toHaveLength(2)
  })

  it('does not record playhead or selection changes in history', () => {
    useEditor.getState().setPlayhead(12)
    useEditor.getState().setTool('trim')
    expect(useEditor.temporal.getState().pastStates).toHaveLength(0)
  })

  it('splits at the playhead and snaps boundaries to camera cuts', () => {
    useEditor.getState().setPlayhead(20)
    useEditor.getState().splitAtPlayhead()
    expect(useEditor.getState().doc!.layout.segments).toHaveLength(2)
    useEditor.getState().moveBoundary(0, 15.1)
    expect(useEditor.getState().doc!.layout.segments[0]!.end).toBe(15)
  })

  it('records a whole crop drag as one undo step', () => {
    const before = useEditor.getState().doc
    beginGesture()
    for (let i = 1; i <= 10; i++)
      useEditor.getState().setCrop(0, 0, { cx: 0.5 + i * 0.02, cy: 0.5 })
    endGesture(before)
    expect(useEditor.getState().doc!.layout.segments[0]!.crops[0]!.cx).toBeCloseTo(0.7)
    expect(useEditor.temporal.getState().pastStates).toHaveLength(1)
    undo()
    expect(useEditor.getState().doc!.layout.segments[0]!.crops[0]!.cx).toBe(0.5)
  })

  it('merges a selected segment into its neighbour', () => {
    useEditor.getState().setPlayhead(20)
    useEditor.getState().splitAtPlayhead()
    useEditor.getState().setPlayhead(21)
    expect(useEditor.getState().selectedSegment).toBe(1)
    useEditor.getState().mergeSegment(1)
    const doc = useEditor.getState().doc!
    expect(doc.layout.segments).toHaveLength(1)
    expect(layoutProblems(doc.layout, doc.ranges)).toEqual([])
    expect(useEditor.getState().selectedSegment).toBe(0)
    undo()
    expect(useEditor.getState().doc!.layout.segments).toHaveLength(2)
  })

  it('takes a re-planned automatic layout, keeping edited segments, as one undo step', () => {
    // An automatic segment, then one the user edited.
    const d = data()
    d.layout = {
      ...d.layout,
      segments: [
        { start: 10, end: 20, layout: 'single', crops: [{ cx: 0.5, cy: 0.5 }], source: 'auto' },
        { start: 20, end: 28.8, layout: 'single', crops: [{ cx: 0.7, cy: 0.5 }], source: 'user' },
      ],
    }
    useEditor.getState().open('p1', 'c1', d)
    const s = useEditor.getState()
    const before = useEditor.temporal.getState().pastStates.length
    expect(useEditor.getState().doc!.layout.focus).toBe('speaker')
    s.setReplanning({ focus: 'everyone', allowed: ['single', 'split'] })
    expect(useEditor.getState().replanning?.focus).toBe('everyone')
    s.applyAutoLayout({
      aspect: '9:16',
      focus: 'everyone',
      allowed: ['single', 'split'],
      segments: [
        {
          start: 10,
          end: 28.8,
          layout: 'split',
          crops: [
            { cx: 0.3, cy: 0.4 },
            { cx: 0.7, cy: 0.4 },
          ],
          source: 'auto',
        },
      ],
    })
    s.setReplanning(null)
    expect(useEditor.getState().replanFailed).toBeNull()
    const doc = useEditor.getState().doc!
    expect(doc.layout.focus).toBe('everyone')
    expect(doc.layout.allowed).toEqual(['single', 'split'])
    expect(doc.layout.segments.map((g) => [g.start, g.end, g.layout, g.source])).toEqual([
      [10, 20, 'split', 'auto'],
      [20, 28.8, 'single', 'user'],
    ])
    expect(doc.layout.segments[1]!.crops[0]!.cx).toBe(0.7)
    expect(layoutProblems(doc.layout, doc.ranges)).toEqual([])
    expect(useEditor.getState().replanning).toBeNull()
    expect(useEditor.temporal.getState().pastStates.length).toBe(before + 1)
    undo()
    const back = useEditor.getState().doc!.layout
    expect(back.focus).toBe('speaker')
    expect(back.allowed).toEqual(['single', 'split', 'fit'])
    expect(back.segments.map((g) => g.source)).toEqual(['auto', 'user'])
  })

  it('keeps why a re-plan failed, until the next re-plan starts', () => {
    useEditor.getState().open('p1', 'c1', data())
    const s = useEditor.getState()
    const before = s.doc!.layout
    const other = before.focus === 'speaker' ? 'everyone' : 'speaker'
    s.setReplanning({ focus: other, allowed: before.allowed })
    s.setReplanning(null, 'speakerNeedsGraphics')
    expect(useEditor.getState().replanFailed).toBe('speakerNeedsGraphics')
    // Nothing changed: the document keeps its focus, so the toggle shows it again.
    expect(useEditor.getState().doc!.layout).toEqual(before)
    s.setReplanning({ focus: other, allowed: before.allowed })
    expect(useEditor.getState().replanFailed).toBeNull()
  })
})
