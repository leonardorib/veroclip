/**
 * The editor's state (M5b): zustand + zundo (D-019). Only the document — the clip's
 * kept ranges, title, layout and captions — is in the undo history; the playhead,
 * selection and active tool are not. Every edit goes through the pure operations in
 * @veroclip/core, so the document stays plain immutable data.
 */
import type { EditorData } from '@shared/editor'
import {
  applyToShot,
  type CaptionSettings,
  type ClipLayout,
  type CropCenter,
  type Focus,
  fitSegmentsToRanges,
  type LayoutKind,
  mergeLayouts,
  mergeSegment,
  moveBoundary,
  type Range,
  resetSegment,
  type Sentence,
  segmentIndexAt,
  setSegmentCrop,
  setSegmentLayout,
  splitSegmentAt,
  splitSentences,
  toggleSentence,
} from '@veroclip/core'
import { temporal } from 'zundo'
import { create } from 'zustand'

export type Tool = 'trim' | 'reframe' | 'captions'

export interface EditorDoc {
  ranges: Range[]
  title: string
  layout: ClipLayout
  captions: CaptionSettings | null
}

/** Why a re-plan failed: Speaker framing without WebGL has its own message (D-026). */
export type ReplanFailure = 'generic' | 'speakerNeedsGraphics' | 'faceAnalysisTooSlow'

export interface EditorState {
  projectId: string | null
  clipId: string | null
  data: EditorData | null
  /** Sentences of the transcript window (stable for the session). */
  sentences: Sentence[]
  doc: EditorDoc | null
  /** The automatic layout, for "Reset to auto". */
  autoLayout: ClipLayout | null
  /** Playhead in SOURCE seconds (all stored times are source times, D-023). */
  playhead: number
  selectedSegment: number
  tool: Tool
  /** Bumps on every document change; the autosaver watches it. */
  revision: number
  /**
   * The Focus and allowed layouts being re-planned (D-026), shown in the Reframe panel
   * until the new automatic layout arrives. Not part of the document.
   */
  replanning: { focus: Focus; allowed: LayoutKind[] } | null
  /** The last re-plan failed, and why; the document is unchanged. */
  replanFailed: ReplanFailure | null

  open(projectId: string, clipId: string, data: EditorData): void
  close(): void
  setTool(tool: Tool): void
  setPlayhead(t: number): void
  selectSegment(i: number): void
  toggleSentence(i: number): void
  setTitle(title: string): void
  setAspect(aspect: ClipLayout['aspect']): void
  setReplanning(replanning: EditorState['replanning'], failed?: ReplanFailure): void
  /**
   * Takes a fresh automatic layout (new Focus or allowed layouts): the user's segments
   * stay, the automatic ones are replaced. One undo step.
   */
  applyAutoLayout(auto: ClipLayout): void
  splitAtPlayhead(): void
  moveBoundary(i: number, t: number): void
  /** Removes segment `i` by merging it into its neighbour (Delete on a selected segment). */
  mergeSegment(i: number): void
  setSegmentLayout(i: number, kind: LayoutKind): void
  setCrop(i: number, cropIndex: number, crop: CropCenter): void
  applyToShot(i: number): void
  resetSegment(i: number): void
  setCaptions(patch: Partial<CaptionSettings>): void
}

const DEFAULT_CAPTIONS: CaptionSettings = {
  enabled: true,
  templateId: 'karaoke',
  style: {},
  textEdits: {},
}

export const useEditor = create<EditorState>()(
  temporal(
    (set, get) => {
      const edit = (fn: (doc: EditorDoc) => EditorDoc) => {
        const doc = get().doc
        if (!doc) return
        const next = fn(doc)
        if (next === doc) return
        set((s) => ({ doc: next, revision: s.revision + 1 }))
      }
      const editLayout = (fn: (layout: ClipLayout) => ClipLayout) =>
        edit((doc) => {
          const layout = fn(doc.layout)
          return layout === doc.layout ? doc : { ...doc, layout }
        })
      return {
        projectId: null,
        clipId: null,
        data: null,
        sentences: [],
        doc: null,
        autoLayout: null,
        playhead: 0,
        selectedSegment: 0,
        tool: 'reframe',
        revision: 0,
        replanning: null,
        replanFailed: null,

        open(projectId, clipId, data) {
          set({
            projectId,
            clipId,
            data,
            sentences: splitSentences(data.words),
            doc: {
              ranges: data.clip.ranges.map(([s, e]) => [s, e] as Range),
              title: data.clip.title,
              layout: data.layout,
              captions: data.clip.captions ?? DEFAULT_CAPTIONS,
            },
            autoLayout: data.layout,
            playhead: data.clip.ranges[0]?.[0] ?? 0,
            selectedSegment: 0,
            revision: 0,
            replanning: null,
            replanFailed: null,
          })
          useEditor.temporal.getState().clear()
        },
        close() {
          set({
            projectId: null,
            clipId: null,
            data: null,
            doc: null,
            sentences: [],
            autoLayout: null,
            replanning: null,
            replanFailed: null,
          })
          useEditor.temporal.getState().clear()
        },
        setTool: (tool) => set({ tool }),
        setPlayhead(t) {
          const doc = get().doc
          set({ playhead: t, ...(doc ? { selectedSegment: segmentIndexAt(doc.layout, t) } : {}) })
        },
        selectSegment(i) {
          const seg = get().doc?.layout.segments[i]
          if (seg) set({ selectedSegment: i, playhead: seg.start })
        },
        toggleSentence(i) {
          edit((doc) => {
            const ranges = toggleSentence(doc.ranges, get().sentences, i)
            return { ...doc, ranges, layout: fitSegmentsToRanges(doc.layout, ranges) }
          })
        },
        setTitle: (title) => edit((doc) => ({ ...doc, title })),
        setAspect: (aspect) => editLayout((l) => ({ ...l, aspect })),
        setReplanning: (replanning, failed) => set({ replanning, replanFailed: failed ?? null }),
        applyAutoLayout(auto) {
          edit((doc) => ({
            ...doc,
            layout: fitSegmentsToRanges(mergeLayouts(doc.layout, auto, doc.ranges), doc.ranges),
          }))
          set({ autoLayout: auto })
        },
        splitAtPlayhead: () => editLayout((l) => splitSegmentAt(l, get().playhead)),
        moveBoundary: (i, t) => {
          const snaps = [
            ...(get().data?.shots ?? []),
            ...get().sentences.flatMap((s) => [s.start, s.end]),
          ]
          editLayout((l) => moveBoundary(l, i, t, snaps))
        },
        mergeSegment: (i) => {
          editLayout((l) => mergeSegment(l, i))
          const doc = get().doc
          if (doc) set({ selectedSegment: segmentIndexAt(doc.layout, get().playhead) })
        },
        setSegmentLayout: (i, kind) => editLayout((l) => setSegmentLayout(l, i, kind)),
        setCrop: (i, cropIndex, crop) => editLayout((l) => setSegmentCrop(l, i, cropIndex, crop)),
        applyToShot: (i) => editLayout((l) => applyToShot(l, i)),
        resetSegment: (i) => {
          const auto = get().autoLayout
          if (auto) editLayout((l) => resetSegment(l, i, auto))
        },
        setCaptions: (patch) =>
          edit((doc) => ({
            ...doc,
            captions: { ...(doc.captions ?? DEFAULT_CAPTIONS), ...patch },
          })),
      }
    },
    {
      partialize: (s) => ({ doc: s.doc }),
      equality: (a, b) => a.doc === b.doc,
      limit: 200,
    },
  ),
)

/** Undo and redo also bump the revision so the autosaver writes the restored document. */
export function undo(): void {
  useEditor.temporal.getState().undo()
  useEditor.setState((s) => ({ revision: s.revision + 1 }))
}

export function redo(): void {
  useEditor.temporal.getState().redo()
  useEditor.setState((s) => ({ revision: s.revision + 1 }))
}

/** Crop dragging fires many updates; record one history entry per drag. */
export function beginGesture(): void {
  useEditor.temporal.getState().pause()
}

export function endGesture(before: EditorDoc | null): void {
  const t = useEditor.temporal.getState()
  t.resume()
  const now = useEditor.getState().doc
  if (before && now && before !== now) {
    // Push the pre-drag document as one undo step.
    useEditor.temporal.setState((s) => ({
      pastStates: [...s.pastStates, { doc: before }],
      futureStates: [],
    }))
  }
}
