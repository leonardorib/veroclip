# Build notes

Practical knowledge for whoever builds VeroClip next, human or agent. Not part of the spec ([v0.md](v0.md) and PLAN.md are). Status lives in `local/v0-progress.md`, which git ignores (D-032); this file holds the *how*: where things are, how to run them, and the traps already found. Update it when you learn something the next person would otherwise rediscover.

## Repo map

| Path | What |
|---|---|
| `apps/desktop/src/main/index.ts` | Entry: the app, or the dev CLI with `--cli`. Wires the job queue, export manager, models service, protocols. |
| `…/main/context.ts`, `paths.ts` | Shared services (DB, stores, logger, secrets) and where files live (`VEROCLIP_DATA_DIR`, `VEROCLIP_MODELS_DIR` overrides). |
| `…/main/handlers.ts`, `ipc/`, `../shared/ipc.ts` | The typed bridge: every channel's zod input schema is in `shared/ipc.ts`; handlers in `handlers.ts`. |
| `…/main/storage/` | SQLite index (`db.ts`, node:sqlite + Drizzle sqlite-proxy), project folders (`projects.ts`, `project-files.ts`), atomic writes, clip edits (`clip-edits.ts`). |
| `…/main/media/` | ffmpeg/ffprobe location, process runner, **encoder allowlist** (`encoders.ts`, D-012), probe, source hash, ingest (WAV, preview, thumbnail), encoder detection, waveform peaks, yt-dlp (`ytdlp.ts`). |
| `…/main/pipeline/` | Stages with caching + locks (`stages.ts`): import (file, link), audio/preview, transcribe, find clips (+ offline sample runner). |
| `…/main/transcription/`, `transcribe-worker.ts` | Parakeet via sherpa-onnx in a utility process (D-021), token→word grouping, models manifest. Cloud transcription (D-025): `cloud/` (Groq client, quota headers, AAC windows, word clean-up, the run), `hybrid.ts` (Groq and Parakeet on one window grid, stitched by text), `estimate.ts`; bridge handlers in `main/stt-handlers.ts`. |
| `…/main/downloads/` | Generic resumable, checksum-verified downloader and manifest (speech models; the link-import add-on reuses the downloader). |
| `…/main/link-tools/` | The link-import add-on (D-028): pinned yt-dlp and Deno releases (`pins.ts`), download → extract → run-check → swap (`install.ts`), yt-dlp's latest release (`latest.ts`), the service behind Settings and the import prompt (`service.ts`), and the in-use guard (`usage.ts`). |
| `…/main/analysis/` | Shots (scdet), faces (hidden MediaPipe window, `face-window.ts`), layout stage (planner in core). |
| `…/main/render/` | ffmpeg render plan (single/split/fit, kept ranges, captions burn-in) and runner; `project.ts` is the export entry point. |
| `…/main/export/`, `jobs/` | Export manager (batch, formats), job queue (one heavy job at a time, resume), heavy lock, app stages, face-analysis stage. |
| `…/main/protocols.ts`, `media-protocol.ts` | `veroclip-app://` serves the renderer; `veroclip-media://project/<id>/…` serves project media with Range support. |
| `…/main/secrets.ts`, `models-service.ts`, `diagnostics.ts` | API keys (DPAPI on Windows, a 0600 file on macOS; D-035), speech-model download, diagnostics zip. |
| `apps/desktop/src/renderer/src/` | React UI: `screens/` (library, project = processing + clips, editor, settings, first-run), `components/` (export dialog, caption overlay = JASSUB, models panel, licenses), `editor/store.ts` (zustand + zundo), `lib/` (api, stores). |
| `apps/desktop/src/analysis/`, `src/renderer/analysis.html` | The hidden face-tracking page (WebCodecs + MediaPipe). |
| `apps/desktop/e2e/` | Playwright: `smoke.e2e.ts`, `full-flow.e2e.ts` (fixture → exported clip, needs `VEROCLIP_MODELS_DIR`), `screenshots.ts`, `fixtures.ts`. |
| `apps/desktop/drizzle/` | SQL migrations (`npx drizzle-kit generate --name <x>` in apps/desktop). |
| `apps/desktop/resources/bin/<platform>-<arch>/` | ffmpeg and ffprobe (git-ignored), from `scripts/ffmpeg/*`. Old checkouts may have left yt-dlp and Deno there; packaging excludes them. `resources/mediapipe/` holds the face model (committed). |
| `packages/core` | Models (zod), time mapping, crop math, preview draw ops (parity), sentences, trim, layout edit ops, layout planner (`layout/`), render layout helpers. |
| `packages/clip-finder` | Prompt, runner seam, post-processing, presets; `eval/` is the dev-only eval (D-018). |
| `packages/captions` | Templates as data, ASS generator, bundled fonts (`fonts/ttf/`) and metrics. |
| `packages/i18n` | EN and PT-BR strings (key parity test; no `:` in keys). |
| `.github/workflows/`, `scripts/release/` | CI (`ci.yml`, on every push) and releases (`release.yml`: a `v*` tag builds and checks both installers and drafts a GitHub Release; `notes.mjs` writes its notes, `sources.mjs` downloads the third-party sources it attaches, `pins.mjs` lists them) and the website (`website.yml`: tests, then deploys to Cloudflare). |
| `apps/desktop/notices/`, `apps/desktop/scripts/notices.mjs` | `THIRD_PARTY_NOTICES.txt`, which `pnpm package` writes into `out/notices/` and the installer ships next to the app. It lists the npm packages each bundle actually contains (`scripts/vite-plugins.ts` writes `out/*/third-party.json`) with their license files, plus the texts `notices/sources.json` pins (what JASSUB compiles into its WebAssembly, runtimes published without license files, the models). After upgrading a pinned package, update its pin and run `node apps/desktop/scripts/fetch-notices.mjs`; `test/main/notices.test.ts` fails until then. |
| `apps/website/` | The website (D-037, D-038): `public/` is the whole site, served as is at veroclip.com (EN at the root, PT-BR in `pt-br/`); `wrangler.jsonc` is its Cloudflare config, deployed only by `.github/workflows/website.yml`. To try it on Cloudflare's own runtime: `pnpm dlx wrangler@<version in the workflow> dev` in `apps/website`. `scripts/serve.mjs` serves it locally, `scripts/screenshots.mjs` writes `.artifacts/website/<lang>/<scheme>/home-<width>.png`, `scripts/images.mjs` redraws the Open Graph images and the touch icon from the page's own CSS. The demos crop `public/img/scene.svg` with CSS; crop positions live in `styles.css`. `test/site.test.ts` keeps it honest. A new language is a folder like `pt-br/` plus an entry in every page's language picker (`.lang-list`) and `hreflang` links, in `sitemap.xml`, and in `PAGES` in the test. |
| `fixtures/` | Small synthetic test videos (`pnpm fixtures` regenerates them on macOS). |
| `.artifacts/` | Git-ignored output for agents to look at: screenshots, renders, layout sheets, parity images. |
| `local/` | Git-ignored real test videos (`podcast-a.webm`, `podcast-b.webm`, …) and `local/owner-checks/`. Nothing from here is ever committed or quoted in the repo (CLAUDE.md, "Public repository"). |

## Running things

- `pnpm lint` = Biome + every package's `tsc`. `pnpm test` = Vitest across packages.
- `pnpm e2e` / `pnpm screenshots` build the app first, then run Playwright. Screenshots land in `.artifacts/screenshots/<lang>/<theme>/<screen>-<width>.png`.
- `pnpm cli <command>` builds, then runs `electron . --cli <command>` headless. Logs go to stderr, results to stdout. Set `VEROCLIP_DATA_DIR=<dir>` to keep dev data out of `~/Library/Application Support/VeroClip`, and `VEROCLIP_MODELS_DIR` to share one copy of the speech models. `pnpm cli help` lists the commands; each pipeline stage has its own (`ingest`, `transcribe`, `find-clips [--sample]`, `shots`, `faces`, `layout`, `render`, `contact-sheet`, `import-link`, `models`).
- Free local clip finding without API keys: `ollama serve` + `pnpm cli find-clips <project> --provider ollama --model qwen3.5:4b --base-url http://localhost:11434/v1`.
- Link import in development: `pnpm cli link-tools install` puts the add-on in `<data>/Tools` (`VEROCLIP_TOOLS_DIR` shares one copy between data folders); `status`, `update` and `remove` work the same way. Outside tests, a dev build also finds yt-dlp and Deno through `VEROCLIP_YTDLP` + `VEROCLIP_DENO` or on PATH.
- Test-only environment: `VEROCLIP_LINK_TOOLS_PINS`, `VEROCLIP_LINK_TOOLS_API` and `VEROCLIP_LINK_TOOLS_DOWNLOADS` point the add-on at a fake release server (link-tools/service.ts); `VEROCLIP_TEST=1` (exposes `window.__veroclipTest.navigate()`), `VEROCLIP_OS_LOCALE` (fake OS language), `VEROCLIP_DIAGNOSTICS_DIR` (skip the save dialog), `VEROCLIP_GROQ_BASE_URL` (a fake Groq, e2e/cloud-transcription.e2e.ts), `VEROCLIP_TEST_NO_RESUME=1` (don't resume seeded jobs; screenshots).
- Cloud transcription from the CLI: `pnpm cli transcribe <file> --lang pt --engine groq` (key from `.env.local`); `--from`/`--to` for part of a video. Groq calls use the owner's account or its free allowance: iterate on short excerpts.

## Gotchas found so far (2026-11-08)

- **The main bundle is CommonJS** (`out/main/index.cjs`). In ESM output, electron-vite's `require` shim collided with fflate's own `require` declaration and the app silently failed to load. If the app "hangs" at start, run it from a terminal: Electron prints "App threw an error during load".
- **Playwright emulates `prefers-color-scheme: light`** by default; `e2e/launch.ts` calls `page.emulateMedia({ colorScheme: null })` so the app's real theme (Electron `nativeTheme`, set from settings) shows.
- **i18next treats `:` as a namespace separator.** Never use it in keys (aspect ratios map to `vertical`/`square`/`portrait`).
- **Electron 45 downloads its binary lazily** (no postinstall). The first `electron` run prints "Downloading Electron binary…".
- **pnpm 11** blocks dependency build scripts unless listed under `allowBuilds` in `pnpm-workspace.yaml`.
- **Never kill processes by a broad name** (`pkill -f Electron` would hit the owner's other Electron apps). Find the PID of our own process and kill that.
- **Homebrew's ffmpeg is GPL and has no libass.** Use the LGPL build from `scripts/ffmpeg/` for anything with captions.
- **shadcn CLI** sometimes writes `import { cn } from "cn"`; it must be `@/lib/utils`.
- **Scripted text replacements fail silently.** The Biome hook reformats files after every edit, so a later `str.replace(old, new)` in a script can match nothing and change nothing (this lost a pipeline stage and the startup encoder detection once). Use the Edit tool, or `assert old in s` in scripts.
- **Two processes can run the same project** (the app and the dev CLI). Stages take a lock file (`stages/<stage>.lock`, pipeline/stages.ts); a lock from a dead process is reclaimed.
- **zod fills in defaults inside `.partial()`.** A patch schema built with `.partial()` from a schema with defaults turns `{ theme: 'dark' }` into every field reset to its default. `SettingsPatchSchema` is written out without defaults; do the same for any other patch schema.
- **pnpm says "Already up to date" with a stale `node_modules`** (for example after a `pnpm patch` committed from another machine). Remove `node_modules/.pnpm-workspace-state-v1.json` and run `pnpm install` again.
- **Groq's words:** start times are out of order for 2–3% of words, and timing drifts ~2 s near the end of a 10-minute request. Never sort cloud words by time, and stitch windows by text (`hybrid.ts`), not by a time cut.
- **The macOS Keychain prompts any app without a Developer ID signature** (the dev Electron, our ad-hoc builds) again after every new binary. That's why keys on macOS aren't in the Keychain (D-035); don't call `safeStorage` there.
- **Drizzle 0.45** has no `node:sqlite` driver; `storage/db.ts` uses the sqlite-proxy driver over `DatabaseSync` with our own tiny migrator (drizzle-kit still generates the SQL).

## Working with parallel agents

- Agents that add dependencies work in git worktrees and commit on their own branch; the orchestrator cherry-picks onto `main` (never rebase). Lockfile conflicts are resolved by re-running `pnpm install`.
- Agents that only add files in their own folder may work in the main checkout without committing; the orchestrator commits their files.
