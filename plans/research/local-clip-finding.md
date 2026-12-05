# Research: local clip finding (Ollama)

**Measured:** 2026-12-05, on the development Mac (Apple M5, 24 GB), with Ollama 0.40.15 (Homebrew) and `qwen3.5:4b`, on a 16-minute Portuguese transcript (2,717 words, transcribed with Groq). Ollama changes often; re-check before relying on these numbers.

## What Ollama does with our requests

- **Structured output:** `/v1/chat/completions` with a JSON schema answers 501. The server log says the xgrammar library is missing from the Homebrew build's MLX runner. The finder falls back to plain-text JSON (the schema goes in the instructions), so this costs one 501 per run.
- **Thinking:** Qwen 3.5 thinks by default, and the thinking had no limit. One transcript window ran past 5 minutes and was cut off.
  - `reasoning_effort: "none"` turns it off: no reasoning text, and a short answer comes back in a few seconds. The AI SDK's top-level `reasoning: 'none'` sends exactly that through `@ai-sdk/openai-compatible`.
  - A top-level `think: false` in the OpenAI-compatible request is ignored: the model still thought for 264 tokens on a three-word answer.
- **Context:** Ollama chose a 4,096-token context from the GPU memory it saw (17.8 GiB): `msg="vram-based default context" default_num_ctx=4096`. The OpenAI-compatible API can't change it per request.
- **Runner:** on Apple Silicon this model runs on Ollama's MLX runner. It processed a 4,412-token prompt under a 4,096 context without any warning. The llama.cpp runner, which Windows uses, truncates prompts longer than the context instead. That cuts the instructions at the start, so windows have to fit.
- **Prefix cache:** the runner reuses the cached instructions between windows (`prefix_cache.go … cache hit`). Repeating a request is almost all cache hits.

## Token costs

- **Instructions:** about 1,416 tokens in plain-JSON mode. This is the shared prefix of two windows' prompts.
- **Transcript lines** cost about 1.35–1.43 times the finder's `estimateTokens` (3.5 characters per token). The zero-padded line numbers and timestamps tokenize poorly. The estimate is low for this tokenizer, not high.
- **A window's reply** (3 clips) is about 270–440 tokens. The ranking reply is about 130 tokens.

| Window budget (estimate) | Windows | Largest prompt | Largest prompt + reply | Repair prompt | Run time |
|---|---|---|---|---|---|
| 1,800 | 4 | 3,993 | about 4,430 | 4,412 | 48–66 s |
| 1,200 | 8 | 3,162 (repair: 3,628) | 4,047 | fits | 99–128 s |

## Speed and reliability

- **Speed:** with thinking off, a window takes 9–15 s on the M5 and the ranking pass 4–6 s.
- **Unusable replies:** 2 of 8 first replies in one run, 0 of 10 when one window was repeated, and none in 4 other full runs:
  - Zero-padded line numbers copied from the transcript (`"startLine": 0024`), which JSON rejects. The finder now reads these.
  - Brackets closed in the wrong order at the end of the reply. The repair retry fixed it, now that the repair fits in the context.
- **Fetch time limit:** Node's built-in fetch (undici) gives up when no response headers arrive within 300 s (`headersTimeout`). A non-streaming call to a slow local model is cut at 5 minutes even though the runner allows Ollama 10. Without thinking this isn't reached on the M5. The app now gives Ollama and other OpenAI-compatible servers a fetch built on undici's own `Agent` with no headers limit, so the runner's 10 minutes apply, and doesn't retry their timeouts. Window times on the low-end Windows laptop aren't measured yet.

## Clip quality (eval, 2026-12-05)

`pnpm eval` with `qwen3.5:4b` (thinking off, windows of 1,200) on 3 videos from the test set: an English interview (30 min), a Portuguese lecture (52 min) and a Portuguese interview (69 min). The judge is the pinned `gpt-6.1-sol`. The baseline is the OpenAI finder (`gpt-6.1-sol`, 2026-11-08). The judge cost $0.04 per run.

| Run | Videos | Judge (local / baseline) | Coverage (local / baseline) | Clips |
|---|---|---|---|---|
| Ranking at the window budget | 3 | 2.70 / 3.53 | 9 of 43 / 32 of 43 | 10 each (capped) |
| Ranking with its own budget (2,200) | 2 (the English one failed) | 2.67 / 3.57 | 12 of 35 / 27 of 35 | 17 and 19 |

- **Quality:** the local model's clips score about 0.9 lower on the 1–5 scale, and it finds about a third of the judge's moments against three quarters.
- **The 10-clip cap:** the ranking pass took its budget from the window budget, which allowed only 10 candidates at 1,200. With its own budget the 69-minute video got 19 clips. Its ranking call took 2,889 tokens, and the largest window call 3,522.
- **A failed run:** in the second run one of the English video's 15 windows got an unusable reply twice (the first try and the repair), which failed the whole video. A run now leaves out up to a quarter of its windows instead.
- **Speed on the M5:** 183–256 s for 30–52 minutes, and 479–507 s for 69 minutes: about 7 minutes per hour of video.
