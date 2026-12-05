/**
 * Errors that cross the bridge. Each code maps to a translated message under
 * `errors.<code>` in packages/i18n, which says what happened and what to do next.
 * Raw stack traces never reach the UI (CLAUDE.md).
 */
export const ERROR_CODES = [
  'generic',
  'fileNotFound',
  'noAudio',
  'unsupportedFile',
  'diskFull',
  'apiKeyRejected',
  'rateLimited',
  'offline',
  'ollamaNotRunning',
  'notAllowed',
  'apiKeyMissing',
  'quotaExceeded',
  'aiConfigInvalid',
  'modelNotFound',
  'aiTimeout',
  /** A local model (Ollama) ran past the per-call limit: too slow for this computer, or Ollama is stuck. */
  'ollamaTooSlow',
  'aiServerError',
  'aiInvalidOutput',
  'transcriptMissing',
  'cancelled',
  'linkInvalid',
  'linkUnsupported',
  'linkPrivate',
  'linkSignIn',
  'linkGeoBlocked',
  'linkUnavailable',
  'linkLiveNotFinished',
  'linkOffline',
  'linkYtdlpOutdated',
  'linkDownloadFailed',
  'linkToolsMissing',
  /** The link-import add-on (D-028): download, start-up check, files in use. */
  'linkToolsDownloadFailed',
  'linkToolsBlocked',
  'linkToolsBusy',
  'modelsMissing',
  'modelDownloadFailed',
  'transcriptionFailed',
  /** Cloud transcription (D-025), only when Parakeet can't take over. */
  'sttKeyRejected',
  'sttSpendCap',
  'sttDailyLimit',
  /** Speaker framing (MediaPipe) on a computer without WebGL (D-026). */
  'speakerNeedsGraphics',
  /** Face analysis ran out of time (or stalled) on this computer: framing stays as it was. */
  'faceAnalysisTooSlow',
  /** No H.264 encoder passes a test encode (D-012). */
  'noEncoder',
  /** Windows N edition without the Media Feature Pack: no Media Foundation, no h264_mf (D-012). */
  'mediaFeaturePackMissing',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

export interface SerializedError {
  code: ErrorCode
  /** Optional non-sensitive detail for logs and diagnostics (never shown raw). */
  detail?: string
}

export type Envelope<T> = { ok: true; value: T } | { ok: false; error: SerializedError }

/** Thrown in the main process to send a specific, user-facing error code. */
export class AppError extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode, detail?: string) {
    super(detail ?? code)
    this.name = 'AppError'
    this.code = code
  }
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value)
}
