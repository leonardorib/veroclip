# Research: cloud transcription

**Researched:** 2026-11-10, for [D-025](../DECISIONS.md#d-025--cloud-transcription-groq-with-the-users-key-in-v0). Prices, limits and API features change; re-check before relying on them.

**Why:** the owner ran a 2.5 h PT-BR video through the app on the reference laptop (Ryzen 5 3500U, Radeon Vega 8, 8 GB, SSD). Transcription took "more than an hour or close to that" (owner's estimate, not measured), a real-time factor of about 0.4. [transcription.md](transcription.md) guessed 0.06–0.15 for this class of laptop. The `bench-transcribe` run on that laptop (M1 owner check) is still to come.

## Requirement

**Word-level timestamps.** Captions and transcript-based trimming need a start and end time for every word (D-023). Segment timestamps aren't enough.

## Providers (checked 2026-11-10)

Prices are per hour of audio.

| Provider · model | Word timings | Price | Notes |
|---|---|---|---|
| **Groq** · whisper-large-v3-turbo | Yes: `response_format=verbose_json` + `timestamp_granularities[]=word` | $0.04 (10 s minimum per request) | OpenAI-compatible. Also whisper-large-v3 at $0.111. Details below. |
| **DeepInfra** · whisper-large-v3-turbo | Yes: a top-level `words` array (`start`, `end`, `text`); set with "Chunk Level: word" | $0.012 | "Input data is not stored to disk", "We do not log the content of your requests". Native endpoint `api.deepinfra.com/v1/inference/openai/whisper-large-v3-turbo`; an OpenAI-compatible route wasn't confirmed (the docs tab didn't render). Max file size not stated. |
| **Cloudflare Workers AI** · `@cf/openai/whisper-large-v3-turbo` | Yes: `segments[].words[]` with `word`, `start`, `end` | $0.03 ($0.000513/min) | Free: 10,000 neurons/day ≈ 214 audio minutes/day. Base64 audio, its own API (account ID + API token). Has `vad_filter`, `initial_prompt`, `hallucination_silence_threshold`. Also Deepgram `@cf/deepgram/nova-3` at $0.31/h, with diarization. |
| **OpenRouter** · openai/whisper-large-v3-turbo | Only when the provider it routes to returns them | $0.011 (DeepInfra) – $0.04 (Groq, Prime Intellect) | Endpoint `/api/v1/audio/transcriptions` (multipart or base64 JSON). 25 MB multipart limit; providers time out after 60 s. Its guide says routing preferences (`order`, `only`, `ignore`) "are not applied to transcription requests", so the provider can't be pinned. `GET /api/v1/key` returns `is_free_tier` and `limit_remaining`. |
| Fireworks · whisper-v3-turbo | Advertised | ~$0.054 (third-party figure) | Not verified: the API reference URL returned 404 and the pricing page doesn't list audio. |
| OpenAI · gpt-transcribe | **No** | $0.27 | Word timestamps only from whisper-1 ($0.36), which shuts down 2027-02-26 along with the gpt-4o transcribe models. |
| Mistral · Voxtral Mini Transcribe 3 (preview, 2026-10-20) | **No** for files ("Word timestamps aren't available") | $0.21 | Diarization and context biasing. Voxtral Mini Transcribe 2's docs offered `timestamp_granularities=["word"]`. |
| Deepgram · Nova-3 | Yes | ~$0.26 | Diarization. $200 free credit. Own API. |
| ElevenLabs · Scribe v2 | Yes | ~$0.22 | Diarization; tags audio events such as laughter. Own API. |
| AssemblyAI · Universal | Yes | ~$0.15–0.30 | Diarization. Own API. |

Sources: [Groq speech-to-text](https://console.groq.com/docs/speech-to-text), [DeepInfra API](https://deepinfra.com/openai/whisper-large-v3-turbo/api), [DeepInfra data privacy](https://docs.deepinfra.com/account/data-privacy), [Workers AI whisper-large-v3-turbo](https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/), [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/), [OpenRouter STT guide](https://openrouter.ai/docs/guides/overview/multimodal/stt), [OpenRouter: get current key](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key), [OpenAI speech-to-text](https://developers.openai.com/api/docs/guides/speech-to-text), [Mistral speech-to-text](https://docs.mistral.ai/studio/audio/speech-to-text/overview), [Fireworks launch post](https://fireworks.ai/blog/audio-transcription-launch), [STT price comparison 2026](https://futureagi.com/blog/speech-to-text-apis-in-2026-benchmarks-pricing-developer-s-decision-guide/).

## Groq: documented facts (2026-11-10)

- **Files:** "25 MB (free tier), 100MB (dev tier)". A `url` parameter is accepted instead of an upload. Formats: flac, mp3, mp4, mpeg, mpga, m4a, ogg, wav, webm. Groq downsamples to 16 kHz mono itself and recommends FLAC "for lossless compression".
- **Parameters:** `language` (ISO-639-1; "will improve accuracy and latency"), `prompt` (up to 224 tokens, for style and context, e.g. names), `temperature` (default 0).
- **Rate limits (docs table; which plan it describes is unclear):** whisper-large-v3-turbo: 20 requests/min, 2,000 requests/day, 7,200 audio seconds/hour, 28,800 audio seconds/day. Account limits are at console.groq.com/settings/limits, and "there may be exceptions".
- **Documented headers:** `retry-after` (only with a 429), `x-ratelimit-{limit,remaining,reset}-requests` (requests per day) and `-tokens` (tokens per minute). No audio headers are documented (but see the measurements).
- **Errors:** 401 bad key; 413 too large; 429 rate limit (the body doesn't say which limit); 498 flex tier at capacity; 5xx "You will not be charged". Body: `{"error": {"message", "type"}}`.
- **Billing:** postpaid, a monthly invoice in arrears; new Developer-plan accounts are also billed progressively at $1, $10, $100, $500 and $1,000 of lifetime usage. No prepaid credits. A monthly spend cap (organization-wide, set in the console) makes every call return "a 400 with code `blocked_api_access`".
- **No API for usage, billing, balance, tier or organization.** The console's usage page is the only place; a community request for an API is open.
- **Data:** "By default, Groq does not retain customer data for inference requests." Inputs and outputs may be logged "for up to 30 days" for reliability problems or suspected abuse; the transcription endpoints are "ZDR Eligible". Zero Data Retention is a switch in the console's Data Controls. Data that is kept stays in US GCP buckets.

Sources: [speech-to-text](https://console.groq.com/docs/speech-to-text), [rate limits](https://console.groq.com/docs/rate-limits), [errors](https://console.groq.com/docs/errors), [spend limits](https://console.groq.com/docs/spend-limits), [billing FAQs](https://console.groq.com/docs/billing-faqs), [your data](https://console.groq.com/docs/your-data), [community request for a usage API](https://community.groq.com/t/add-api-endpoint-to-fetch-billing-and-usage-data/378).

## Groq: measured (2026-11-10, owner's key, from Brazil)

The scripts and raw responses aren't in the repo. About 1 h 45 min of audio was sent in total.

### Headers on `/audio/transcriptions` (not on `/models`)

| Header | Seen |
|---|---|
| `x-ratelimit-limit-audio-seconds` | 7200 |
| `x-ratelimit-remaining-audio-seconds` | 7185 after 15 s, 7126 after 60 s more, … |
| `x-ratelimit-reset-audio-seconds` | 7.5s after 15 s used; 2m30.5s after 301 s used |
| `x-ratelimit-limit-requests` / `remaining` / `reset` | 2000 / 1999 / 43.2s |
| `x-groq-region` | `bra` on transcriptions (`dls` on `/models`) |

- **The audio headers are undocumented.** They report the hourly limit (7,200 s). Nothing reports the daily limit (28,800 s).
- **The allowance refills continuously:** 2 audio seconds per second (7,200 per hour). The reset values match exactly (15 s used → 7.5 s; 301 s → 150.5 s). Requests refill the same way (86,400 s / 2,000 = 43.2 s each).
- **The account was on the free plan:** its 429 says "Upgrade to Dev Tier" (see below). What a Developer plan's headers show is still to check.
- **The response body:** `task`, `language`, `duration`, `text`, `words`, `segments`, `x_groq.id`. There is no `usage` field, but `duration` is enough to count usage locally.

### Speed

- 15 s: 0.6–0.8 s; 60 s: 0.9 s; 5 min (9.6 MB WAV): 1.9 s, upload included.
- 30 min as one request (AAC, 7.4 MB): 4.5 s. The same 30 min as three 10-minute requests in parallel (2.5 MB each): 2.3 s.

### Word timings vs. Parakeet (Podcast B, 20:00–25:00, PT-BR)

Compared with the M1 Parakeet transcript of the same excerpt (`local/owner-checks/m1/`).

| | Groq | Parakeet |
|---|---|---|
| Words | 679 | 679 |
| Word length: median / 95th percentile / max | 0.26 / 1.24 / **3.76 s** | 0.24 / 0.80 / 1.68 s |
| Words longer than 1 s | **48** | 14 |

- 632 words aligned by text. Groq's start minus Parakeet's: median −0.09 s; 95th percentile of the absolute difference 0.76 s; 91 of 632 (14%) differ by more than 0.3 s.
- **Whisper's words stretch over the pauses next to them.** Captions would keep one word highlighted through a pause, and a trim could keep the silence after a word. Clamping words to the Silero speech regions should fix most of it (to verify with burned-in captions, as in M1).
- A 30-minute request and 10-minute requests both had words of 2.7–3.8 s, so the stretching doesn't depend on the request length.

### Audio format vs. accuracy (same 5 minutes)

Groq's output for the same audio is identical between runs (the FLAC transcript matched the WAV one word for word), so differences come from the encoding.

| Encoding (16 kHz mono unless noted) | Size per minute | 2.5 h | Words different from WAV |
|---|---|---|---|
| WAV | 1,920 KB | 288 MB | — |
| FLAC | 1,100 KB here; 2,200 KB on another minute of the same podcast | 165–330 MB | 0% |
| **AAC 32 kbps (our LGPL ffmpeg's `aac`)** | 242 KB | 36 MB | 1.8% |
| AAC 24 kbps | 182 KB | 27 MB | 2.5% |
| libopus 16 kbps (`-application voip`; Homebrew ffmpeg) | 118 KB | 17 MB | 1.9% |
| libopus 12 kbps | 89 KB | 13 MB | 1.8% |
| **ffmpeg's built-in `opus` encoder** (48 kHz, `-strict -2`), 16 or 32 kbps | 125–242 KB | — | **97%:** Groq returned 28 words, "E aí E aí E aí…" |

- **The differences are small but real.** An acronym lost a letter twice, two short phrases were dropped, and one word came back in its colloquial form. AAC and libopus lost the same spots, so these look like the places where Whisper is sensitive.
- **Our LGPL ffmpeg has no libopus**, and its built-in Opus encoder is unusable here even though the file plays fine locally.
- A 10-minute window is 2.4 MB in AAC 32 kbps, and 11–22 MB in FLAC (the free plan's limit is 25 MB).

### Groq's chunking example

The [Groq cookbook](https://github.com/groq/groq-api-cookbook/blob/b760ed85c2cdda698c03c57b9885e1e19cd1069b/tutorials/06-multimodal/audio-chunking/audio_chunking_code.py) splits audio into 600 s FLAC chunks with 10 s of overlap, sends them one at a time, merges them by the longest common text sequence at segment level (no word timings), and waits a fixed 60 s on a rate limit. Our `transcription/windowed.ts` already does the same job at word level: 600 s windows, 30 s of overlap, cut at the longest silence between words.

## The built pipeline, measured (2026-11-11, M5 Mac, owner's key)

How it works: v0.md M7 and `apps/desktop/src/main/transcription/cloud/`. Commands: `pnpm cli transcribe <file> --lang pt --engine groq`.

### 25 minutes (Podcast B, 10:00–35:00), Groq only

- **Speed:** 3 windows sent in parallel; the whole stage took 3–6 s, voice detection included. Parakeet alone took 42 s on the same file (RTF 0.028).
- **Words:** Groq 3,351, Parakeet 3,426. 93.8% of words match Parakeet's text.
- **Timing against Parakeet,** after clamping to speech regions (voice detection with 0.15 s minimum silence):
  - word starts: median difference 0.11 s, 95th percentile 0.61 s, 12% more than 0.3 s apart;
  - words longer than 1 s: 119 (3.6%), against Parakeet's 46 (1.3%); longest 2.56 s against 1.44 s.
  - Clamping helps but doesn't reach Parakeet's timing. The burned-in excerpts in `local/owner-checks/m7/` show whether it's good enough for captions.

### Three problems found and fixed while building

1. **A word kept twice at a window boundary.** 11 s before the end of a 10-minute request, Whisper timed a word at 617.86–619.64 s; the next window timed it at 620.32 s. A time cut between them, even in a real silence, kept both. Windows are now stitched by aligning their words by text in the overlap and switching at a run of three matching words about 5 s into the next window, where its timing is reliable. A time cut is the fallback.
2. **Scrambled word order.** Groq's word start times are out of order for 2–3% of words (three words in a row starting at 187.24, 187.46 and 187.30 s). Sorting by start swapped words within a phrase. Words now keep Groq's order, and a start that runs early is moved up to the previous word's.
3. **Word duplication across engines** didn't occur: switches between a Groq window and a Parakeet window read naturally.

### 2.5 hours (9,319 s) with little allowance left

- After about 1 h 45 min of earlier tests, the allowance was low. The run took **239 s**: Groq did 2 windows (1,260 s of audio), Parakeet 14 (8,509 s), working from the end.
- One 429 came back (`retry-after` 153 s): the saved allowance had been extrapolated too optimistically. The scheduler waited and Parakeet kept going.
- On this Mac Parakeet is fast (RTF 0.028), so it took most of the video. On the reference laptop (RTF about 0.4), the scheduler's test with the same allowance model gives about 22 minutes for 2.5 h with 1 h of allowance left, against 60 minutes locally.

### Free plan: using up the hourly allowance (2026-11-11)

Silent 600 s AAC files, sent one after another from a full allowance, until a 429. Silence is billed like speech.

- **Twelve requests went through** (7,200 s), each about 1.1 s. The 13th, asking for 600 s with 94 s left, got a 429 right away. A 60 s request then went through, and a 10 s one after it.
- **So a request is accepted only when it fits in what's left; there's no overdraft.** The scheduler already waits until a whole window fits.
- **A 429 isn't billed:** neither the allowance nor the request count went down. The 429 carries the same quota headers.
- **`retry-after` is exact:** 253 s = (600 − 94) / 2.
- **The 429 body:**

  ```json
  {"error":{"message":"Rate limit reached for model `whisper-large-v3-turbo` in organization `org_…` service tier `on_demand` on seconds of audio per hour (ASPH): Limit 7200, Used 7106, Requested 600. Please try again in 4m12.999999999s. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing","type":"seconds","code":"rate_limit_exceeded"}}
  ```

  "per hour (ASPH)" names the limit that was hit, and "Upgrade to Dev Tier" appears only on the free plan. The app doesn't need either: the hourly `retry-after` is at most about 5 min for a 630 s window, well under the 15 min that means the daily limit, and the 7,200 in the headers already shows the free plan.
- **The daily limit (28,800 s) wasn't reached.** Reaching it would mean another 45 min to 3.5 h of sending, depending on how Groq counts the day. Either answer is handled: a short `retry-after` makes the scheduler wait, and one over 15 min hands the rest to Parakeet.

### Reading the allowance without using it (2026-11-11)

Nothing does:

- **`GET /models` and `GET /models/{id}`** return no rate-limit headers at all.
- **A refused transcription** (no file, an empty file, a file that isn't audio: 400) returns only the request-count headers, and doesn't use a request. An unknown model (404) returns none.
- **So only a real transcription reports the audio allowance.** The cheapest is the 10 s minimum, which is what the key check sends.
- **The order of the form fields matters.** The audio allowance headers came back only with `file` before `model`. The app sends `file` first, and a unit test keeps it that way.

## Still to check

- What a Developer-plan account's headers show (does the 7,200 change?), and its requests-per-minute limit (20 on the free plan; no header reports it).
- What a daily-limit 429 looks like (`retry-after`, body).
- Whether a transcript that mixes Groq windows with Parakeet windows reads well (owner check: `local/owner-checks/m7/`).
- Word timing after clamping, by eye, with burned-in captions (owner check: same folder, the same moments as M1's Parakeet excerpts).
- Everything on Windows and on the reference laptop (the progress file's "Not verified on Windows" list).
- Upload time from a typical Brazilian home connection for a 2.5 h video (36 MB in AAC).
