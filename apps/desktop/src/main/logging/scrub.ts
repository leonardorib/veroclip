/**
 * Log scrubbing (D-017): the home folder becomes `~`, and anything that looks like an
 * API key is redacted. Transcripts and user video file names must never be passed to
 * the logger in the first place; as a second line of defence, the names of files the
 * user opened are registered with `addRedaction` and replaced too.
 */

const KEY_PATTERNS: RegExp[] = [
  /\bsk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{16,}/g, // OpenAI, Anthropic, OpenRouter
  /\bAIza[0-9A-Za-z_-]{20,}/g, // Google
  /\b(?:Bearer|bearer)\s+[A-Za-z0-9._~+/=-]{16,}/g,
  /\b(?:api[_-]?key|x-api-key|authorization)["']?\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{12,}/gi,
]

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export class Scrubber {
  private homePatterns: RegExp[] = []
  private redactions = new Map<string, RegExp>()

  constructor(homeDir: string | null) {
    if (homeDir) this.setHome(homeDir)
  }

  setHome(homeDir: string): void {
    const trimmed = homeDir.replace(/[\\/]+$/, '')
    if (!trimmed) return
    const variants = new Set<string>([
      trimmed,
      trimmed.replace(/\\/g, '/'),
      trimmed.replace(/\//g, '\\'),
      encodeURI(trimmed.replace(/\\/g, '/')),
    ])
    // Windows paths are case-insensitive.
    this.homePatterns = [...variants].map((v) => new RegExp(escapeRegExp(v), 'gi'))
  }

  /** Redacts a sensitive string (e.g. a user's video file name) wherever it appears. */
  addRedaction(value: string, label = 'file'): void {
    const v = value.trim()
    if (v.length < 3 || this.redactions.has(v)) return
    this.redactions.set(v, new RegExp(escapeRegExp(v), 'g'))
    void label
  }

  scrub(text: string): string {
    let out = text
    for (const [, re] of this.redactions) out = out.replace(re, '<redacted>')
    for (const re of this.homePatterns) out = out.replace(re, '~')
    for (const re of KEY_PATTERNS) out = out.replace(re, '<redacted-key>')
    return out
  }
}
