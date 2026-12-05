# @veroclip/clip-finder

Finds the clips in a long video from its transcript (PLAN.md §4 "Clip finding", D-018, v0.md §3). It holds the versioned prompt, the output schema, the runner seam, post-processing, the model presets, and the eval.

`src/` is platform-neutral: no Node, Electron or DOM APIs, and no environment variables (Biome and a unit test enforce it). It runs in Electron's main process, and could run in any JavaScript runtime. `eval/` is dev-only Node code.

## How it works

```
transcript.words ──buildLines──▶ numbered lines ──runner.find──▶ line clips ──postProcess──▶ core Clips
                                 [0042 | 12:31.4] text            (validated)                  (ranges in source seconds)
```

`findClips(transcript, runner, options)` does all three steps and returns a `ClipsFile` ready to write to the project folder, plus token usage.

### 1. Numbered lines (`lines.ts`)

One line per sentence from core's `splitSentences`, formatted `[0042 | 12:31.4] text`. Line numbers are global (chunks keep them). Each line also carries the pause before and after it and whether it ends a sentence; post-processing uses those. When transcripts get speaker labels (D-014, not in v1), lines become `[0042 | 12:31.4 | S2] text` with no other change.

### 2. The runner seam (`runner.ts`, `finder.ts`)

```ts
interface ClipFinderRunner {
  info: { provider; model; promptVersion }
  find(request: FindRequest, options?: { signal?; onProgress? }): Promise<FindResult>
}
// FindRequest: { lines, language, minDuration?, maxDuration?, maxClips? }   (zod: FindRequestSchema)
// FindResult:  { clips: LineClip[], usage, calls, chunks, ranked, promptVersion }
```

- `createDirectRunner(config, settings?)` calls the provider directly. `config` is `{ provider: 'openai' | 'anthropic' | 'google' | 'openrouter' | 'ollama' | 'openai-compatible', model, apiKey?, baseUrl? }`; the model ID is free-form.
  - It uses the official `@ai-sdk/*` providers, and `@ai-sdk/openai-compatible` for OpenRouter, Ollama (default `http://localhost:11434/v1`) and custom base URLs.
  - Keys are always passed in. The package never reads them from the environment, and it always hands providers an explicit key and base URL, because they would otherwise fall back to `OPENAI_API_KEY`, `OPENAI_BASE_URL` and so on.
  - It validates the config up front and throws `missing-key` or `invalid-config`.
- Another runner (a different transport, a test double) only has to take the same `FindRequest` and return the same `FindResult`. Post-processing always stays in the app.

**Structured output:** `generateText` with `Output.object` (AI SDK 7). The schemas sent to providers are loose, with no min/max constraints, because providers support different JSON Schema subsets; ranges and lengths are enforced in code.
- A reply that fails validation is first salvaged (code fences, prose around the JSON, snake_case keys, numbers as strings, 0–1 scores).
- Failing that, the model gets one repair retry: its reply plus what was wrong with it.
- Only then does the call fail, with `invalid-output`.

**Long videos (`chunking.ts`):** the transcript is cut into windows by an estimated token budget (about 3.5 characters per token).
- **Overlap:** windows overlap by the longest allowed clip plus 10 s, so no clip falls between two windows.
- **Balance:** window sizes are balanced, so the last one isn't a sliver.
- **Candidate pass:** each window asks for clips proportional to its length, and is told which part of the video it covers.
- **Ranking pass:** candidates are merged (overlap over half keeps the better one). The top finalists (2× the target, 10–40) then get one ranking call, so scores from different windows share one scale. The finalists' texts are shortened to fit the same budget, keeping the opening and the ending. If the ranking reply is unusable, the run keeps the per-window scores.
- **Budget per provider (`DEFAULT_CHUNK_TOKENS`):**
  - 32,000 for cloud providers: about an hour of speech in one call.
  - 6,000 for custom endpoints.
  - 1,800 for Ollama. Ollama's default context on GPUs under 24 GB is 4,096 tokens, and its OpenAI-compatible API can't raise it per request (docs.ollama.com, checked 2026-11-08). Users who raise `OLLAMA_CONTEXT_LENGTH` should raise `chunkTokens` with it.

**Errors (`errors.ts`):** every failure is a `ClipFinderError` with a `kind` the app turns into a translated message:

| kind | when | suggested next step for the user |
|---|---|---|
| `missing-key` | no key for a cloud provider | add a key in Settings |
| `invalid-config` | no/invalid base URL, empty model, unknown prompt version, endpoint 404 | fix the AI settings |
| `key-rejected` | 401/403, Google's "API key not valid" | check the key |
| `quota-exceeded` | 402, `insufficient_quota`, "credit balance" | add credit at the provider |
| `rate-limited` | 429 after retries | wait and retry |
| `timeout` | no answer in time (3 min per call; 10 min for Ollama), after retries | retry, or a faster model |
| `network` | offline, DNS, connection reset, after retries | check the connection |
| `ollama-not-running` | connection refused on Ollama's (or any local) address | start Ollama |
| `model-not-found` | 404 or "model not found" (Ollama: not pulled) | check the model ID / `ollama pull` |
| `context-too-long` | the prompt exceeds the model's context | lower the chunk budget |
| `server-error` | 5xx (incl. Anthropic's 529) after retries | retry later |
| `invalid-output` | unusable reply after one repair retry | retry or another model |
| `cancelled` | the caller's `AbortSignal` fired | — |

- **Retries:**
  - Transient kinds (429, 5xx, timeouts, network) are retried up to 4 attempts, with exponential backoff and jitter.
  - `retry-after` is honoured; a far-off one fails fast.
  - The AI SDK's own retries are off.
- **Privacy (D-017):** errors never keep the original AI SDK error as `cause`, because it holds the request body (the transcript). Provider messages are shortened and scrubbed of keys.

### 3. Post-processing (`postprocess.ts`)

`postProcess(lineClips, lines, options)` always runs locally:
1. **Sanitize:** lines are clamped to the transcript, reversed ranges swapped, exact duplicates merged.
2. **Snap the start** to a sentence beginning after a pause (up to two lines back, else one forward).
3. **Snap the end** to a sentence end (up to two lines forward, else one back).
4. **Enforce the length** (default 15–90 s). A clip that's too long loses lines from the end, keeping the hook; a clip that's too short is extended, forward first.
5. **Convert to source seconds,** padded slightly into the surrounding silence (0.15 s / 0.3 s at most, never more than half a pause, never past the video).
6. **Drop overlaps:** a clip that overlaps a better one by more than half of the shorter clip goes.
7. **Sort and cap** by score.
8. **Fill in:** empty titles fall back to the hook, then the first words. Keywords are kept only if they're spoken in the clip (case and accents ignored). Ids are stable, derived from the range (`clip-<startMs>-<endMs>`).

### Prompt (`prompt.ts`)

`PROMPT_VERSION = 'v1'`. Every version stays registered in `PROMPTS`, so the eval can compare them; a prompt change means a new version.
- **What it asks for:** a hook in the first 3 s, a clip that stands alone, a payoff, interest (insight, story, emotion, controversy), clean boundaries and the length range.
- **What it avoids:** intros, sponsor reads, openings that lean on earlier talk (including PT-BR fillers) and overlapping clips.
- **Language:** title, hook, reason and keywords come in the video's language; `pt` means Brazilian Portuguese.
- **Layout:** the instructions are static, so providers can cache them across chunks. The transcript comes before the task, which suits long contexts.

### Presets (`presets.ts`)

Suggestions only; model settings stay free-form. **All pending the eval** (D-018), checked 2026-11-08:

| provider | recommended | budget |
|---|---|---|
| OpenAI | `gpt-6.1-sol` ($2 / $10 per M tokens) | `gpt-6-luna` ($0.10 / $0.50) |
| Anthropic | `claude-sonnet-5-5` ($2 / $10) | `claude-haiku-5-5` ($0.10 / $0.50) |
| Google | `gemini-3.8-flash` ($0.75 / $3.75; $1.50 / $7.50 from 2027-01-01) | `gemini-3.5-flash-lite` ($0.30 / $2.50) |
| Ollama (local, D-034) | `qwen3.5:4b`: runs on the 8 GB target laptop; weaker clips than the cloud presets. Bigger models (`qwen3.5:27b`, about 17 GB) do better where they fit | |

Each preset also carries its OpenRouter ID and prices, for cost reporting.

## The eval (D-018)

```sh
pnpm eval list                                   # the test set, and which transcripts are cached
pnpm eval --dry-run                              # the whole pipeline with mock models: offline, free
pnpm eval --provider openai --model recommended  # a real run (bills your provider account)
pnpm eval --provider anthropic --model budget --videos <id1>,<id2>
pnpm eval --prompt v2 --side-by-side             # also judge each clip list against the baseline's
pnpm eval --save-baseline                        # make this run the baseline (only if nothing failed)
pnpm eval compare <runA.json> <runB.json>        # side by side, two saved runs
pnpm eval rescore <run.json> [--judge p:model]   # re-judge a saved run (after a judge change)
pnpm eval coverage [--refresh]                   # freeze the judge's coverage lists
pnpm eval --help
```

**Keys:**
- The root `.env.local` is loaded through Node's `--env-file-if-exists`. It needs `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY` or `OPENROUTER_API_KEY`: one for the finder, and one from another provider for the judge.
- Keys are passed to the providers and never printed.
- Ollama needs no key; `--base-url` points elsewhere.

**Judge:**
- `judge-v1` is pinned in `eval/judge.ts`.
- **Model:** Claude Sonnet 5.5, or GPT-6.1 Sol when the finder is Anthropic. It always comes from a different provider than the finder.
- **Scoring:** each clip gets 1–5 on hook, standalone, payoff, interest, boundaries, length and overall, judged from its text plus the 20 s said before it. The report shows the mean `overall`.
- **Changes:** changing the judge or the rubric means a new version and re-scoring the baseline (`rescore`); the report warns when they differ.
- **Side by side:** comparisons run in both orders, and a disagreement counts as a tie, to cancel position bias.
- **Coverage:** the lists are made once per video by the first pinned judge with a key, whichever finder is under test, then stored and reused.

**Files:** nothing here is committed except an example of the test set's format.

```
packages/clip-finder/eval/test-set.example.json   the format, with placeholder links (committed)
local/eval/test-set.json                   the real test set: links and metadata only
local/eval/<videoId>/transcript.json       cached transcripts (core TranscriptSchema), from the app's CLI
local/eval/<videoId>/coverage.json         frozen coverage list (judge model and version inside)
local/eval/runs/<time>_<provider>_<model>_<prompt>.json   every run, with clip texts and judge notes
local/eval/baseline.json                   the saved baseline
local/eval/comparisons/<time>.json         results of `compare`
local/eval/dry-run/...                     the same layout for --dry-run (the real baseline is untouched)
```

`VEROCLIP_TEST_MEDIA` (in `.env.local`) moves `local/` elsewhere.
- **Test set:** copy `eval/test-set.example.json` to `local/eval/test-set.json` and list videos you have the rights to download and use (about 15: EN and PT-BR, mixed formats, 20–120 minutes). A dry run without one uses the example's placeholders.
- **Transcripts:** produced by `pnpm cli transcribe` (apps/desktop, M1/M2) for each test-set link, then copied to `local/eval/<videoId>/transcript.json`. A real run skips videos without one. A dry run uses a synthetic transcript of the right length and language instead.
- **Cost:** the dry run estimates token costs from the prompt sizes, before reasoning tokens. On 2026-11-08 it put the recommended OpenAI model at about $0.06 per video for the finder, and about $2 for the whole test set (16 videos then), judge included.

## Not verified yet

- **No real provider call has been made.** No API keys existed when this was built. Provider behaviour is covered by mock models and a local HTTP server: 401, Ollama's 404, 429 then success, and a refused connection.
- **Ollama's OpenAI-compatible `json_schema` response format** isn't confirmed in its docs. If it's ignored, the prompt's JSON instructions, salvage and the repair retry still apply.
- **Windows:** the eval's file names and paths are written to be Windows-safe (no colons; `path.win32` covered in tests), but it hasn't run on Windows.
