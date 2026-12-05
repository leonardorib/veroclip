/**
 * Autosave for the editor: every document change is written to the project
 * (`clips:update` for the title, kept ranges and captions; `clips:setLayout` for the
 * layout) 400 ms after the last change, and right away when leaving the editor,
 * switching clips or exporting. A failed save keeps the edit pending and is retried
 * with the next change, so an edit is never dropped.
 *
 * Both calls go out back to back without waiting: the main process applies a
 * project's writes in the order they arrive (storage/clip-edits.ts), so the layout is
 * always checked against the ranges saved just before it.
 */
import type { ClipPatch } from '@shared/editor'
import { create } from 'zustand'
import { type EditorDoc, useEditor } from './store'

export type SaveStatus = 'saved' | 'pending' | 'saving' | 'error'

export const useSaveStatus = create<{ status: SaveStatus; error: unknown }>(() => ({
  status: 'saved',
  error: null,
}))

const DEBOUNCE_MS = 400
const RETRY_MS = 3000

interface Target {
  projectId: string
  clipId: string
}

export interface SaveCalls {
  update(target: Target, patch: ClipPatch): Promise<unknown>
  setLayout(target: Target, layout: EditorDoc['layout']): Promise<unknown>
}

/** What changed between the saved document and the current one. */
export function diffDoc(
  saved: EditorDoc,
  doc: EditorDoc,
): { patch: ClipPatch | null; layout: boolean } {
  const patch: ClipPatch = {}
  if (doc.title !== saved.title) patch.title = doc.title
  if (doc.ranges !== saved.ranges) patch.ranges = doc.ranges.map(([s, e]) => [s, e] as const)
  if (doc.captions !== saved.captions && doc.captions) patch.captions = doc.captions
  return {
    patch: Object.keys(patch).length ? patch : null,
    layout: doc.layout !== saved.layout,
  }
}

/** One opened clip: where it saves, and the document last written for it. */
interface Session {
  target: Target
  saved: EditorDoc
}

export class Autosaver {
  private session: Session | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private inflight: Promise<void> | null = null

  constructor(private readonly calls: SaveCalls) {}

  /** Starts tracking a freshly opened clip; `doc` is what's on disk. */
  start(projectId: string, clipId: string, doc: EditorDoc): void {
    this.cancelTimer()
    this.session = { target: { projectId, clipId }, saved: doc }
    useSaveStatus.setState({ status: 'saved', error: null })
  }

  /** A document change: save after a short pause. */
  schedule(): void {
    if (!this.session) return
    this.cancelTimer()
    useSaveStatus.setState({ status: 'pending' })
    this.timer = setTimeout(() => void this.flush().catch(() => {}), DEBOUNCE_MS)
  }

  /**
   * Saves now (after anything already being saved). Resolves when it's on disk. The
   * document is taken at call time, so a flush on leaving or switching clips saves the
   * clip being left even if the store moves on before the write goes out.
   */
  async flush(): Promise<void> {
    this.cancelTimer()
    const snapshot = this.snapshot()
    // Sent right away when nothing is in flight, so a closing window still gets its write out.
    while (this.inflight) await this.inflight.catch(() => {})
    if (!snapshot) return
    const run = this.save(snapshot.session, snapshot.doc)
    this.inflight = run
    try {
      await run
    } finally {
      if (this.inflight === run) this.inflight = null
    }
  }

  private cancelTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private snapshot(): { session: Session; doc: EditorDoc } | null {
    const session = this.session
    const s = useEditor.getState()
    if (!session || !s.doc) return null
    if (s.projectId !== session.target.projectId || s.clipId !== session.target.clipId) return null
    return { session, doc: s.doc }
  }

  private async save(session: Session, doc: EditorDoc): Promise<void> {
    const { patch, layout } = diffDoc(session.saved, doc)
    const current = () => this.session === session
    if (!patch && !layout) {
      if (current()) useSaveStatus.setState({ status: 'saved', error: null })
      return
    }
    if (current()) useSaveStatus.setState({ status: 'saving' })
    const pending: Promise<unknown>[] = []
    if (patch) pending.push(this.calls.update(session.target, patch))
    if (layout) pending.push(this.calls.setLayout(session.target, doc.layout))
    try {
      await Promise.all(pending)
      session.saved = doc
      if (current()) {
        const later = useEditor.getState().doc !== doc
        useSaveStatus.setState({ status: later ? 'pending' : 'saved', error: null })
      }
    } catch (error) {
      if (current()) {
        useSaveStatus.setState({ status: 'error', error })
        // Try again shortly even if nothing else changes.
        if (!this.timer) {
          this.timer = setTimeout(() => void this.flush().catch(() => {}), RETRY_MS)
        }
      }
      throw error
    }
  }
}
