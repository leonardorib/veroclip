/** Token usage, summed across every model call of a run, for cost reporting. */
import type { LanguageModelUsage } from 'ai'

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  /** Input tokens served from the provider's prompt cache (a subset of `inputTokens`). */
  cachedInputTokens: number
  /** Reasoning tokens (a subset of `outputTokens`). */
  reasoningTokens: number
  totalTokens: number
}

export function emptyUsage(): TokenUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
  }
}

export function fromSdkUsage(u: LanguageModelUsage | undefined): TokenUsage {
  if (!u) return emptyUsage()
  const input = u.inputTokens ?? 0
  const output = u.outputTokens ?? 0
  return {
    inputTokens: input,
    outputTokens: output,
    cachedInputTokens: u.inputTokenDetails?.cacheReadTokens ?? 0,
    reasoningTokens: u.outputTokenDetails?.reasoningTokens ?? 0,
    totalTokens: u.totalTokens ?? input + output,
  }
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  }
}

/** Prices in US dollars per million tokens. */
export interface TokenPricing {
  inputPerMTok: number
  outputPerMTok: number
  /** Price of cached input; defaults to the input price. */
  cachedInputPerMTok?: number
}

/** Estimated cost in US dollars. */
export function estimateCost(usage: TokenUsage, pricing: TokenPricing): number {
  const cached = Math.min(usage.cachedInputTokens, usage.inputTokens)
  const fresh = usage.inputTokens - cached
  const cachedPrice = pricing.cachedInputPerMTok ?? pricing.inputPerMTok
  return (
    (fresh * pricing.inputPerMTok +
      cached * cachedPrice +
      usage.outputTokens * pricing.outputPerMTok) /
    1_000_000
  )
}
