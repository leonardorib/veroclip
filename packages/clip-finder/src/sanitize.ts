/**
 * Defensive handling of model output. Models return garbage now and then: line numbers
 * out of range or reversed, scores as strings or fractions, keys in snake_case, JSON in
 * code fences. Everything here is lenient and never throws.
 */
import type { LineClip, ModelClip, RankingItem } from './schema'

/** Parses the first JSON object or array in a model reply (code fences and prose allowed). */
export function extractJson(text: string | undefined): unknown {
  if (!text) return undefined
  const trimmed = text.trim()
  const attempts: string[] = [trimmed]
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  if (fenced?.[1]) attempts.push(fenced[1].trim())
  const firstObj = trimmed.indexOf('{')
  const lastObj = trimmed.lastIndexOf('}')
  if (firstObj >= 0 && lastObj > firstObj) attempts.push(trimmed.slice(firstObj, lastObj + 1))
  const firstArr = trimmed.indexOf('[')
  const lastArr = trimmed.lastIndexOf(']')
  if (firstArr >= 0 && lastArr > firstArr) attempts.push(trimmed.slice(firstArr, lastArr + 1))
  for (const candidate of attempts) {
    for (const text of [candidate, withoutLeadingZeros(candidate)]) {
      try {
        return JSON.parse(text)
      } catch {
        // try the next shape
      }
    }
  }
  return undefined
}

/**
 * Drops leading zeros from numbers outside JSON strings (`0024` → `24`, `-007` → `-7`,
 * `00.5` → `0.5`). The transcript shows zero-padded line numbers, and small local models
 * copy them into the JSON, which `JSON.parse` rejects.
 */
export function withoutLeadingZeros(text: string): string {
  let out = ''
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (inString) {
      out += ch
      if (ch === '\\') {
        out += text[i + 1] ?? ''
        i++
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') inString = true
    const prev = out[out.length - 1] ?? ''
    if (ch === '0' && /\d/.test(text[i + 1] ?? '') && !/[\d.eE]/.test(prev)) continue
    out += ch
  }
  return out
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Reads a field by name, ignoring case, `_` and `-` (`start_line`, `StartLine`…). */
function field(obj: Record<string, unknown>, ...names: string[]): unknown {
  const wanted = new Set(names.map(normKey))
  for (const [k, v] of Object.entries(obj)) {
    if (wanted.has(normKey(k))) return v
  }
  return undefined
}

function normKey(k: string): string {
  return k.toLowerCase().replace(/[_\-\s]/g, '')
}

function toNumber(v: unknown): number {
  if (typeof v === 'number') return v
  if (typeof v === 'string' && v.trim() !== '') return Number(v.trim().replace(/%$/, ''))
  return Number.NaN
}

function toText(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function toStringList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string')
  if (typeof v === 'string') return v.split(',')
  return []
}

function listIn(value: unknown, ...names: string[]): unknown[] | null {
  if (Array.isArray(value)) return value
  if (!isRecord(value)) return null
  const inner = field(value, ...names)
  return Array.isArray(inner) ? inner : null
}

/**
 * Leniently reads a candidates reply (`{clips: [...]}`, a bare array, snake_case keys,
 * numbers as strings). Returns `null` when nothing usable is there; an empty list is a
 * valid answer ("no good clips").
 */
export function coerceCandidates(value: unknown): ModelClip[] | null {
  const list = listIn(value, 'clips', 'segments', 'items', 'results')
  if (!list) return null
  const out: ModelClip[] = []
  for (const item of list) {
    if (!isRecord(item)) continue
    const startLine = toNumber(field(item, 'startLine', 'start'))
    const endLine = toNumber(field(item, 'endLine', 'end'))
    if (!Number.isFinite(startLine) || !Number.isFinite(endLine)) continue
    const score = toNumber(field(item, 'score'))
    out.push({
      startLine,
      endLine,
      score: Number.isFinite(score) ? score : Number.NaN,
      title: toText(field(item, 'title')),
      hook: toText(field(item, 'hook')),
      reason: toText(field(item, 'reason')),
      keywords: toStringList(field(item, 'keywords')),
    })
  }
  if (out.length === 0 && list.length > 0) return null
  return out
}

/** Leniently reads a ranking reply (`{ranking: [{id, score}]}` or a bare array). */
export function coerceRanking(value: unknown): RankingItem[] | null {
  const list = listIn(value, 'ranking', 'candidates', 'items', 'results')
  if (!list) return null
  const out: RankingItem[] = []
  for (const item of list) {
    if (!isRecord(item)) continue
    const id = toNumber(field(item, 'id', 'candidateId'))
    const score = toNumber(field(item, 'score'))
    if (Number.isInteger(id) && Number.isFinite(score)) out.push({ id, score })
  }
  if (out.length === 0 && list.length > 0) return null
  return out
}

/** Collapses whitespace and strips wrapping quotes. */
export function cleanText(s: string): string {
  return s
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”‘’«»]+|["'“”‘’«»]+$/g, '')
    .trim()
}

/** Trims, dedupes (case-insensitively) and caps keywords. */
export function cleanKeywords(keywords: readonly string[], max = 3): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const k of keywords) {
    const c = cleanText(k).replace(/^#/, '')
    const key = c.toLocaleLowerCase()
    if (!c || seen.has(key)) continue
    seen.add(key)
    out.push(c)
    if (out.length >= max) break
  }
  return out
}

/**
 * Turns raw model clips into valid line clips inside the window `[first, last]`
 * (inclusive line numbers). Drops clips that miss the window entirely, swaps reversed
 * ranges, clamps partial ones, normalizes scores (fractions become percentages) and
 * keeps the best of exact duplicates.
 */
export function sanitizeClips(
  raw: readonly ModelClip[],
  window: { first: number; last: number },
  options: { scaleFractions?: boolean } = {},
): LineClip[] {
  const valid = raw.filter((c) => Number.isFinite(c.startLine) && Number.isFinite(c.endLine))
  const scores = valid.map((c) => c.score).filter(Number.isFinite)
  const fractional =
    (options.scaleFractions ?? true) &&
    scores.length > 0 &&
    scores.every((s) => s >= 0 && s <= 1) &&
    scores.some((s) => s > 0)
  const byRange = new Map<string, LineClip>()
  for (const c of valid) {
    let a = Math.round(c.startLine)
    let b = Math.round(c.endLine)
    if (a > b) [a, b] = [b, a]
    if (b < window.first || a > window.last) continue
    a = Math.max(a, window.first)
    b = Math.min(b, window.last)
    let score = Number.isFinite(c.score) ? c.score : 50
    if (fractional) score *= 100
    score = Math.round(Math.min(100, Math.max(0, score)))
    const clip: LineClip = {
      startLine: a,
      endLine: b,
      score,
      title: cleanText(c.title ?? ''),
      hook: cleanText(c.hook ?? ''),
      reason: cleanText(c.reason ?? ''),
      keywords: cleanKeywords(c.keywords ?? []),
    }
    const key = `${a}:${b}`
    const prev = byRange.get(key)
    if (!prev || prev.score < clip.score) byRange.set(key, clip)
  }
  return [...byRange.values()].sort((x, y) => y.score - x.score || x.startLine - y.startLine)
}
