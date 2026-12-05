/**
 * Re-planning a clip when the Reframe panel's Focus or allowed layouts change (D-026):
 * the main process plans a fresh automatic layout for the clip's current ranges (Speaker
 * analyzes the clip with MediaPipe first), and the editor merges it with the user's
 * segments as one undo step. A newer change supersedes an older one; a result for
 * another clip, or an older change, is dropped.
 */
import type { Focus, LayoutKind } from '@veroclip/core'
import { BridgeError, call, logToMain } from '@/lib/api'
import { useEditor } from './store'

let latest = 0

export async function replan(change: { focus?: Focus; allowed?: LayoutKind[] }): Promise<void> {
  const s = useEditor.getState()
  const { doc, projectId, clipId } = s
  if (!doc || !projectId || !clipId) return
  const focus = change.focus ?? doc.layout.focus
  const allowed = change.allowed ?? doc.layout.allowed
  if (allowed.length === 0) return
  const token = ++latest
  s.setReplanning({ focus, allowed })
  try {
    const auto = await call('clips:replan', {
      projectId,
      clipId,
      ranges: doc.ranges.map(([a, b]) => [a, b] as [number, number]),
      focus,
      aspect: doc.layout.aspect,
      allowed,
    })
    const now = useEditor.getState()
    if (token !== latest || now.clipId !== clipId || now.projectId !== projectId) return
    now.applyAutoLayout(auto)
    now.setReplanning(null)
  } catch (err) {
    if (token !== latest) return
    if (err instanceof BridgeError && err.code === 'cancelled') return
    logToMain(
      'warn',
      `re-planning the clip failed: ${err instanceof BridgeError ? err.code : 'error'}`,
    )
    useEditor
      .getState()
      .setReplanning(
        null,
        err instanceof BridgeError &&
          (err.code === 'speakerNeedsGraphics' || err.code === 'faceAnalysisTooSlow')
          ? err.code
          : 'generic',
      )
  }
}
