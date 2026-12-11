# VeroClip — Plan

Started 2026-11-05 · Restructured 2026-11-06 · Open source since 2026-11-30 (D-027)

This is the current spec: what we're building. The reasoning behind decisions is in [DECISIONS.md](DECISIONS.md), and unresolved items are in [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md). [README.md](README.md) explains how these docs are maintained.

**Tags:** `(D-001)` means decided. `(open: Q-001)` means unresolved. Untagged text is the baseline from the first plan: the current direction, built as written unless someone reopens it.

## 1. Summary

**VeroClip** (D-001) is a free, open-source desktop app for Windows and macOS, licensed under the AGPL-3.0 (D-027). It turns long videos (podcasts, interviews, talks) into short vertical clips. It finds the best moments with AI, reframes 16:9 to 9:16, adds animated word-by-word captions, and exports ready-to-post files.

**Bring your own key (BYOK).** The user supplies their own LLM API key, or runs a local model through Ollama. VeroClip has no server and no account; nothing in it is paid (D-027).

**Why desktop, not web.** For a clip tool, the AI calls are the cheap part. The expensive parts are video upload, storage, GPU rendering, and bandwidth. Running every heavy step on the user's machine removes all of them: the video never leaves the computer, and the app costs nothing to run no matter how much video people process.

**Developer context.** The owner is a React/TypeScript and React Native developer. The stack below was chosen to fit that skill set.

## 2. Principles

- **A one-click installer for non-technical creators.** No Docker, no servers, no terminal.
- **All processing local.** The video never leaves the user's machine; only transcript text goes to the LLM, plus the audio when the user turns on cloud transcription (D-025).
- **One API key for clip finding, or none with a local model.** A second, optional key makes transcription fast on slow machines (D-025).
- **Windows is a first-class platform,** and the UI is in English and Portuguese (PT-BR) from the first build (D-006).
- **Fine reframing control:** speaker-aware layouts plus a manual crop editor per segment.

## 3. Platform

- **Form factor:** downloadable desktop app.
- **Framework:** Electron with React and TypeScript (D-009). Electron ships the same Chromium on Windows and macOS, which the video editor relies on: `requestVideoFrameCallback`, H.264 preview playback, MediaPipe WASM. Don't switch to Tauri to save size; D-009 covers why.
- **Security basics:** Electron fuses on in packaged builds (`RunAsNode`, `EnableNodeOptionsEnvironmentVariable` and `EnableNodeCliInspectArguments` off; asar integrity on), the UI served from a custom protocol, and no Node access in the renderer.
- **Memory:** the target machine has 8 GB of RAM, and Electron's baseline is higher than a native app's. Keep heavy work out of the main process: ffmpeg runs as a separate executable, and transcription (sherpa-onnx) runs in an Electron utility process. Watch memory use on the reference laptop.
- **Platforms:** Windows and macOS in v1. Most target users are on Windows. Build and test both platforms continuously from the first week, never as a port at the end.
- **Orchestration:** the Node main process runs a local job pipeline. Each stage writes its result to a file in a per-project folder (transcript.json, faces.json, clips.json, layout.json, and so on). Results are cached by source-file hash, so a crop edit re-runs only the render, not transcription or AI.
- **Native binaries:** bundle ffmpeg and sherpa-onnx's Node bindings for transcription (D-021). sherpa-onnx is a native module: unpack it from the app archive (`asarUnpack`) and sign it. yt-dlp and the JavaScript runtime it needs aren't bundled: they're the link-import add-on, downloaded on demand (§4, D-028). Do **not** bundle Python. Python/PyTorch tools (pyannote, WhisperX, TalkNet) are excellent but are the biggest time sink in this space. yt-dlp's standalone executable has Python inside, but to us it's a sealed program we call, not a Python environment we maintain.
- **Key storage (D-035):** each API key in its own file in the data folder's `Secrets` folder. On Windows it's encrypted with Electron `safeStorage` (DPAPI, which never asks the user anything). On macOS it's plain text that only the user can read (mode 0600), because `safeStorage` there goes through the Keychain, which asks for the login password after every update of an app without a Developer ID signature (Q-022).
- **No server of ours (D-027).** Clip finding talks to the user's own AI provider or Ollama, and cloud transcription to the user's own Groq account. Models download from their upstream releases, pinned with checksums. Installers and update feeds are published on GitHub Releases (§6).

### Diagnostics and privacy (D-017)

- **Local logs, always:** rotating log files on the user's machine. An "Export diagnostics" button bundles the logs, system info (OS, CPU, GPU, RAM), the encoder detection results and a random install ID into one file that users attach to bug reports.
- **Crash and error reports (v1)** go to Sentry, using its Electron SDK: JavaScript errors in the main and renderer processes, native crashes, and pipeline stages that fail.
  - **Opt-in:** off by default. First run asks once, and settings has a switch.
  - **Scrubbed before they leave the machine** (Sentry's `beforeSend` hook, with default PII off and IP storage disabled):
    - no transcript text, video or file names, or API keys;
    - the user's home folder is replaced with `~`, so `C:\Users\João\…` never reveals a name.
  - Reports carry the random install ID, so a user can point to their own reports from a bug report.
- **No usage analytics** and no performance data sent anywhere. How Parakeet (D-021) performs on real hardware comes from the reference laptop and from what users share in bug reports.

### Repository layout (D-019)

One monorepo, using pnpm workspaces:

- `apps/desktop`: the Electron app, with the pipeline (ffmpeg, sherpa-onnx, yt-dlp, the job runner) in its main process.
- `packages/core`: domain types and pure logic (time mapping, crop math, the layout planner).
- `packages/clip-finder`: the clip-finding module. It's platform-neutral: no Node, Electron or DOM APIs. It also holds the versioned prompt and the eval command (D-018), which runs only on developer machines.
- `packages/captions`: caption templates as data, the ASS generator and the bundled fonts (D-013).
- `packages/i18n`: the EN and PT-BR strings (D-019).
- `apps/website`: the project's website, plain HTML and CSS (D-037).

### Tooling and libraries (D-019)

- **Desktop app:**
  - electron-vite (builds);
  - electron-builder (packaging and electron-updater);
  - React and TypeScript;
  - Tailwind CSS + shadcn/ui (Radix underneath), with lucide icons;
  - TanStack Router in memory mode, for the few screens: projects, editor, settings and onboarding;
  - zustand + zundo for editor state and undo.
- **Translations:** i18next + react-i18next. Strings live in `packages/i18n`.
- **App ↔ main process:** a small typed bridge we write ourselves:
  - the preload script exposes typed functions;
  - the types are shared;
  - every message is validated with zod in the main process.

  The renderer never gets direct Node or file access.
- **Validation:** zod everywhere: IPC messages, the AI's JSON output, settings and stored files.
- **Tests:**
  - Vitest in every package.
  - Playwright for Electron: a few smoke tests (import a short fixture video → clips → export) on Windows and macOS CI.
  - Pipeline fixture tests: run the CLI pipeline on 2–3 short videos and compare the output JSON with saved results.
- **Lint and format:** Biome. TypeScript is strict everywhere.

### Local storage (D-019)

- **Project folders hold the pipeline results** as files: transcript.json, faces.json, clips.json, layout.json and so on (see Orchestration above).
  - Each folder also has a `project.json` manifest (name, source, creation date), so a project folder is self-contained and portable.
  - Files are written atomically: write a temporary file, then rename it.
- **One SQLite database in the app's data folder** holds:
  - the project index: ID, name, folder path, source hash, dates, thumbnail and status;
  - settings, in a key-value table;
  - later, a cross-project clip library.

  API keys never go there; they stay in the key store (§3, D-035).
- **The database is an index, not the source of truth.** If it's lost or corrupted, the app rebuilds it by scanning the project folders' manifests.
- **Access:** only the main process opens the database. The renderer goes through the typed bridge.
- **Library:** use Node's built-in `node:sqlite` if the Electron version we ship exposes it (check this first; unverified). Otherwise use better-sqlite3, a native module: rebuild it for each Electron version, OS and architecture, unpack it from the app archive (`asarUnpack`), and sign it.
- **Schema:** Drizzle. Its migrations are bundled with the app and run at startup, after a backup copy of the database file. Drizzle has no `node:sqlite` driver yet, so its `sqlite-proxy` driver wraps `DatabaseSync`.

## 4. Pipeline and models

Only two stages can touch the cloud: clip finding, which sends transcript text only, and transcription, which sends the audio only when the user turns on cloud transcription (D-025).

| # | Stage | Model / tool | Where it runs | Output |
|---|---|---|---|---|
| 1 | Ingest | ffmpeg; yt-dlp for links (D-015) | Local | 16 kHz mono WAV + a 360p H.264 copy of the video for analysis and preview |
| 2 | Speech detection | Silero VAD (small ONNX model) | Local | Speech and silence regions |
| 3 | Transcription | NVIDIA Parakeet v3 (int8) via sherpa-onnx, word timestamps, audio split at the silences found in stage 2 (D-021). Optional: Groq's Whisper with the user's key, for slow machines (D-025) | Local by default | Every word with start/end time |
| 4 | Speaker diarization: **not in v1** (D-014) | Later: sherpa-onnx diarization (has Node bindings, no Python) | Local | Who spoke when |
| 5 | Clip finding | The user's LLM through the Vercel AI SDK (OpenAI, Anthropic, Gemini, OpenRouter, Ollama) | User's key, or local with Ollama | Clip list with ranges, scores, titles, hooks, keywords |
| 6 | Shot detection | ffmpeg scene filter. Upgrade: TransNetV2 (ONNX) | Local | Camera cut timestamps |
| 7 | Face tracking | YuNet in onnxruntime-web (WASM) for the Everyone focus; MediaPipe Face Landmarker (JS/WASM) for Speaker clips (D-026) | Local | Face positions per frame; mouth openness (`jawOpen`) on Speaker clips |
| 8 | Layout planning | Our own code, no model | Local | layout.json: crop plan per segment |
| 9 | Captions | Our own code | Local | Styled ASS subtitle file |
| 10 | Render | ffmpeg + hardware encoder | Local | Final MP4 |

**Transcription (D-021):**
- **Parakeet is the only local engine in v1.** One pass produces the transcript for both clip finding and captions.
- **Languages:** Parakeet covers 25 European languages, including English, Portuguese and Spanish. At import, the user picks the video's language (default: the last one used).
  - Languages Parakeet doesn't support are shown as "requires a cloud speech-to-text key". Processing them without a key isn't possible in v1. v0 keeps them disabled even with a key, until caption fonts and right-to-left text are checked (D-025).
- **Word timings:** sherpa-onnx returns timestamps per token. Group them into words, and check in build step 1 that they're precise enough for word-by-word captions.
- **Keep the engine behind one interface** (audio in, words with timings out). If Parakeet's results disappoint, whisper.cpp is the fallback plan, which would be a new decision.

**Cloud transcription (D-025):**
- **Opt-in, with the user's own Groq key** (whisper-large-v3-turbo). Only the audio is sent. Parakeet stays the default.
- **One OpenAI-compatible client** (base URL, model, key), so moving to another Whisper host is a configuration change.
- **The same windows as local transcription** (10 minutes, overlapping), each sent as AAC at 32 kbps, 16 kHz mono. Never use ffmpeg's built-in Opus encoder: Groq can't transcribe its files.
- **Words are clamped to the speech regions** from stage 2, because Whisper stretches words over pauses. A window that comes back as a repetition loop is retried once, then transcribed locally.
- **The whole video by default:** Groq takes the windows its allowance covers (read from its audio-quota headers), and Parakeet works from the end of the video meanwhile. Users can choose to process only part of a video. Details: [v0.md](v0.md) M7 and [design.md](design.md).

**Efficiency:** run stages 6–7 only on the clip ranges the LLM picked (plus padding), not the whole video. Ten 60-second clips is a few thousand frames instead of tens of thousands for a one-hour video.

### Import from a link (D-015, D-028)

- Users can paste a link instead of choosing a file. The app downloads the video with yt-dlp into the project folder. From then on it's treated exactly like a local file.
- **The link-import add-on (D-028):** yt-dlp and Deno aren't in the installer. The first time someone imports a link, the app offers to download them; Settings → Link import also installs, updates, repairs and removes them.
  - **What it downloads:** yt-dlp's official "onedir" build and Deno, the JavaScript runtime yt-dlp needs for YouTube (Electron itself can't be the runtime, because its `RunAsNode` fuse is off, §3). Both come from their GitHub releases, about 93 MB on macOS and 67 MB on Windows.
  - **Pinned and checked:** the app carries each zip's version, size and SHA-256. Downloads resume after a dropped connection; a file that doesn't match is thrown away.
  - **Run before use:** a new copy is assembled beside the current one in the app's data folder (`Tools/link-import/`), and both tools must start and report their versions before it replaces the old copy. A failed install or update never breaks a working copy.
  - **Updates without an app release:** "Check for updates" installs yt-dlp's latest release, verified against yt-dlp's own `SHA2-256SUMS`. Deno follows the app's pin.
  - **Errors** each say what happened and what to do: the download failed (try again, it resumes), the tools were blocked from starting (an antivirus), the add-on is in use (wait for the current link import), not enough disk space. Facts and sources: [research/url-import.md](research/url-import.md).
- **Keep yt-dlp current:** YouTube changes often, and yt-dlp releases fixes often. When a link stops working because the site changed, the failed project offers "Update yt-dlp and try again" (the same update as Settings → Link import, then the import runs again); CI still watches yt-dlp releases to move the app's pin forward.
- **Sites:** YouTube is the tested target. Other sites yt-dlp supports are best-effort.
- **Quality:** by default the best available up to 1080p; a setting allows up to 4K. Any codec is fine, since ingest makes its own analysis and preview copy.
- **Speed:** download the audio first, so transcription starts while the video is still downloading.
- **Not in v1:** signing in to sites, and whole playlists or channels.
- **The video stays in the project:** there's no "save video" button.
- **Rights:** before the first link import, the user confirms they have the rights to use the content.

### Clip finding (the core of product quality)

1. Split the transcript into numbered sentence lines, formatted like `[0042 | 12:31.4] sentence text`.
2. Ask the LLM for structured JSON (zod schema via the AI SDK). For each clip: start line, end line, score 0–100, title, hook line, a one-line reason, and 2–3 keywords to highlight in the captions.
3. Post-process in code:
    - Snap the start to a sentence beginning right after a pause, and the end to a sentence end.
    - Enforce the clip length range (roughly 15–90 seconds; tune per output target).
    - Drop clips that overlap another by more than half.
4. For very long videos: a candidate pass over overlapping chunks, then a second LLM call to rank the finalists.

A mid-tier model from any provider handles this well (D-018). Most iteration time should go here: reframing and captions are commodity, clip selection is the product.

**One clip-finder module:** numbered transcript lines go in, a validated clip list comes out, behind one runner interface. The app runs it with the user's key or Ollama. Post-processing (step 3) always runs locally in the app.

**Model settings are free-form.** The user can type any model ID and set a custom API base URL (OpenAI-compatible endpoints included). Suggested presets are fine, but never only a hardcoded list: an older version has to keep working when a provider retires a model. Each provider keeps its own model and base URL, so switching providers never carries one provider's model, or a URL its key would go to, over to another. An empty model field means the provider's recommended preset.

- **Presets (D-018):** for each provider (OpenAI, Anthropic, Google), a "recommended" model and a "budget" model, chosen by the eval and updated with app releases. Ollama gets one suggested local model that runs on the 8 GB target laptop, `qwen3.5:4b`, also used when the model field is empty (D-034). Its clips are weaker than the cloud presets' and a one-hour transcript takes minutes; the README says so. Bigger local models are one typed model ID away.

### Measuring clip quality (D-018)

In v1, an AI judge is the only mechanism for measuring clip quality. Every change to the prompt, the model or the post-processing is run through the eval before it ships.

- **Test set:** about 15 fixed videos:
  - in English and PT-BR;
  - in different formats: two-person interview, solo talk, panel with 3+ people, lecture;
  - 20 to 120 minutes long.

  They're kept as a list of links plus a local cache, never committed to the repository.
- **The judge** reads each clip's transcript text, plus a little context before it, and scores it from 1 to 5 against a fixed rubric:
  - a hook in the first 3 seconds;
  - it makes sense on its own (no dangling "as I said before");
  - a payoff or clean ending;
  - interest: an insight, story, emotion or controversy;
  - clean start and end boundaries;
  - an appropriate length.
- **Comparing two versions** (prompt A vs. prompt B, model X vs. model Y): the judge also compares the two clip lists for the same video side by side and picks the better one. Side-by-side judgments are more reliable than absolute scores.
- **Coverage:** once per test video, the judge reads the whole transcript and lists the moments it would clip. That list is frozen, and each run reports how many of those moments it found.
- **Guarding against bias:**
  - The judge is a strong model from a different provider than the model under test, when possible.
  - The judge model and the rubric are pinned and versioned. Changing either means re-scoring the baseline.
- **Output:** one command (`pnpm eval` in `packages/clip-finder`) runs the test set with a given prompt and model. It prints the scores per video and in total, and the difference from the last saved baseline.

### Captions (D-013)

- **Renderer:** ASS subtitle files, burned in by libass during the same ffmpeg render pass. No Remotion.
- **Templates are data, not code.** Each template is a plain definition:
  - fonts, sizes, colors, outline and shadow;
  - position (vertical and horizontal; the block is kept inside the frame's margins), and how many words are visible at once;
  - the animation of the active word: color change, pop/scale, or a box behind it.
  - optionally, a color for the clip's keywords (from clip finding). **No built-in template uses it** (owner, 2026-11-09): a second color next to the spoken word's reads as noise. The Style tab can turn it on.

  A generator turns a template plus the word timestamps into an ASS file. Keep the template format independent of ASS, so a different renderer could use the same templates later (for example our own canvas renderer for richer templates).
- **Candidate v1 templates (3–5),** all achievable in ASS:
  - a karaoke highlight;
  - a pop on the active word;
  - one word at a time;
  - a boxed highlight: a rounded box drawn with ASS vector drawing, which needs the text measured from the bundled font's metrics (for example with fontkit);
  - clean two-line captions.
- **Emoji (optional in v1):** libass doesn't render color emoji well. If templates use emoji, ffmpeg overlays emoji images at their timestamps.
- Bundle the caption fonts and pass the font folder to the renderer. Don't rely on system fonts.
- Filler-word and silence removal come almost free from the word timestamps.

### Rendering and encoders (D-012)

- **ffmpeg is an LGPL build.** It's compiled without `--enable-gpl` and `--enable-nonfree`, and shipped as a separate executable the app calls, never linked into the app.
  - No libx264, x265 or any other GPL or non-free library.
  - Audio uses ffmpeg's built-in AAC encoder.
  - libass, used to burn in captions, has a permissive license, so it's fine.
- **Encoder selection:** at first launch, detect a working hardware encoder with a tiny test encode: VideoToolbox (macOS), NVENC (Nvidia), QSV (Intel) or AMF (AMD).
  - **Fallback on Windows:** the Media Foundation encoder (`h264_mf`).
  - **On macOS,** VideoToolbox is always available.
  - **When an export's encode fails, or stalls** (no progress for 2 minutes), the clip is rendered again with the next candidate that passes a test encode. If the failed encoder fails its test encode too, detection runs again, so later exports use the new one; a failure the test can't reproduce stays with that clip. Built 2026-12-05 (`render/fallback.ts`, `pipeline/media.ts`).
- **Fallback quality:** benchmark the quality of `h264_mf` when it falls back to software encoding, and tune its bitrate (build step 3).
- **Windows N editions** ship without Media Foundation until the Media Feature Pack is installed. Detect this and tell the user how to install it. Built: when no encoder works on Windows and `mfplat.dll` is missing, the export error and Settings → System say to add the Media Feature Pack from Windows' optional features.
- **Compliance:**
  - Publish the exact ffmpeg source and our build script next to each release.
  - Show the LGPL notice and a link to the source in the app's About/Licenses screen.
  - Leave ffmpeg's license headers untouched.
- **Builds (D-030):** our own build scripts for both OSes, from pinned sources: `build-macos.sh`, and `build-windows.sh` cross-compiled with MinGW-w64 (in CI on Linux). Both have the same short list of libraries (libass, FreeType, HarfBuzz, FriBidi, dav1d; on Windows also zlib and the NVENC, AMF and oneVPL interfaces) and no external software video encoder. `verify-windows.mjs` fails a Windows build that links any other library or imports a non-system DLL. Prebuilt downloads don't fit: the macOS ones are GPL, and the Windows ones bundle dozens of libraries, software H.264/HEVC encoders among them. Sign every bundled executable (§6).

## 5. Reframing and the crop editor

### Reframing algorithm

The core idea: treat vertical cropping as editing decisions, not continuous tracking. Split each clip into segments wherever the camera cuts or the speaker changes. Each segment gets one layout and one crop position, the way a human editor would choose.

- **Crop window:** full source height; width = height × 9/16 (608 px on a 1080p source). 4K sources crop cleanly. 1080p sources upscaled to 1080×1920 look slightly soft; that's the limit of upscaling.
- **Segments:** shot cuts plus speaker turns. Require at least 1.5–2 seconds before switching speakers, to avoid ping-ponging.
- **Layout rules per segment:**
    - One face → crop on that face.
    - Two faces close enough to fit in one window → a single crop containing both.
    - Two faces far apart → crop on the active speaker, but only when the signal is clear (see below). Otherwise split screen.
    - Rapid back-and-forth between two speakers → split screen (two crops stacked).
    - No faces (screen share, slides, B-roll) → "fit": the full frame scaled to output width over a blurred copy of itself.
- **Active speaker (D-014):** no diarization in v1, so it comes from video and audio only.
    - **Signal:** each face's mouth movement (`jawOpen` variance) during speech regions from the VAD (stage 2), compared with that face's own baseline.
    - **Switch only when sure:** cut to a speaker only when their face clearly leads over a sustained stretch. When the signal is unclear, never guess; use a safe layout:
        - both faces fit in one window → one crop containing both;
        - otherwise → split screen;
        - one face clearly dominant (the other is small, at the edge or in profile) → crop on the dominant face.
    - A wrong cut looks worse than no cut. If build step 2 shows the detector misfires too often, ship v1 with safe layouts only.
- **Speaker data is optional (D-014):** transcript words carry an optional `speaker` field, and the layout planner accepts speaker turns from any source: the video-only detector now, diarization later. Adding diarization later means filling those fields, mapping speakers to faces (the starting design is in [research/diarization.md](research/diarization.md)), and adding speaker labels to the clip finder's transcript lines. It doesn't mean restructuring the pipeline.
- **Position:** use the median face position within a segment, so the frame is perfectly still. Add a slow eased pan only when the face leaves a central dead zone.
- **ffmpeg mechanics:** the crop filter's x position accepts a per-frame time expression, so cuts and pans happen in one render pass. Split screen = two crops + vstack. Fit = scale + blurred background overlay.
- **Other aspect ratios:** 1:1 and 4:5 use the same plan with a different window width, so feed formats come almost free.
- **Time limit (owner, 2026-12-05):** each clip's face analysis gets 30 s plus 2 s per second of clip, more than 10 times what the low-end Windows laptop needs ([research/reframing.md](research/reframing.md)). A clip that runs out of time, or whose analysis goes 90 s without progress, keeps the default centered framing, and so do the clips left in that run: the computer is the problem, not the clip. The Clips screen says so ([design.md](design.md) §3); an editor re-plan says so and changes nothing.

### Clip and layout data model

- **A clip is an ordered list of kept source ranges (D-023),** for example `"ranges": [[612.4, 640.1], [645.8, 671.0]]`. Removing a sentence in the middle (the Trim panel, [design.md](design.md)) splits a range, and the gap becomes a cut.
- **All stored times are source-video seconds:** words, shots, layout segments and caption timing. One mapping function in `packages/core` turns source time into output time from the kept ranges. The editor timeline, the preview, the caption generator and the render all use it.

Layout segments are plain data with normalized coordinates (0–1), independent of resolution:

```json
{ "start": 12.4, "end": 18.9, "layout": "single",
  "crops": [{ "cx": 0.68, "cy": 0.5 }], "source": "auto" }
```

`source` becomes `"user"` when the user edits a segment. Re-running the automatic pass must preserve user-edited segments.

### Manual crop editor

The automatic crop is the default; the user can correct any segment. The editor's screens and panels (Trim, Reframe, Captions, the timeline) are specified in [design.md](design.md) (D-023). Expect the auto pass to be right for most podcast and talking-head content, and weaker on gaming, sports, and screen recordings.

- **Source view:** the 16:9 frame with a draggable crop rectangle locked to the output aspect ratio.
- **Output preview:** the same `<video>` element in a vertical container with `object-fit: cover` and `object-position: P% 50%`, where P = crop left edge ÷ (source width − crop width). Punch-in zoom uses `transform: scale()`. GPU-accelerated, real time; ffmpeg runs only on export.
- **Timeline:** segments as blocks, playhead, scrubbing, split at playhead, draggable segment boundaries that snap to camera cuts and word boundaries. A custom div-based timeline is enough. This is the largest UI piece (about a week to feel good).
- **Per-segment controls:** change layout (single / split / fit), reset to auto, apply a fix to every segment in the same camera shot.
- **Playback sync:** use `requestVideoFrameCallback` to look up the current segment every frame, not `timeupdate`.
- **Preview/export parity:** one shared function turns the normalized plan into pixel crop values. Both the CSS preview and the ffmpeg command builder use it. Round to even pixel values (H.264 rejects odd dimensions).
- **Smooth scrubbing:** encode the 360p preview copy with a keyframe roughly every 0.5 s, always as H.264 (Chromium can't play ProRes and some iPhone HEVC files).
- **Split-screen editing:** two windows on the source view, each mapped to the top or bottom half of the output.
- **Undo/redo:** keep the plan as plain immutable data from day one (for example zustand + zundo, or immer patches).
- **Caption preview:** JASSUB, libass compiled to WebAssembly, draws the same ASS file over the preview video. The preview and the export then share one engine (D-013). If JASSUB is too slow for fast word-by-word animation, fall back to HTML styled from the same template data, where a close match is enough.

**Effort estimate (rough):** a usable version (drag per segment, live preview, segment list, reset) takes a few days. A polished editor (full timeline, split-screen editing, zoom, undo, shortcuts, waveform) takes about 2–3 weeks.

## 6. Distribution

VeroClip is free and open source (D-027). Its code is licensed under the AGPL-3.0-or-later; bundled components keep their own licenses, and the app lists them on its About and Licenses screen, which also opens every license text (`THIRD_PARTY_NOTICES.txt`, installed next to the app and written at packaging time from what the bundles contain). The source lives in the public GitHub repository, and installers are published on GitHub Releases.

- **Auto-updates** via electron-updater's GitHub provider (D-020).
- **Signing (open: Q-022):**
  - **macOS:** Developer ID signing + notarization.
  - **Windows:** a code-signing certificate. SmartScreen reputation builds per file hash over time ([Microsoft code-signing options](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)).
  - Until builds are signed, the README and the release notes show how to get past the warnings: "More info → Run anyway" on Windows, and System Settings → Privacy & Security → "Open Anyway" on macOS (since macOS 15, right-click → Open no longer gets past it).
- **Sign every bundled executable and native module** (ffmpeg.exe and the sherpa-onnx libraries), not just the app. Unsigned helpers are the main cause of antivirus false positives. If Defender flags a build, submit it through Microsoft's file submission portal.
- **Releases carry their sources:** each release links the exact commit and the ffmpeg build scripts, and attaches the exact third-party sources: ffmpeg and the libraries built into it (D-012), and JASSUB with the FriBidi compiled into its WebAssembly.

### Releases and updates (D-020, D-029)

- **Version numbers follow SemVer** (`MAJOR.MINOR.PATCH`, D-029), starting at 0.1.0.
  - Before 1.0, new features or breaking changes bump the minor version (0.2.0), and fixes alone bump the patch (0.1.1). 1.0.0 comes when the app is considered stable; the plans' phase names (v0, v1) aren't version numbers.
  - The version lives in `apps/desktop/package.json`. CI embeds the exact release date in the build, and the app shows it next to the version.
- **Channels:**
  - **stable,** for everyone;
  - **beta,** opted into in settings ("Get beta versions"), plus the owner's machines and the reference laptop. Beta builds are GitHub pre-releases.
- **Promotion:** the same signed build goes to the beta channel first, then gets promoted to stable. No rebuild. Check how electron-updater's GitHub provider handles channels and pre-releases, and write the feed files with our release script if needed.
- **Staged rollouts:** stable releases go out through electron-updater's `stagingPercentage`: 10% → 50% → 100% over a couple of days. Between steps, watch the opt-in crash reports (D-017) and new issues. Urgent fixes, such as yt-dlp updates, may move faster.
- **Pulling a bad release:** the update feed is the kill switch. Point it back to the previous version to stop new installs, then ship a fixed, higher version (roll forward). Never push downgrades. Old installers stay downloadable.
- **Pipeline (GitHub Actions):**
  - **On a release tag:** build on Windows and macOS, sign and notarize, run the smoke tests on both, and publish the installers and feed files as a pre-release.
    - **Built** in `.github/workflows/release.yml` (2026-12-05), for now without signing (Q-022) or feed files (no auto-update yet). It drafts the pre-release with the installers, the exact third-party sources (`scripts/release/sources.mjs`, each checked against its pinned SHA-256) and their checksums, and the owner publishes it after installing both builds. `scripts/release/notes.mjs` writes the notes, naming each attached source.
  - **Promotion to stable** is a separate manual workflow.
  - **yt-dlp watcher:** a daily scheduled job checks yt-dlp's releases. When there's a new one, it opens a pull request that bumps the add-on's pinned version and runs a short YouTube import test (D-015, D-028). Users don't have to wait for it: the add-on can update itself.
- **Update behavior in the app:**
  - It checks at launch and every few hours, and downloads in the background.
  - It installs on quit, or when the user clicks "Restart to update". It never interrupts a running export.
- **Release notes:** short and user-facing, in EN and PT-BR. They're shown in the update dialog and on the GitHub release.
- **Schedule:** none fixed. Feature releases ship when ready, and patch releases whenever needed.

### Website (D-037, D-038)

- **One page in EN and PT-BR** (`apps/website/public`): what VeroClip does, how it works, the editor, the comparison with OpusClip and Klap, what leaves the computer, and an FAQ. It's the place to point people to; the README stays the reference for contributors.
- **Plain files, no build step,** at `https://veroclip.com/`: a Cloudflare Worker with static assets only (`apps/website/wrangler.jsonc`, D-038). `.github/workflows/website.yml` runs the site's tests and deploys when the owner pushes a change to the site, the README or the app's version. `www` redirects to the bare domain.
- **Collects nothing:** no cookies, no analytics, nothing loaded from other sites. Cloudflare's Bot Fight Mode and Web Analytics stay off for the domain, since they'd add a cookie and a script (D-038).
- **Readable by search engines and AI assistants:** each page has its title, description, canonical and language links, Open Graph images, and JSON-LD (the app, the source code and the FAQ); `sitemap.xml`, `robots.txt` and `llms.txt` (a Markdown summary for language models) sit next to the pages.
- **Stays true:** the demos show only what the app does; competitor prices are dated and sourced. `apps/website/test/site.test.ts` checks links, the download version, the FAQ's structured copy, that both languages match, and the costs against the README.
- **Each release** updates the download links and `softwareVersion` in both pages.

## 7. Cross-platform considerations

### Performance on typical hardware

- Target hardware: a mid-range Windows laptop with integrated Intel graphics and 8 GB of RAM, not an Apple Silicon Mac.
- Transcription runs Parakeet (int8) on the CPU through sherpa-onnx (D-021). There's one model, so no first-launch benchmark is needed to choose a model size.
- Don't bundle models in the installer. Download them on first launch with a progress bar, from their upstream releases (pinned to a commit, with checksums; D-027). Store them in `%LOCALAPPDATA%` on Windows (app data on macOS), not Program Files.
- Parakeet's Brazilian Portuguese quality is unknown. Build step 1 tests it on Brazilian accents before anything else is built on it.
- The optional cloud transcription key (Groq, D-025) is the escape hatch for slow machines and, from v1, for languages Parakeet doesn't support.

### Windows paper cuts

- **ffmpeg path escaping:** the subtitles filter breaks on Windows paths because of the colon in `C:`. Set the working directory to the job folder and pass relative filenames.
- **Accented paths:** include folders like "Área de Trabalho", "Vídeos", and `C:\Users\João` in test fixtures from day one.
- **Fonts:** always bundled, never from the system.
- **Install:** per-user, so no admin prompt.

### Build and test setup

- GitHub Actions with Windows and macOS runners; each platform builds on its own OS.
- A real mid-range Windows laptop with integrated graphics, running real videos weekly. CI VMs don't reveal GPU quirks or real-world slowness.

### Languages (D-006)

- **For people anywhere** from the first release.
- **UI languages:** English is the default and source language, and PT-BR ships from the first build. Set up internationalization from day one: no hardcoded user-facing strings.
- **Language selection:** the app picks PT-BR when the OS language is Portuguese and English otherwise; the user can switch in settings.
- **Everything users see in the app is bilingual,** and so are the release notes.

## 8. v1 scope and build order

### In v1

- Local file import.
- Transcription.
- Scored clip suggestions.
- Reframing with single, split-screen, and fit layouts.
- 3–5 caption templates.
- Editor: transcript-based trimming with cuts inside clips, caption text and style, crop and layout per segment ([design.md](design.md), D-023).
- Batch export in 9:16, plus 1:1 and 4:5.
- Import from a link via yt-dlp (D-015).

### Out of v1

- AI B-roll.
- Auto-posting to TikTok, Instagram, and YouTube (OAuth app reviews alone take weeks).
- Teams, workspaces, and cloud sync.
- Dubbing.
- Speaker diarization (D-014). Active-speaker detection uses video and audio only.

### Build order

- **v0 (D-022):** steps 1–4 below, plus link import and cloud transcription (D-025), built as the milestones in **[v0.md](v0.md)**. No auto-updates, signing or crash reports yet.
- **v1:** steps 5–6, plus what v0 leaves out (see v0.md §2).

1. **Headless CLI pipeline:** first, verify Parakeet on the reference laptop (speed, PT-BR accuracy, word-timing precision); bad results reopen D-021. Then: ingest (a file, or a link via yt-dlp: D-015) → transcribe → LLM clip selection → clip timestamps. Build the eval (D-018) and run the test set until the picks score well. Choose the "recommended" and "budget" presets for each provider.
2. **Reframing:** shot detection, face tracking, active speaker, layout plan, rendered with ffmpeg. Measure how often the active-speaker detector cuts to the wrong person on wide-shot podcasts with microphones; this decides whether it ships on or off (D-014).
3. **Captions and encoders:** ASS generation, bundled fonts, hardware encoder detection and fallbacks.
4. **Electron app:** UI shell (D-019), project management with the SQLite index, crop editor, timeline, diagnostics (local logs and the diagnostics export; opt-in crash reports in v1: D-017).
5. **Shipping:** the release pipeline and channels (D-020), packaging, signing for both OSes (Q-022), auto-updates, first-run model download, opt-in crash reports (D-017).
6. **Project documents (D-031):** CONTRIBUTING.md (contributions under the AGPL, no CLA), SECURITY.md, CODE_OF_CONDUCT.md, issue forms, and the README in English with a full Brazilian Portuguese copy, README.pt-BR.md (D-036). Support goes through GitHub issues.
