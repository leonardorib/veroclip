/**
 * The whole clip-finding stage in one call: transcript → numbered lines → runner →
 * post-processing → a `ClipsFile` ready to write to the project folder.
 */
import {
  type ClipsFile,
  ClipsFileSchema,
  SCHEMA_VERSION,
  type SplitOptions,
  type Transcript,
} from '@veroclip/core'
import { defaultMaxClips, type RunOptions } from './finder'
import { buildLines, type TranscriptLine } from './lines'
import {
  DEFAULT_MAX_DURATION,
  DEFAULT_MIN_DURATION,
  type PostProcessOptions,
  postProcess,
} from './postprocess'
import type { ClipFinderRunner } from './runner'
import type { LineClip } from './schema'
import type { TokenUsage } from './usage'

export interface FindClipsOptions extends RunOptions {
  /** Clip length range in seconds (default 15–90). */
  minDuration?: number
  maxDuration?: number
  /** Clips to keep (default: about one per 3 minutes, 3–20). */
  maxClips?: number
  /** Sentence splitting (core's `splitSentences` options). */
  split?: SplitOptions
  /** Fine-tuning of post-processing. */
  postProcess?: Pick<PostProcessOptions, 'maxOverlap' | 'padStart' | 'padEnd'>
}

export interface FindClipsResult {
  /** Write this as the project's clips file. */
  file: ClipsFile
  lines: TranscriptLine[]
  /** What the runner returned, before post-processing (for debugging and the eval). */
  candidates: LineClip[]
  usage: TokenUsage
  calls: number
  chunks: number
  /** Windows left out because the model's reply stayed unusable (see `maxSkippedChunks`). */
  skippedChunks: number
  ranked: boolean
}

export async function findClips(
  transcript: Pick<Transcript, 'words' | 'language' | 'duration' | 'sourceHash'>,
  runner: ClipFinderRunner,
  options: FindClipsOptions = {},
): Promise<FindClipsResult> {
  const lines = buildLines(transcript.words, options.split)
  const minDuration = options.minDuration ?? DEFAULT_MIN_DURATION
  const maxDuration = options.maxDuration ?? DEFAULT_MAX_DURATION
  const span = lines.length ? lines[lines.length - 1]!.end - lines[0]!.start : 0
  const maxClips = options.maxClips ?? defaultMaxClips(span)
  const runOptions: RunOptions = {
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
  }
  const result = await runner.find(
    { lines, language: transcript.language, minDuration, maxDuration, maxClips },
    runOptions,
  )
  const clips = postProcess(result.clips, lines, {
    ...options.postProcess,
    minDuration,
    maxDuration,
    maxClips,
    mediaDuration: transcript.duration,
  })
  const file = ClipsFileSchema.parse({
    version: SCHEMA_VERSION,
    sourceHash: transcript.sourceHash,
    finder: {
      provider: runner.info.provider,
      model: runner.info.model,
      promptVersion: result.promptVersion,
    },
    clips,
  })
  return {
    file,
    lines,
    candidates: result.clips,
    usage: result.usage,
    calls: result.calls,
    chunks: result.chunks,
    skippedChunks: result.skippedChunks ?? 0,
    ranked: result.ranked,
  }
}
