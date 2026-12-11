# Decisions

This is an append-only log. See [README.md](README.md) §2–§3 for how to add or supersede entries. The current spec lives in [PLAN.md](PLAN.md).

**Status values:** `Accepted` · `Superseded by D-xxx` · `Partially superseded by D-xxx` (the status line says which parts still stand) · `Reverted` (dropped, with nothing replacing it)

IDs are never reused, so some numbers are missing.

## Template

```markdown
## D-xxx · <short title>

- **Date:** YYYY-MM-DD
- **Status:** Accepted
- **Resolves:** Q-xxx (if any) · **Supersedes:** D-xxx (if any)
- **Context:** the problem and the constraints that mattered.
- **Decision:** what we chose, in one or two sentences.
- **Alternatives:** what else was on the table, and why it lost.
- **Consequences:** what this commits us to, what it rules out, and which PLAN.md sections changed.
```

---

## D-001 · Product name: VeroClip

- **Date:** 2026-11-06
- **Status:** Accepted
- **Context:** The first plan listed the product name as an open question. The owner now refers to the product as VeroClip.
- **Decision:** The product is named **VeroClip**.
- **Alternatives:** None recorded.
- **Consequences:** The name is used for the app ID, the installer names and the repository. A trademark search hasn't been done yet. PLAN.md §1 was updated.

## D-002 · Structure of the planning docs

- **Date:** 2026-11-06
- **Status:** Accepted
- **Context:** All decisions, rationale, research notes and open questions lived in one first-plan file. Planning should end in a spec clean enough to start the build from a single prompt.
- **Decision:** Split the docs into PLAN.md (the what), DECISIONS.md (the why), OPEN-QUESTIONS.md (the not yet) and `research/` (dated facts). The rules for maintaining and growing them live in README.md.
- **Alternatives:**
  - Keep the single file. Rejected: debate, rationale and spec get mixed, and the build prompt would inherit that noise.
  - One file per decision (full ADR folder) from day one. Rejected as overhead for now; README.md §6 allows moving to it when DECISIONS.md grows.
- **Consequences:** PLAN.md started as the first plan's content, restructured and tagged.

## D-006 · English UI by default, PT-BR from day one

- **Date:** 2026-11-06
- **Status:** Accepted
- **Context:** The first users speak Portuguese, but VeroClip is meant for people anywhere.
- **Decision:** The UI ships in English, the default and source language, with PT-BR translations from the first build.
- **Alternatives:** PT-BR only at first. Rejected: the owner wants a worldwide audience from day one.
- **Consequences:**
  - Everything users see in the app comes in both languages, and there are no hardcoded user-facing strings.
  - PLAN.md §2 and §7 were updated.

## D-009 · Framework: Electron confirmed

- **Date:** 2026-11-07
- **Status:** Accepted
- **Resolves:** Q-007
- **Context:** The first plan chose Electron for speed of delivery, and the owner reopened the question. Tauri was compared on app size, memory use and development cost.
- **Decision:** Electron with React and TypeScript.
- **Alternatives:** Tauri. Its real advantages: a smaller app and lower memory use (mostly on macOS, since WebView2 on Windows is Chromium too). Rejected because:
  - The owner would need Rust for the backend.
  - The video editor would run on two different browser engines (WebView2 on Windows, WKWebView on macOS).
  - Node-only pieces of the plan would need replacing: AI SDK calls routed around CORS, sherpa-onnx, the updater and key storage.
  - The app's size barely matters next to 0.5–1.5 GB of model downloads.
- **Consequences:**
  - The editor is built and tested against one engine, Chromium.
  - The app's baseline memory use is higher, so heavy work stays in separate native processes, and memory is watched on the 8 GB reference laptop.
  - PLAN.md §3 was updated.

## D-012 · ffmpeg: LGPL build with OS and hardware encoders, no libx264

- **Date:** 2026-11-07
- **Status:** Accepted
- **Resolves:** Q-008
- **Context:**
  - ffmpeg is LGPL, but enabling GPL parts such as libx264 puts all of ffmpeg under the GPL. We run ffmpeg as a separate program.
  - Every target OS ships an H.264 encoder (VideoToolbox, Media Foundation), and most machines also have a GPU encoder. On the target laptops they're faster than a software encoder.
- **Decision:**
  - Ship an LGPL build of ffmpeg, without `--enable-gpl` or `--enable-nonfree`, as a separate executable.
  - Encode H.264 with OS and hardware encoders: VideoToolbox, Media Foundation (`h264_mf`), NVENC, QSV and AMF. Encode audio with ffmpeg's built-in AAC encoder.
  - Follow ffmpeg's compliance checklist.
- **Alternatives:**
  - A GPL build with libx264, bundled as a separate executable. Its license is compatible with VeroClip's (D-027), but libx264 is a slow software encoder on the target laptops.
- **Consequences:**
  - The quality of the software fallback (`h264_mf` without a usable GPU encoder) has to be benchmarked and its bitrate tuned (build step 3).
  - Windows N editions need the Media Feature Pack, so the app detects it and guides the user.
  - The ffmpeg source and build script are published next to our releases, and the app shows the LGPL notice.
  - The macOS ffmpeg build is made by our own script.
  - PLAN.md §4 was updated.

## D-013 · Captions: ASS + libass, templates as data, JASSUB preview

- **Date:** 2026-11-07
- **Status:** Accepted
- **Resolves:** Q-009
- **Context:**
  - Captions are drawn in two places: the live preview in the editor, and the burned-in export, which has to be fast on 8 GB laptops even in batch.
  - Remotion offers unlimited design, but renders every frame as a browser screenshot, and its license isn't an open-source one.
  - Research: [research/captions.md](research/captions.md).
- **Decision:**
  - Render captions as ASS files, burned in by libass during the same ffmpeg pass.
  - Templates are renderer-independent data, turned into ASS by a generator.
  - The preview uses JASSUB (libass in WebAssembly) for parity with the export, falling back to HTML if it's too slow.
  - Emoji, if used, are overlaid as images by ffmpeg.
- **Alternatives:**
  - Remotion. Rejected: slow on the target hardware, not open source, and it adds a second browser and a second ffmpeg to the package.
  - Our own Canvas renderer. More design freedom, but we'd build the engine ourselves, and exports would be heavier. Deferred as a possible renderer for richer templates; the template data is designed so it could use them.
- **Consequences:**
  - Captions add almost nothing to export time.
  - The design vocabulary is limited: no color emoji (the image overlay is the workaround), no gradients, simple easing only.
  - Boxed highlights need text measurement from the bundled fonts.
  - JASSUB's performance with fast word-by-word animation has to be checked early in the editor work.
  - PLAN.md §4 and §5 were updated.

## D-014 · No diarization in v1; cautious video-only active-speaker detection

- **Date:** 2026-11-07
- **Status:** Accepted
- **Resolves:** Q-010
- **Context:**
  - Diarization works out from the audio who spoke when. Reframing uses it to cut to the right person, and the clip finder uses it to see who said what.
  - Running it locally adds another model to download and more processing time on the 8 GB target laptop, where transcription is already the bottleneck (Q-015). Its quality on podcasts with crosstalk is unproven.
  - Cloud transcription services often return speaker labels at no extra cost. With labels, active-speaker cuts are straightforward: the labels say *who* and *when*, and mouth-area motion only links each label to a face. Without labels, the safe choices are "show everyone" layouts or the dominant face. See [research/diarization.md](research/diarization.md).
- **Decision:**
  - No diarization in v1.
  - The active speaker is detected from video and audio only: mouth movement (MediaPipe `jawOpen`) during speech. It's used cautiously: the crop switches speakers only when one face clearly leads over a sustained stretch; otherwise the clip uses a safe layout (both faces in one crop, split screen, or the dominant face).
  - Speaker data stays optional throughout the pipeline, so diarization can be added later without restructuring it.
- **Alternatives:**
  - Ship sherpa-onnx diarization in v1. Rejected for now: an extra model, extra time and extra risk on weak hardware, for a gain that mostly matters on wide shots with several people.
  - No active-speaker detection at all, only safe layouts. Kept as the fallback: if build step 2 shows too many misfires, the detector is switched off and safe layouts become the v1 behavior.
  - Cloud diarization. Rejected: the audio would leave the user's machine, and it adds a cost per use.
- **Consequences:**
  - Build step 2 measures how often the detector cuts to the wrong person on wide-shot podcasts with microphones in front of mouths, laughing and nodding.
  - The clip finder sees no speaker labels in v1.
  - Transcript words carry an optional speaker field, and the layout planner accepts speaker turns from any source. The design in [research/diarization.md](research/diarization.md) (face "seats", scoring on solo speech, margins, per-shot checks, fallbacks) is the starting design for diarization later.
  - Revisit when users ask for speaker-aware cuts on multi-person shots, or if the video-only detector proves unreliable.
  - PLAN.md §4, §5 and §8 were updated.

## D-015 · Import from a link with bundled yt-dlp in v1

- **Date:** 2026-11-07
- **Status:** Partially superseded by D-028: yt-dlp and Deno are no longer bundled with the app; they're an add-on downloaded on demand, which can update yt-dlp without an app release. Link import itself, the pinned versions and the rights confirmation still stand.
- **Resolves:** Q-011
- **Context:**
  - Many users only have a link to the video they want to work on.
  - yt-dlp is the standard downloader (public domain). Sites change often and yt-dlp ships fixes often; it now needs an external JavaScript runtime for YouTube.
- **Decision:**
  - v1 can import a video from a link.
  - It uses yt-dlp's official standalone executable plus a JavaScript runtime, both bundled with the app, pinned, and updated with each app release.
  - The user confirms they have the rights to what they import. The spec is in PLAN.md §4.
- **Alternatives:**
  - Files only in v1. Rejected: the owner wants the convenience for users who only have a link.
  - An optional add-on that downloads yt-dlp and updates it separately from the app. Rejected for v1: it means running executables we didn't sign, and more moving parts. It's the upgrade path if old yt-dlp copies in old app versions become a support problem.
  - Bring your own yt-dlp. Rejected: too technical for the target users.
- **Consequences:**
  - **Old app versions** keep an old yt-dlp, so link import eventually fails there. File import always works, and the error message says so and suggests updating.
  - **Fast fixes:** we ship a patch release whenever YouTube import breaks. CI watches yt-dlp releases.
  - **Packaging:** yt-dlp and the JavaScript runtime are signed like every bundled executable. On macOS, notarizing yt-dlp's build must be checked early. Their third-party licenses go on the Licenses screen. Deno adds tens of MB to the installer.
  - **Docs:** PLAN.md §3, §4, §6 and §8 were updated.

## D-017 · Diagnostics: local logs and an export, opt-in crash reports, no usage analytics

- **Date:** 2026-11-07
- **Status:** Accepted
- **Resolves:** Q-016
- **Context:**
  - The app runs on very varied Windows hardware (GPU drivers, encoders, accented paths, antivirus). Most users who hit a failure never report it.
  - The pitch is "all processing local", and people who choose open-source tools expect nothing to be sent without their consent. GDPR and LGPD apply to anything that is sent.
- **Decision:**
  - **Local logs, always,** scrubbed of personal data. An "Export diagnostics" button bundles them with system info into one file that users attach to a bug report.
  - **Crash and error reports** go to Sentry from v1, **only if the user turns them on.** They're off by default; first run asks once, and settings has a switch. Reports are scrubbed before they leave the machine.
  - **No usage analytics** and no performance data sent anywhere.
  - The full spec is in PLAN.md §3.
- **Alternatives:**
  - Crash reports on by default, with a clear switch. Rejected: consent matters more than coverage, and default-on reporting is a common complaint about desktop apps.
  - Nothing automatic: local logs and a diagnostics export only. Rejected: opt-in reports still give some signal from the field at no privacy cost to anyone who says no.
  - Adding usage analytics. Rejected: more privacy surface and likely explicit consent in the EU, for little gain.
- **Consequences:**
  - Field problems surface mostly through opt-in reports and bug reports with the diagnostics export attached, so the Windows reference laptop matters even more.
  - The project's privacy section (Q-019) describes crash reports and what they contain.
  - PLAN.md §3 and §8 were updated.

## D-018 · Clip quality: measured by an AI judge only

- **Date:** 2026-11-07
- **Status:** Accepted
- **Resolves:** Q-017
- **Context:**
  - Clip finding is the product, and build step 1 iterates on it until the picks are good. Without a fixed method, prompt changes are judged by gut feeling, and nobody notices when something gets worse.
  - Human methods were considered: rating clips, blind side-by-side reviews, marking "golden moments". The owner chose a fully automated mechanism for v1.
  - One hour of podcast is about 20,000 tokens for the clip finder. At typical mid-tier prices that's a few cents per video.
- **Decision:**
  - **An AI judge is the only mechanism for measuring clip quality in v1.** It scores clips with a fixed rubric, on a fixed test set, through an eval command in `packages/clip-finder`.
  - **Models to test:** one cheap and one mid-tier model per provider, plus one local Ollama model, each run through the eval. They become the "recommended" and "budget" presets for each provider.
  - The full spec is in PLAN.md §4.
- **Alternatives:**
  - Human rating of each clip, blind side-by-side reviews, and a golden set of moments marked by the owner. Not used in v1, by the owner's choice.
- **Consequences:**
  - **The judge isn't calibrated against human taste,** so the prompt could drift toward what the judge likes. Mitigations: the judge uses a different model from the one under test (from another provider when possible), and the judge model and rubric are pinned and versioned.
  - PLAN.md §3, §4 and §8 were updated.

## D-019 · Frontend and tooling stack; local storage is files plus a SQLite index

- **Date:** 2026-11-07
- **Status:** Accepted
- **Resolves:** Q-018
- **Context:**
  - Earlier choices already fixed part of the stack: electron-vite, electron-builder (for electron-updater), pnpm workspaces in one monorepo, React and TypeScript, zustand + zundo.
  - Leaving the rest open would let the builder make inconsistent choices on the fly.
  - How well AI coding tools know a library was weighed on purpose.
- **Decision:**
  - **UI:** Tailwind CSS + shadcn/ui (Radix), lucide icons.
  - **Translations:** i18next + react-i18next, with strings shared through `packages/i18n`.
  - **Main-process bridge:** a small typed bridge we write ourselves, with zod validation in the main process.
  - **Screens:** TanStack Router in memory mode.
  - **Tests:** Vitest, Playwright for Electron smoke tests, and pipeline fixture tests.
  - **Lint and format:** Biome.
  - **TypeScript:** strict everywhere.
  - **Local storage:**
    - Pipeline results stay as files in each project folder.
    - App-level data (the project index, settings, later a clip library) goes in a SQLite database, accessed through Drizzle: `node:sqlite` if Electron exposes it, otherwise better-sqlite3.
  - The full spec is in PLAN.md §3.
- **Alternatives:**
  - JSON files plus electron-store for app-level data. Simpler packaging, and enough for a project list. The owner chose SQLite so querying and a later clip library start on solid ground.
  - Mantine instead of shadcn/ui; Lingui instead of i18next; electron-trpc instead of our own bridge; ESLint + Prettier instead of Biome. Each was a reasonable alternative; the chosen ones are simpler or better known.
- **Consequences:**
  - **If better-sqlite3 is needed,** it's a native module: rebuilt for each Electron version, OS and architecture, unpacked from the app archive (asar), and signed and notarized. Check `node:sqlite` first.
  - **The database is an index, not the source of truth:** every project folder carries its own manifest, so a lost or corrupted database can be rebuilt by scanning the folders.
  - PLAN.md §3 and §8 were updated.

## D-020 · Releases: date-based versions, beta channel, staged rollouts

- **Date:** 2026-11-08
- **Status:** Partially superseded by D-029: versions follow SemVer from 0.1.0 instead of the date. The channels, staged rollouts, the kill switch, the release pipeline and the yt-dlp watcher still stand.
- **Resolves:** Q-020
- **Context:**
  - Link import needs fast patch releases when YouTube breaks yt-dlp (D-015).
  - Auto-update reaches every user at once, so a bad release needs a way to be stopped.
- **Decision:**
  - **Versions:** date-based (CalVer), `YYYY.M.N`.
  - **Channels:** stable plus an opt-in beta channel.
  - **Rollouts:** staged percentage rollouts.
  - **Stopping a bad release:** the update feed is the kill switch, and fixes roll forward. We never push downgrades.
  - **CI release pipeline:** builds go to the beta channel first, and promotion to stable is a manual step.
  - **yt-dlp:** a daily watcher job checks for new releases.
  - **Schedule:** none fixed; patch releases ship whenever needed.
  - Releases are hosted on GitHub Releases (D-027). The full spec is in PLAN.md §6.
- **Alternatives:**
  - Semantic versions (1.4.2). Familiar, but they say nothing about how old a version is, which matters for link import: an old version carries an old yt-dlp.
- **Consequences:**
  - Users and bug reports show at a glance how old a version is.
  - Promotion to stable must reuse the same signed build, not rebuild it. Check how electron-updater handles channels and staged rollouts with its GitHub provider.
  - PLAN.md §6 and §8 were updated.

## D-021 · Transcription: Parakeet only, locally; whisper.cpp only if Parakeet disappoints

- **Date:** 2026-11-08
- **Status:** Accepted
- **Resolves:** Q-015
- **Context:**
  - Transcription is the slowest stage on the target laptop. Published benchmarks are sparse; see [research/transcription.md](research/transcription.md).
  - Estimates for a 60-minute podcast:
    - Whisper large-v3-turbo on CPU: 60 minutes or more.
    - Whisper small: about 15–30 minutes.
    - Parakeet v3 int8 through sherpa-onnx: perhaps 5–15 minutes.
  - Parakeet's model card lists word-level timestamps and built-in punctuation. It covers 25 European languages. Its Brazilian Portuguese quality is unknown.
  - The options were:
    - a single model chosen by a first-launch benchmark;
    - two passes (a fast model for clip finding, an accurate one for the chosen clips' captions);
    - a cloud fallback;
    - Parakeet alone.
- **Decision:**
  - **Parakeet v3 (int8) through sherpa-onnx is the only local transcription engine in v1.** It produces the transcript for both clip finding and captions, in one pass.
  - **The optional cloud speech-to-text key stays** as the fallback for slow machines and for languages Parakeet doesn't support.
  - **whisper.cpp is the fallback plan, not part of v1.** It comes in only if Parakeet's results are bad (accuracy, especially in PT-BR, or word-timing precision), and that would be a new decision.
- **Alternatives:**
  - whisper.cpp with a model size chosen by a first-launch benchmark (the first plan's approach). Rejected for now: weak laptops would get the least accurate models, and large models are too slow on them.
  - Two passes (Parakeet + Whisper). Rejected for now: two engines to ship and maintain. It's the natural next step if Parakeet's captions fall short.
- **Consequences:**
  - **Languages:** local transcription covers only Parakeet's 25 European languages (English, Portuguese and Spanish among them). Other languages need the user's cloud speech-to-text key. Users pick the video's language at import, so unsupported languages are caught before processing.
  - **One engine family:** sherpa-onnx (Node bindings) is a native module. It runs in a separate Electron utility process, is unpacked from the archive (asar) and signed. If diarization is added later (D-014), it uses the same runtime.
  - **No first-launch model benchmark:** there's only one model, of several hundred MB (unverified).
  - **Build step 1 starts by verifying Parakeet on the reference laptop:**
    - speed;
    - PT-BR accuracy, with Brazilian accents;
    - whether sherpa-onnx gives word timings precise enough for captions (unverified: it returns timestamps per token, which have to be grouped into words).

    Bad results there reopen this decision.
  - PLAN.md §3, §4, §6, §7 and §8 were updated.

## D-022 · v0: the complete local product first

- **Date:** 2026-11-08
- **Status:** Partially superseded by D-025: the cloud speech-to-text key moves into v0. Everything else stands.
- **Context:**
  - The plan covers v1: the product plus everything needed to ship it to the public (signed builds, auto-updates, crash reports).
  - The owner wants to know that the product works, and that the editing experience is good, before building any of that.
- **Decision:**
  - **Build v0 first:** the complete local product on Windows and macOS: import (file and link), transcription, clip finding with the user's own key or Ollama, reframing, captions, the editor and export.
  - **Not in v0:** auto-updates, code signing and notarization, crash reports, and the cloud speech-to-text key.
  - **Only the owner uses v0,** on a Mac and the reference Windows laptop, installed from unsigned CI builds.
  - **v0 is built as the base of v1:** robust with real videos, with small seams where later pieces plug in, so adding them needs no rework.
  - The build brief is [v0.md](v0.md).
- **Alternatives:**
  - Building v1 in the original order, with the shipping work before using the product. Rejected: it means release work before knowing whether the product is good.
- **Consequences:**
  - The shipping steps of PLAN.md §8 become v1 work.
  - The reference laptop is still needed from the start.
  - PLAN.md §8 and README.md were updated.

## D-023 · UI: a simple library, clips and editor flow; our own identity; responsive

- **Date:** 2026-11-08
- **Status:** Accepted
- **Context:**
  - The owner wants a simple interface rather than a crowded one, working on both desktop and phone widths.
  - Two ideas make editing quick for non-experts: trimming by clicking transcript sentences, and a "Focus: Speaker / Everyone" choice for reframing.
- **Decision:**
  - **Structure:**
    - a library with one input bar;
    - a clips page for each video;
    - a dark editor with a 9:16 preview, a tool rail (Trim, Reframe, Captions), a panel for the active tool, and a timeline.
  - **VeroClip has its own visual identity:** name, logo, colors and fonts.
  - **Responsive:** every screen works down to phone widths. Side panels become bottom sheets, and columns stack.
  - **Transcript-based trimming:** removing sentences inside a clip creates cuts, so a clip is a list of kept ranges of the source video.
  - **"Focus: Speaker / Everyone"** in the Reframe panel maps to D-014. "Speaker" allows the cautious active-speaker detection. "Everyone" uses only the safe layouts.
  - The spec is [design.md](design.md).
- **Alternatives:**
  - A dense, feature-heavy UI. Rejected: the owner prefers simple.
  - A desktop-only layout. Rejected: a responsive UI can be reused for a web version later.
- **Consequences:**
  - **Data model:** a clip holds kept source ranges. All times (words, cuts, layout segments) stay in source-video seconds, and the output timeline is derived from the kept ranges. The render joins the ranges.
  - **Reuse:** the responsive UI can be reused on the web. A React Native app would reuse only the shared logic packages, not the screens.
  - **Out of scope:** editor "elements" (intro, outro, logo, B-roll), publishing and scheduling. B-roll and auto-posting are already out of v1.
  - PLAN.md §5 and §8 were updated.

## D-024 · Autonomous build: owner checks don't block, agents never push

- **Date:** 2026-11-08
- **Status:** Partially superseded by D-032 (the progress file now lives in the git-ignored `local/` folder) and D-035 (the app's keys are no longer in the keychain); everything else stands.
- **Context:**
  - The owner wants build agents to work as autonomously as possible.
  - Every milestone after M0 ends with checks only the owner can do: the reference laptop, judging quality, product calls. As v0.md was first written, agents would wait at each one.
  - Agents can't see the Electron window or run Windows, and each session starts without memory of the last.
  - The owner reviews the commits and handles pushing to the remote.
- **Decision:**
  - **Two kinds of "done when" items** (v0.md §5):
    - **technical items,** which agents verify and must pass before moving on;
    - **owner checks,** which go on a waiting list and don't block the next milestone.

    Anything that would change a decided (D-xxx) item still stops that piece of work until the owner decides.
  - **[v0-progress.md](v0-progress.md) is the handoff between sessions:** milestone status, what's waiting on the owner, what's been raised, and what's unverified on Windows.
  - **Commits** are small and go straight to `main`. **Agents never push.** The owner pushes, and Windows CI results arrive then.
  - **Agents see their work** through `pnpm screenshots` (every screen at 360, 768 and 1280 px, light and dark, EN and PT-BR) and through frames extracted from rendered video.
  - **Real test videos** live in the git-ignored `local/` folder.
  - **Dev secrets** go in a git-ignored `.env.local`, read only by the dev CLI and `pnpm eval`. The app reads keys only from the keychain.
  - **Dependencies:** agents may add small, maintained packages under permissive licenses and list them for review. Copyleft packages, native modules that aren't in the spec, and large frameworks are raised with the owner first.
  - **CI, once it runs:**
    - on every push: lint, tests, the smoke test and the Windows installer;
    - macOS on demand and once a day, since agents test macOS locally.
  - **Claude Code:** build sessions run in auto mode. The project's `.claude/settings.json` blocks pushing, rewriting history and reading `.env` files.
- **Alternatives:**
  - **Owner checks block each milestone** (v0.md as first written). Rejected: agents would sit idle most of the time.
  - **Agents push and watch CI,** so they can verify Windows themselves. Not now: the owner prefers to review before anything is pushed. Revisit if Windows problems pile up.
  - **`bypassPermissions` or the Bash sandbox,** for fewer prompts. Rejected: bypass is meant for containers and VMs, and on macOS the sandbox breaks git over SSH and `gh`.
- **Consequences:**
  - **Agents may build on something the owner later rejects,** for example Parakeet after M1. Stages talk through files such as `transcript.json`, which limits the rework.
  - **Windows problems only surface when the owner pushes.** Agents write Windows-safe code and keep a list of what's unverified.
  - **Files changed:**
    - updated: v0.md §1, §5 and §7, CLAUDE.md and README.md;
    - added: v0-progress.md, `.claude/settings.json`, `.gitignore` and `.env.example`.

## D-025 · Cloud transcription: Groq with the user's key, in v0

- **Date:** 2026-11-10
- **Status:** Partially superseded by D-035 (the Groq key is no longer in the keychain); everything else stands.
- **Supersedes:** D-022 in part (the cloud speech-to-text key was left for v1)
- **Context:**
  - On the reference laptop (Ryzen 5 3500U, 8 GB), a 2.5 h video took about an hour to transcribe locally (owner's estimate; real-time factor about 0.4, against the 0.06–0.15 guessed in [research/transcription.md](research/transcription.md)).
  - D-021 already keeps an optional cloud speech-to-text key "as the fallback for slow machines". It didn't choose a provider, and D-022 left it for v1.
  - Captions and transcript trimming need word-level timestamps, which rules out several services.
  - Facts, prices and measurements: [research/cloud-transcription.md](research/cloud-transcription.md).
- **Decision:**
  - **Groq's whisper-large-v3-turbo, with the user's own key, is the cloud transcription option, and it ships in v0.**
    - It's opt-in. Parakeet stays the default and needs no key.
    - Only the audio is sent, never the video.
    - About $0.04 per hour of audio. Groq's free plan needs no card.
  - **One OpenAI-compatible client** (base URL, model, key). The UI offers only Groq. Moving to another Whisper host is a configuration change; DeepInfra is the backup to test.
  - **Audio:**
    - the windows of `transcription/windowed.ts`: 10 minutes, 30 s of overlap, cut at the longest silence between words;
    - each window encoded as AAC, 32 kbps, 16 kHz mono (2.4 MB per 10 minutes);
    - never ffmpeg's built-in Opus encoder;
    - up to 3 requests at once, with the video's language, `verbose_json` and word timestamps.
  - **Cleaning up Whisper's output:**
    - words are clamped to the speech regions Silero finds, because Whisper stretches words over pauses;
    - a window that comes back as a repetition loop is retried once, then given to Parakeet.
  - **The whole video, by default.** The app reads Groq's audio-quota headers and plans before starting:
    - Groq takes the windows its allowance covers now, and more as the allowance refills;
    - meanwhile, Parakeet transcribes windows from the end of the video;
    - the user sees one honest estimate before starting.

    The app never stops a video short on its own.
  - **Processing only part of a video** is a choice at import (a time range), for everyone. The app suggests it when the wait would be long.
  - **Limits and errors** each say what happened and what to do next, and the remaining work continues on this computer:
    - a rejected key;
    - the hourly or the daily limit (a 429);
    - the user's Groq spend cap (`blocked_api_access`);
    - no connection.

    When the plan's hourly limit is 7,200 s or less (Groq's free plan as of 2026-11-10, kept in one constant), or is smaller than the video, the message suggests adding a card on Groq.
  - **The key screen is upfront about Groq,** since few users know it:
    - what Groq is, and what is sent;
    - the free plan vs. a card;
    - a link to Groq's Zero Data Retention setting;
    - "Test key": a short bundled clip that checks word timings, then shows the plan's limit from the headers;
    - a local, estimated count of hours sent this month.
  - **Languages:** v0 keeps Parakeet's 25 languages. Whisper's other languages wait for v1, which has to check caption fonts and right-to-left text first.
  - **The key** lives in the OS keychain. The dev CLI reads `GROQ_API_KEY` from `.env.local` (D-024).
- **Alternatives:**
  - **OpenAI.** Rejected: gpt-transcribe has no word timestamps, and whisper-1 shuts down on 2027-02-26. So a user's OpenAI key can't double as the transcription key.
  - **OpenRouter.** One key for both clip finding and transcription is attractive. But transcription requests can't be pinned to a provider, so word timings depend on which one it picks; uploads are limited to 25 MB, with a 60 s timeout. Revisit in v1 as the "one key" option.
  - **DeepInfra.** The cheapest ($0.012 an hour), with the clearest privacy terms. Its OpenAI-compatible route and limits are less documented. It's the backup, and it can become the default if its word timings test better.
  - **Cloudflare Workers AI.** Rejected for users' own keys: an account ID plus an API token is too fiddly.
  - **Deepgram, ElevenLabs, AssemblyAI.** 5–8× the price, each with its own API. Their speaker labels would be a separate decision (D-014 rejects cloud diarization).
  - **Mistral Voxtral Mini Transcribe 3.** Rejected: no word timestamps for files.
  - **Several providers in the UI.** More setup and support for little gain; the single client keeps switching cheap.
  - **Stopping when the allowance runs out and showing clips from the part done.** Rejected: the clip finder would never see the rest, and projects would need a "partly done" state. Finishing with both engines, plus the user-chosen range, covers the same need.
  - **Other audio formats:**
    - FLAC (Groq's recommendation): identical transcripts, but 5–10× bigger (165–330 MB for 2.5 h, against 36 MB).
    - libopus: half of AAC's size at the same accuracy, but it needs a change to our ffmpeg build to save about 15 s per long video.
    - ffmpeg's built-in Opus encoder: Groq can't transcribe its files.
  - **Bigger windows.** No speed gain was measured (30 minutes in 4.5 s as one request, 2.3 s as three in parallel). They'd use the allowance less precisely, make each failure bigger, and add a second window grid besides the local one.
- **Consequences:**
  - **"Only transcript text leaves the machine" gains an exception:** the audio, when the user turns on cloud transcription. CLAUDE.md and PLAN.md §1, §4 and §7 say so. The project's privacy section (Q-019) must name the user's speech-to-text provider.
  - **The audio-quota headers are undocumented,** so Groq can change them. Without them, the app still works from `retry-after`, with rougher estimates.
  - **v0.md gains milestone M7,** and its scope table moves the cloud key into v0. design.md covers the import range and estimate, the processing view with two engines, and the Transcription settings.
  - **Added:** [research/cloud-transcription.md](research/cloud-transcription.md).

## D-026 · Face detection: YuNet by default, MediaPipe for Speaker clips

- **Date:** 2026-11-11
- **Status:** Accepted
- **Context:**
  - "Analyzing faces" took 15–20 min for a 70 min video on the owner's low-end Windows laptop.
  - MediaPipe Face Landmarker misses small faces in wide shots. To find them it needs discovery tiles and up to three extra tracking landmarkers per frame, which were most of the work.
  - On the 10 reference wide-shot minutes (Podcast A and Podcast B), MediaPipe found both people in 31% of frames. Podcast A's host, side-on behind the mic, was found in 1–66% depending on the minute.
  - YuNet (OpenCV Model Zoo, MIT, 230 KB) runs in onnxruntime-web (MIT, WASM) in the same hidden analysis page. On the same frames, one pass found both people in 98% of frames, at 6.8 ms per frame at 480×270 on one thread. The page also used less memory.
  - `jawOpen`, the signal D-014's active-speaker detector reads, only comes from MediaPipe. With the shipped guards, the Speaker focus made no speaker cuts on the reference podcasts.
  - Facts: [research/reframing.md](research/reframing.md) ("Face analysis speed", "YuNet check").
- **Decision:**
  - **YuNet finds the faces for the "Everyone" focus**, which is the default:
    - the 360p preview scaled to 480 px on its long side;
    - 3 fps;
    - one pass per frame.
    - Its boxes are converted to the landmark-box convention the planner was tuned on (height ÷ 1.12, top lowered by 0.12 face-heights).
  - **MediaPipe Face Landmarker stays for the "Speaker" focus:**
    - 10 fps;
    - `jawOpen`, as D-014 describes.
    - It runs for a clip when the clip's focus is Speaker, including right away when the user picks Speaker in the editor.
  - **Changing Focus or the allowed layouts in the editor re-plans the clip at once.** It no longer waits for "the next time the clips are analyzed". Segments the user edited are kept.
  - **A developer switch** (`--detector` in the dev CLI) runs either detector on any clip, for comparisons.
  - Users get no choice of detector. Settings → Advanced may offer one later, named by outcome rather than by engine, if real videos show MediaPipe doing better.
- **Alternatives:**
  - **Keep MediaPipe only, made leaner** (3 fps, fewer crops; shipped first, 2026-11-11). 3.6× faster on the Mac, but wide shots still miss people (69% for the guest in profile on Podcast B).
  - **Replace MediaPipe entirely.** Smallest app and simplest code, but it removes the only `jawOpen` source, so Speaker would act like Everyone until diarization. The owner chose to keep it for Speaker clips.
  - **A user-facing detector setting now.** Rejected: users can't choose between engine names, and nothing shows yet that MediaPipe does better on some content.
  - **onnxruntime-node or OpenCV.js.** A native module per platform, or a much larger bundle. The WASM build runs in the page MediaPipe already uses.
- **Consequences:**
  - **Dependency:** onnxruntime-web, pinned.
  - **Bundle:** the app ships two face-detection runtimes, about 15 MB more than with MediaPipe alone (onnxruntime-web 1.31.1's WASM is 14.8 MB).
  - **Faces cache:** faces files and stage stamps record the detector. A clip analyzed by one detector isn't served from the other's cache.
  - **Re-planning:** when the user switches a clip to Speaker, that clip is analyzed by MediaPipe, which takes up to a minute on slow machines. The editor shows that it's working.
  - **D-014 is unchanged:** its signal is still MediaPipe's `jawOpen`, now read only on Speaker clips.
  - **Unverified on Windows:** reading hardware-decoded frames with `VideoFrame.copyTo`, and the speed on the reference laptop.
  - **Spec:** PLAN.md §4 (stage 7) and v0.md (M3) were updated.

## D-027 · Free and open source under the AGPL-3.0

- **Date:** 2026-11-30
- **Status:** Accepted
- **Context:**
  - VeroClip is published as free, open-source software.
  - Every heavy step already runs on the user's machine, with the user's own AI key or a local model, so the app needs no server of ours.
- **Decision:**
  - **License:** VeroClip's own code is licensed under the GNU Affero General Public License, version 3 or later (AGPL-3.0-or-later). Bundled third-party components keep their own licenses.
  - **Free for everyone:** no payments, trial, licensing, accounts or watermark. Every feature is available to every user.
  - **No server of ours:**
    - clip finding uses the user's own key or Ollama;
    - cloud transcription uses the user's own Groq key (D-025);
    - models are downloaded from their upstream releases, pinned, with checksums.
  - **Releases** (installers and update feeds) are published on GitHub Releases (D-020). The source lives in the public repository.
  - **Support** goes through GitHub issues, with the diagnostics export (D-017) attached to bug reports.
- **Alternatives:**
  - **MIT or Apache-2.0.** The simplest for reuse, but anyone could ship a closed product built on VeroClip's code.
  - **GPL-3.0.** Keeps redistributed versions open, but not a hosted service built on the code, such as the clip finder run on a server.
- **Consequences:**
  - **Code:** `packages/clip-finder` stays platform-neutral, so it can run in any JavaScript runtime.
  - **Dependencies** must be compatible with the AGPL-3.0: permissive licenses, the LGPL and the GPL-3.0 are; GPL-2.0-only isn't. Copyleft additions are still raised with the owner first (CLAUDE.md).
  - **D-012 stands** for its other reason (the OS and hardware encoders are faster on the target laptops), even though a GPL ffmpeg would be license-compatible.
  - **Signed public builds** still need certificates (Q-022).
  - **Docs:** PLAN.md, v0.md, design.md, OPEN-QUESTIONS.md, README.md and CLAUDE.md were updated; the root README.md and LICENSE were added.

## D-028 · Link import: yt-dlp as an add-on downloaded on demand, not bundled

- **Date:** 2026-12-01
- **Status:** Accepted
- **Supersedes:** D-015 in part (bundling yt-dlp and Deno with the app, and updating them only with app releases)
- **Context:**
  - yt-dlp (124 MB) and Deno (78 MB) made up 202 MB of the 706 MB macOS app, for a feature many users never touch.
  - A bundled yt-dlp only updates with an app release. Sites change often, so every yt-dlp fix would have needed a fast patch release of the app (D-015, D-020).
  - yt-dlp's macOS build can't be re-signed ad hoc, and PyInstaller executables like it are a common Windows antivirus false positive that would land on our installer.
- **Decision:**
  - **Link import stays.** yt-dlp and Deno become an add-on that the app downloads from their official GitHub releases the first time someone imports a link, or from Settings → Link import.
  - **Pinned and verified:** the app carries the versions, sizes and SHA-256s of the release zips (`src/main/link-tools/pins.ts`). Downloads resume, and a file that doesn't match is discarded.
  - **Never broken by an update:** a new copy is built beside the current one and run (`--version`) before it replaces it with two renames. Any failure leaves the working copy as it was; leftovers of a crash are cleaned up at the next start.
  - **Update without an app release:** "Check for updates" installs yt-dlp's latest release, verified against the `SHA2-256SUMS` file yt-dlp publishes with it (and GitHub's digest, when listed). Deno changes only with the app's pin.
  - **One operation at a time,** across processes, and never while a link import is using the add-on. Every failure has its own message: download failed, the tools were blocked from starting, in use, disk full.
- **Alternatives:**
  - **Keep bundling (D-015).** Rejected for the size, staleness and signing costs above.
  - **Ask users to install yt-dlp and Deno themselves.** Rejected: too technical for the target users (a package manager or the terminal, two installs, PATH), and we'd support whatever versions they have. Development builds outside tests still fall back to a yt-dlp on PATH.
  - **A "use my own yt-dlp" path in Settings.** Deferred until someone asks for it: a GUI app doesn't see the shell's PATH on macOS, and every user-provided copy is another version to support.
  - **Drop link import.** Smallest app and no downloader at all, but users who only have a link lose the convenience.
- **Consequences:**
  - **The installer no longer contains yt-dlp or Deno;** users download them from their publishers.
  - **First link import needs about 93 MB (macOS) or 67 MB (Windows) of downloads,** once. It needs the internet anyway.
  - **We run programs we didn't sign.** The checksums from the official releases are the safeguard; on Windows an antivirus may still block them, which the app detects and explains.
  - **Removed:** `scripts/ytdlp/fetch.mjs`, the yt-dlp steps in CI and the yt-dlp signing exception in electron-builder.yml. Development uses `pnpm cli link-tools install`.
  - **Docs:** PLAN.md §3, §4, §6 and §8, v0.md (M6), design.md, OPEN-QUESTIONS.md, research/url-import.md, README.md and CLAUDE.md were updated.

## D-029 · Versions: SemVer, starting at 0.1.0

- **Date:** 2026-12-01
- **Status:** Accepted
- **Supersedes:** D-020 in part (date-based version numbers)
- **Context:**
  - D-020 chose date-based versions so a version would show its age, because an old app carried an old yt-dlp.
  - Since D-028, the link-import add-on updates yt-dlp without an app release, so the app's age no longer says how old its yt-dlp is.
  - Every build already embeds its release date (v0.md §3), and the app info and exported diagnostics show it next to the version.
  - VeroClip is about to be public and is still early. SemVer is what users and contributors expect, and 0.x says the app is still changing.
- **Decision:**
  - **Versions follow SemVer** (`MAJOR.MINOR.PATCH`), starting at **0.1.0**.
  - **Before 1.0:** a release with new features or breaking changes bumps the minor version (0.2.0); a release with fixes only bumps the patch (0.1.1).
  - **1.0.0** comes when the owner considers the app stable. The plans' phase names (v0, v1) aren't version numbers.
  - The channels, rollouts, kill switch and release pipeline of D-020 are unchanged.
- **Alternatives:**
  - **Keep date-based versions (D-020).** Their main reason went away with D-028, and a number like 2026.12.0 makes an early project look finished.
  - **Start at 0.0.1.** With 0.0.x only one number moves, so a fix and a feature release look the same. The SemVer FAQ recommends starting initial development at 0.1.0.
  - **1.0.0 at the first public release.** It would promise a stability nobody has tested yet.
- **Consequences:**
  - The version lives in `apps/desktop/package.json`; the release pipeline reads it instead of deriving it from the date.
  - Copies built as 2026.11.0 (only on the owner's machines; nothing was released) look newer than 0.1.0 to an updater, so they're reinstalled by hand.
  - PLAN.md §6, v0.md §3 and OPEN-QUESTIONS.md were updated.

## D-030 · Windows ffmpeg: our own minimal LGPL build, not BtbN's

- **Date:** 2026-12-02
- **Status:** Accepted
- **Context:**
  - Windows used BtbN's prebuilt "lgpl" ffmpeg (PLAN.md §4 named it as the source). It has about 50 libraries compiled in. Among them are software encoders for H.264 (OpenH264), HEVC (Kvazaar) and H.266 (VVenC), none of which we use.
  - D-012 encodes with the OS and the graphics card only; shipping unused software encoders goes against that.
  - Each of those libraries' notices would also have to ship; only ffmpeg's own license text did. The build was LGPL v3 (macOS: v2.1+) and 166 MB.
- **Decision:**
  - **Build the Windows ffmpeg ourselves,** with `scripts/ffmpeg/build-windows.sh`: a MinGW-w64 cross-build from pinned, checksummed sources, on macOS, Linux or WSL. CI builds it on Linux and tests it on Windows.
  - **The same short list as macOS:** libass, FreeType, HarfBuzz, FriBidi, dav1d; plus zlib, NVIDIA's and AMD's encoder headers, and Intel's oneVPL dispatcher. Encoders come from Windows and the graphics card only: Media Foundation, NVENC, QSV, AMF. LGPL v2.1+, no network protocols.
  - **Checked before use** (`scripts/ffmpeg/verify-windows.mjs`): any library outside the allowlist, any non-system DLL import (`mfplat.dll` included, for Windows N editions), or a missing encoder or filter fails the build.
- **Alternatives:**
  - **Keep BtbN's build and write the notices list.** Cheapest, and it fixes the notices, but it still ships dozens of libraries we never use, at 166 MB.
  - **A GPL build with x264.** License-compatible (D-027), but it's the option D-012 rejected.
- **Consequences:**
  - **About 72 MB instead of 166 MB** (two static 36 MB executables), with 13 license files instead of one.
  - **We maintain a second build script and a CI job.** BtbN's `fetch-windows.mjs` is gone, and Windows developers get ffmpeg from the CI artifact, a WSL build, or a copy built elsewhere.
  - **Unverified on Windows** until CI or the owner runs it: these executables have only been read, not run.
  - PLAN.md §4, v0.md (M4) and research/ffmpeg-builds.md were updated.

## D-031 · Contributions: inbound = outbound, no CLA; the project documents

- **Date:** 2026-12-03
- **Status:** Partially superseded by D-036 (the README's Portuguese privacy section became a full Portuguese README); everything else stands.
- **Resolves:** Q-019
- **Context:**
  - The repository is about to be public (D-027), so outside contributors need to know how to report bugs and security problems, what the project rules are, and under what terms their code comes in.
  - Those terms have to be set before the first outside pull request: they can't be changed for code already merged.
- **Decision:**
  - **Contribution terms:** contributions are licensed under VeroClip's own license, AGPL-3.0-or-later ("inbound = outbound"). Contributors keep their copyright. There's no contributor license agreement. A Developer Certificate of Origin sign-off (`git commit -s`) is welcome but not required.
  - **Documents at the root:**
    - `CONTRIBUTING.md`: bug reports with the diagnostics export (D-017), how to build and test, the project rules in short, and the contribution terms;
    - `SECURITY.md`: reports through GitHub's private vulnerability reporting, with no email address needed;
    - `CODE_OF_CONDUCT.md`: the Contributor Covenant 2.1; reports go to the maintainer by email, at the address on the repository owner's GitHub profile.
  - **In `.github/`:** issue forms (a bug report that asks for the OS, version and diagnostics export; an idea form) and a pull request checklist.
  - **README:** the privacy section in English and Brazilian Portuguese.
  - **Support:** GitHub issues, in English or Portuguese. Discussions only if questions pile up; no chat or Discord.
- **Alternatives:**
  - **A CLA.** It would let the project relicense contributions. D-027 rules that out, and a CLA puts off casual contributors.
  - **A required DCO sign-off,** enforced by a CI check. It's extra friction for a typo fix, and it proves little for a project of this size.
- **Consequences:**
  - Relicensing VeroClip later would need every contributor's consent, which in practice keeps it AGPL.
  - The third-party notices for the first release (ffmpeg's source, JASSUB and FriBidi, the speech models) stay under the compliance and model-license checks in OPEN-QUESTIONS.md.
  - PLAN.md (build order, step 6), v0.md §2 and OPEN-QUESTIONS.md were updated; the README links the new documents.

## D-032 · The build log stays off the public repository

- **Date:** 2026-12-03
- **Status:** Accepted
- **Supersedes:** D-024, in part: only where the session handoff file lives.
- **Context:**
  - `plans/v0-progress.md` is the handoff between autonomous build sessions (D-024). It's written to the owner: their to-do checks, their machines' specs, the results of tests on their computers, and a running session log.
  - That's useful to the owner and to agents, but it's noise for contributors, and personal for a public repository.
- **Decision:**
  - The file moves to `local/v0-progress.md`. `local/` is git-ignored, so the file is never committed.
  - It keeps its sections and role: milestone status, "Waiting on owner", "Raised with owner", "Not verified on Windows" and the session log.
  - The spec (PLAN.md, v0.md, design.md), the decision log, BUILD-NOTES.md and `research/` stay public. The README's "Status" line tells the public where the project stands.
  - CLAUDE.md points agents to the new path. Agents in a worktree read it from the main checkout. On a machine without it (a fresh clone, the Windows machine), an agent works from v0.md and reports back instead of guessing the state.
- **Alternatives:**
  - **Keep it public.** It's transparent, but it mixes personal to-dos into the repository.
  - **A short public status file next to the private log.** Two files to keep in step; the README's status line covers what the public needs.
- **Consequences:**
  - The file has no version history and no backup from git. The owner backs it up with the rest of the machine.
  - CLAUDE.md, plans/README.md, BUILD-NOTES.md, v0.md and research/cloud-transcription.md now point to the new path. D-024's status line says which part changed.

## D-033 · The logo: a tall clip lifted out of a wide frame

- **Date:** 2026-12-05
- **Status:** Accepted
- **Context:** D-023 gives VeroClip its own logo. Until now the app showed a placeholder: a phone outline with a play button on the brand-colored tile, which could stand for any video app.
- **Decision:**
  - The mark is the brand-colored rounded tile holding a wide outlined frame (16:9) with a tall solid rectangle cut through it, a little right of center: wide video in, vertical clip out. Both shapes are white; the wide frame is at half opacity.
  - `logo.tsx` draws it with the brand token. `apps/desktop/scripts/make-icons.mjs` draws the app icons from the same shapes: on Apple's icon grid for macOS, and with the in-app proportions for Windows.
- **Alternatives:** four directions were compared in the header and at favicon sizes.
  - **A speech waveform with one bar as the clip.** Clear, but waveforms are a common mark for audio apps.
  - **Vertical crop corners around a person.** It reads like a camera's portrait mode.
  - **A two-part V monogram.** The most distinctive shape, but it says nothing about what the app does.
  - **Keeping the placeholder.** Too generic.
- **Consequences:** after a change to the mark or to the brand token, `pnpm --filter @veroclip/desktop icons` redraws the app icons. design.md "Look" describes the mark.

## D-034 · Ollama's suggested model runs on the 8 GB target laptop

- **Date:** 2026-12-05
- **Status:** Accepted (owner's call, 2026-12-05)
- **Context:**
  - PLAN.md §4 gave Ollama one suggested model, "labeled as best on strong machines": `qwen3.5:27b`, about 17 GB. It doesn't run on the 8 GB target laptop, or well on a 24 GB Mac. It's also the model the app uses when the model field is empty, so choosing Ollama without typing a model failed with "model not found" unless the user had downloaded 17 GB.
  - `qwen3.5:4b` (a 4 GB download) runs on the development Mac. On 3 eval videos its clips scored 2.7 of 5 with the judge, against 3.5 for the OpenAI baseline. It found fewer of the judge's moments, and a long video took about 7 minutes per hour of video on an Apple M5 ([research/local-clip-finding.md](research/local-clip-finding.md)).
- **Decision:**
  - The suggested Ollama model is `qwen3.5:4b`: the model that runs on the target laptop, and the app's default for Ollama.
  - The README says that local clips are weaker and slower than cloud ones, with the eval's numbers.
  - Bigger local models stay available by typing their ID (model settings are free-form, PLAN.md §4).
- **Alternatives:**
  - **Keep `qwen3.5:27b`.** It doesn't run on the target laptop.
  - **Two suggestions, small and large.** PLAN.md asks for one, and the larger one isn't evaluated.
  - **A mid-size model.** Not evaluated yet; worth trying if the eval on the target laptop allows it.
- **Consequences:** `presets.ts` changed, and the preset stays "pending the eval" until a full run. The Windows check of local clip finding is in the progress file.

## D-035 · API keys: DPAPI on Windows, a file only the user can read on macOS

- **Date:** 2026-12-05
- **Status:** Accepted (owner's call, 2026-12-05)
- **Supersedes:** D-024 and D-025 in part: where the app keeps API keys
- **Context:**
  - PLAN.md §3 kept API keys in the OS keychain through Electron `safeStorage`. On Windows that's DPAPI, which never asks the user anything. On macOS it's the Keychain, which trusts an app by its code signature.
  - VeroClip's macOS builds are ad-hoc signed (D-022), and Developer ID signing is deferred and paid (Q-022). The Keychain sees every new build as a different app, so after each update macOS asks for the login password before VeroClip can read its own key. The dev app asks twice per launch, and a smoke e2e test once timed out waiting on it.
  - What encryption adds is that a copied file is useless away from the machine: a backup, a data folder zipped into a bug report, or another account on a shared PC. It doesn't stop malware running as the same user on Windows, since DPAPI decrypts for any process of that user.
  - Many local tools keep keys in a plain file that only the user can read, the AWS CLI's credentials file for example.
- **Decision:**
  - **Windows:** keys stay encrypted with `safeStorage` (DPAPI), one file per key in the data folder's `Secrets` folder.
  - **macOS:** keys are plain text in the same folder, one file per key with mode 0600 in a 0700 folder. VeroClip doesn't use the Keychain for keys, so it doesn't prompt.
  - **Unchanged:** keys never go into SQLite, project files, logs or the diagnostics export, and never cross the bridge back to the renderer. The app never reads keys from environment variables or `.env` files (D-024).
- **Alternatives:**
  - **Keep the Keychain on macOS.** It prompts after every update until builds are Developer ID signed.
  - **A plain file on both systems.** One code path, but it gives up DPAPI's protection of copied files on Windows, where it costs nothing and where most users are.
  - **Encrypting the file with a key built into the app.** It looks like protection without being any: the key is in the open-source code.
- **Consequences:**
  - Keys saved on a Mac before this change aren't read: the user enters them again, and the old encrypted file is removed on the next save or delete. Only the owner has v0 installs.
  - If Q-022 ends with Developer ID signing, the Keychain on macOS is worth another look: a signed app reading its own Keychain item doesn't prompt.
  - The packaged app's cookie-encryption fuse is off. On macOS it encrypts cookies with a Keychain key read by Chromium's network service, which can prompt the same way. VeroClip keeps no cookies (the owner's profile had none), and PLAN.md §3's fuse list never included it.
  - Changed: `electron-builder.yml` (the cookie fuse), PLAN.md §3 (key storage and the database notes), design.md §6, v0.md, OPEN-QUESTIONS.md (Q-022's notes), BUILD-NOTES.md, the README's privacy notes (EN and PT-BR), CONTRIBUTING.md, SECURITY.md, CLAUDE.md, the key hints in Settings (EN and PT-BR) and `secrets.ts`.

## D-036 · The README in two files: English and Brazilian Portuguese

- **Date:** 2026-12-05
- **Status:** Accepted (owner's call, 2026-12-05)
- **Supersedes:** D-031 in part: the README's privacy section in both languages
- **Context:** D-031 put the privacy section inside README.md in English and in Portuguese. That mixed two languages in one file, and Portuguese readers got only that one section.
- **Decision:**
  - `README.md` is entirely in English, the source language (as for the UI, D-006).
  - `README.pt-BR.md` is a full Brazilian Portuguese copy. Each file links to the other under the badges.
  - A change to one README goes into the other in the same commit. App terms in the Portuguese copy follow the app's PT-BR strings ("cortes", "Configurações → Importar de link", "Exportar diagnóstico").
  - The other root documents (CONTRIBUTING, SECURITY, CODE_OF_CONDUCT, LICENSE) and `plans/` stay in English; the Portuguese README marks links to them "em inglês".
- **Alternatives:**
  - **Keep the bilingual privacy section.** Two languages in one file, and the rest of the README only in English.
  - **Translate every root document.** More to keep in step, for documents read mostly by contributors.
- **Consequences:** PLAN.md (build order, step 6) and CLAUDE.md changed.

## D-037 · A website: plain files on GitHub Pages

- **Date:** 2026-12-10
- **Status:** Partially superseded by D-038 (hosting: Cloudflare at veroclip.com instead of GitHub Pages); everything else stands.
- **Context:** The README was the only page about VeroClip. People looking for a free OpusClip alternative search for one, and more and more ask an AI assistant, so the project needs a page that search engines and language models can read, that works on a phone, and that holds the comparison with OpusClip and Klap. D-027 rules out a server of ours.
- **Decision:**
  - One landing page in English and Brazilian Portuguese (D-006), in `apps/website`: hand-written HTML and CSS with a little JavaScript for the demos, no framework and no build step. It works without JavaScript.
  - Hosted on GitHub Pages, published by `.github/workflows/pages.yml` when the owner pushes. Its address starts as `https://leonardorib.github.io/veroclip/`.
  - Like the app, the site collects nothing: no cookies, no analytics, and it loads nothing from other sites (fonts are self-hosted).
  - The demos are drawings cropped with CSS from one made-up scene, and they show only what the app does: camera-cut reframing, the five caption templates, trimming by sentence.
  - Prices of other products carry the date they were checked and a link to the source, as in the README; a test keeps the site's numbers equal to the README's.
- **Alternatives:**
  - **A site framework (Astro, Next.js).** Easier to grow into many pages, but a build step and dependencies for what is one page in two languages.
  - **The GitHub README only.** No control over the title and description search engines show, no structured data, no Portuguese landing page.
  - **A hosting service with analytics.** Would contradict "nothing leaves your computer" for a privacy-first project.
- **Consequences:** PLAN.md §3 (repository layout) and §6 (Website) changed. Each release updates the site's download links (a test fails until it does). Moving to a custom domain means changing the address in the pages, `sitemap.xml`, `robots.txt`, `llms.txt` and the site's test; on a domain of its own, `robots.txt` and `llms.txt` sit at the root where crawlers look for them.

## D-038 · The website on Cloudflare, at veroclip.com

- **Date:** 2026-12-11
- **Status:** Accepted (owner's call, 2026-12-11)
- **Supersedes:** D-037 in part: where the site is hosted and its address
- **Context:** The project has the domain veroclip.com, and its DNS is on Cloudflare. D-037 put the site on GitHub Pages at a github.io address, which names the GitHub account and keeps `robots.txt` and `llms.txt` away from the domain's root, where crawlers look for them.
- **Decision:**
  - The site lives at `https://veroclip.com/`, served by Cloudflare as a Worker with static assets only (`apps/website/wrangler.jsonc`): no code of its own, nothing that stores or receives data, so still no server of ours (D-027).
  - `.github/workflows/website.yml` runs the site's tests, then deploys with a pinned `wrangler` (run only in that job, with its telemetry off) when the owner pushes. The custom domain is declared in the config; there's no workers.dev copy.
  - Cloudflare features that would break the site's promise of no cookies, no analytics and nothing loaded from other sites stay off: Bot Fight Mode (it sets a cookie) and Web Analytics (it adds a script).
- **Alternatives:**
  - **GitHub Pages with the custom domain.** No second service, but the root domain needs records pointing at GitHub, Cloudflare's proxy off, and GitHub's certificate to be issued; and no control over the domain's redirects next to the site.
  - **Cloudflare Pages.** Works the same for a static site, but Cloudflare points new projects to Workers with static assets.
  - **Cloudflare's Git integration** (Cloudflare builds on each push). No secrets in GitHub, but the deploy wouldn't wait for the site's tests.
- **Consequences:** PLAN.md §6 (Website) changed. The repository needs two secrets, `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. `www.veroclip.com` redirects to `veroclip.com` through a Cloudflare redirect rule, set in the dashboard.
