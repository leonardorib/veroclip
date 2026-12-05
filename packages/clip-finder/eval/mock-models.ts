/**
 * Mock models for `pnpm eval --dry-run`: deterministic, offline, free. They answer every
 * structured call the finder and the judge make (by output name), with plausible values
 * derived from the prompt, and report token usage estimated from the text so a dry run
 * also estimates what a real run would cost.
 */
import { MockLanguageModelV4 } from 'ai/test'
import { estimateTokens } from '../src/index'

type CallOptions = Parameters<MockLanguageModelV4['doGenerate']>[0]

/** FNV-1a: a small, stable string hash. */
export function hash(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

function promptText(options: CallOptions): string {
  return options.prompt
    .map((m) =>
      typeof m.content === 'string'
        ? m.content
        : m.content.map((p) => ('text' in p && typeof p.text === 'string' ? p.text : '')).join(''),
    )
    .join('\n')
}

function parseTime(t: string): number {
  return t.split(':').reduce((acc, part) => acc * 60 + Number(part), 0)
}

interface ParsedLine {
  index: number
  time: number
  text: string
}

function parseLines(text: string): ParsedLine[] {
  const out: ParsedLine[] = []
  for (const m of text.matchAll(/^\[(\d+) \| ([\d:.]+)(?: \| [^\]]*)?\] (.*)$/gm)) {
    out.push({ index: Number(m[1]), time: parseTime(m[2]!), text: m[3]! })
  }
  return out
}

/** Picks clip-like spans: one per stretch of the transcript, 30–70 s long. */
function pickSpans(lines: readonly ParsedLine[], count: number, seed: string) {
  const spans: { startLine: number; endLine: number; first: ParsedLine }[] = []
  if (lines.length < 2 || count < 1) return spans
  const stride = Math.max(1, Math.floor(lines.length / count))
  for (let k = 0; k < count; k++) {
    const i = Math.min(
      lines.length - 2,
      k * stride + (hash(`${seed}${k}`) % Math.max(1, Math.floor(stride / 3))),
    )
    const first = lines[i]!
    const target = first.time + 30 + (hash(`${seed}len${k}`) % 40)
    let j = i + 1
    while (j < lines.length - 1 && lines[j]!.time < target) j++
    if (spans.some((s) => s.endLine >= first.index)) continue
    spans.push({ startLine: first.index, endLine: lines[j]!.index, first })
  }
  return spans
}

function reply(name: string | undefined, text: string): unknown {
  const seed = String(hash(text))
  switch (name) {
    case 'clips': {
      const max = Number(/up to (\d+) clips/.exec(text)?.[1] ?? 5)
      const spans = pickSpans(parseLines(text), Math.max(1, Math.ceil(max * 0.8)), seed)
      return {
        clips: spans.map((s, k) => ({
          startLine: s.startLine,
          endLine: s.endLine,
          score: 40 + (hash(`${seed}s${k}`) % 60),
          title: s.first.text.split(' ').slice(0, 6).join(' '),
          hook: 'Dry-run hook',
          reason: 'Dry-run reason.',
          keywords: s.first.text.split(' ').slice(0, 1),
        })),
      }
    }
    case 'ranking': {
      const ids = [...text.matchAll(/<candidate id="(\d+)"/g)].map((m) => Number(m[1]))
      return { ranking: ids.map((id) => ({ id, score: 30 + (hash(`${seed}r${id}`) % 70) })) }
    }
    case 'judge_scores': {
      const ids = [...text.matchAll(/<clip id="(\d+)"/g)].map((m) => Number(m[1]))
      const s = (id: number, k: string) => 1 + (hash(`${seed}${k}${id}`) % 5)
      return {
        scores: ids.map((id) => ({
          id,
          hook: s(id, 'h'),
          standalone: s(id, 's'),
          payoff: s(id, 'p'),
          interest: s(id, 'i'),
          boundaries: s(id, 'b'),
          length: s(id, 'l'),
          overall: s(id, 'o'),
          note: 'Dry-run note.',
        })),
      }
    }
    case 'comparison':
      return { winner: ['A', 'B', 'tie'][hash(seed) % 3], reason: 'Dry-run comparison.' }
    case 'coverage': {
      const lines = parseLines(text)
      const minutes = lines.length ? (lines[lines.length - 1]!.time - lines[0]!.time) / 60 : 0
      const spans = pickSpans(lines, Math.max(1, Math.round(minutes / 5)), `${seed}cov`)
      return {
        moments: spans.map((s) => ({
          startLine: s.startLine,
          endLine: s.endLine,
          description: 'Dry-run moment.',
        })),
      }
    }
    default:
      return {}
  }
}

export function createDryRunModel(role: string): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: 'dry-run',
    modelId: role,
    doGenerate: async (options) => {
      const name = options.responseFormat?.type === 'json' ? options.responseFormat.name : undefined
      const prompt = promptText(options)
      const text = JSON.stringify(reply(name, prompt))
      const input = estimateTokens(prompt)
      const output = estimateTokens(text)
      return {
        content: [{ type: 'text', text }],
        finishReason: { unified: 'stop', raw: undefined },
        usage: {
          inputTokens: {
            total: input,
            noCache: input,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: { total: output, text: output, reasoning: undefined },
        },
        warnings: [],
      }
    },
  })
}
