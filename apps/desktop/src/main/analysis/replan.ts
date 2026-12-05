/**
 * Re-plans one clip's automatic layout when the editor changes its Focus or allowed
 * layouts (D-026). The faces come from the clip's cache when the focus's detector has
 * already seen these ranges (switching back to Everyone, or changing allowed layouts, is
 * instant); Speaker analyzes the clip with MediaPipe first. The result isn't saved here:
 * the editor merges it with the user's segments and autosaves the clip.
 */
import { AppError } from '@shared/errors'
import type { AspectId, ClipLayout, Focus, LayoutKind, Range } from '@veroclip/core'
import type { MainContext } from '../context'
import { clipLogFields } from '../jobs/analyze-stage'
import { FaceAnalyzer } from './face-window'
import { runLayoutStage } from './stages'

export interface ReplanRequest {
  projectId: string
  clipId: string
  ranges: Range[]
  focus: Focus
  aspect: AspectId
  allowed: LayoutKind[]
}

export class ClipReplanner {
  /** The running request of each clip: a newer one cancels it. */
  private readonly running = new Map<string, AbortController>()

  constructor(private readonly ctx: MainContext) {}

  async replan(req: ReplanRequest): Promise<ClipLayout> {
    const key = `${req.projectId}/${req.clipId}`
    this.running.get(key)?.abort()
    const abort = new AbortController()
    this.running.set(key, abort)
    const log = this.ctx.log.child('faces')
    // A window of its own: the processing queue may be analyzing another project.
    const analyzer = new FaceAnalyzer(log)
    const started = Date.now()
    try {
      const run = await runLayoutStage(
        this.ctx,
        req.projectId,
        {
          key: req.clipId,
          ranges: req.ranges,
          focus: req.focus,
          aspect: req.aspect,
          allowed: req.allowed,
        },
        analyzer,
        { signal: abort.signal, save: false },
      )
      log.info('clip re-planned', {
        focus: req.focus,
        seconds: Math.round((Date.now() - started) / 100) / 10,
        ...clipLogFields(run),
      })
      return run.plan.layout
    } catch (err) {
      if (abort.signal.aborted) throw new AppError('cancelled', 'a newer request replaced it')
      throw err
    } finally {
      analyzer.dispose()
      if (this.running.get(key) === abort) this.running.delete(key)
    }
  }

  dispose(): void {
    for (const abort of this.running.values()) abort.abort()
    this.running.clear()
  }
}
