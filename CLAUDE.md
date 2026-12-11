# VeroClip

A free, open-source desktop app (Electron, Windows + macOS; AGPL-3.0-or-later, D-027) that turns long videos (podcasts, interviews, talks) into short vertical clips: AI clip finding, 16:9 → 9:16 reframing, animated captions and export. **Everything runs on the user's machine.** Only clip finding calls an LLM (the user's own key, or Ollama), and it sends transcript text only. The one other exception is opt-in cloud transcription with the user's Groq key (D-025), which sends audio only. There's no server of ours, no account and nothing paid.

## Where things are

- **`plans/`:** the spec. Start with [plans/README.md](plans/README.md).
  - **Current phase: v0.** [plans/v0.md](plans/v0.md) is the build brief: scope, milestones with "done when", the robustness checklist, and the seams for v1.
  - **`local/v0-progress.md` is where the build stands.** Read it first in every session. It's git-ignored (D-032): in a worktree, read it from the main checkout; if it doesn't exist (a fresh clone, another machine), work from v0.md and report what you did instead of updating it.
  - [plans/PLAN.md](plans/PLAN.md) and its topic file [design.md](plans/design.md) describe how things work. Read the relevant section before working on an area.
  - [plans/DECISIONS.md](plans/DECISIONS.md) explains why. A statement tagged `(D-xxx)` is decided.
- **`README.md`, its Portuguese copy `README.pt-BR.md` and `LICENSE`** at the root are the public face of the project. Keep the READMEs' commands and privacy notes true when things change, and change both READMEs in the same commit (D-036).

## Working autonomously (D-024)

Build sessions run without the owner watching. The owner reviews the commits and the progress file later.

1. **Start** by reading local/v0-progress.md, then the current milestone in v0.md and the spec sections it points to.
2. **Loop:**
   1. Take the next unfinished item.
   2. Build it, with tests.
   3. Make sure `pnpm lint` and `pnpm test` pass, plus `pnpm e2e` and `pnpm screenshots` for UI work.
   4. Commit.
   5. Update the progress file.
3. **Commits:**
   - Small, straight to `main`, one logical change each.
   - **Never push;** the owner pushes.
   - Never rewrite history (no rebase, no `reset --hard`, no amending older commits).
4. **Owner checks don't block** (v0.md §5).
   - Add them to "Waiting on owner" as exact, quick steps: commands, files, what to look for.
   - Prepare whatever makes them fast, then continue.
5. **Stop a piece of work, not the session,** when:
   - **a decided (D-xxx) item looks wrong or impossible:** write it under "Raised with owner" with the evidence and the options, then move to other work;
   - **it needs something only the owner can give:** videos, keys, the reference laptop.

   End the session only when nothing is left that doesn't wait on the owner.
6. **Look at what you built:**
   - **UI:** run `pnpm screenshots` and look at the PNGs: 360, 768 and 1280 px; light and dark; EN and PT-BR. Compare them with design.md.
   - **Video:** extract frames or contact sheets with ffmpeg and look at them. Check outputs with ffprobe.
7. **Windows:** you can't run it.
   - Write Windows-safe code.
   - Test path logic with `path.win32` too.
   - List what's unverified on Windows in the progress file.
8. **Money:** clip-finding and eval calls bill the owner's API accounts.
   - Iterate on a few videos.
   - Run the full eval only when the clip finder changes meaningfully, and note each full run in the progress file.
9. **Secrets:** `.env.local` holds the dev keys. Never print, log, read or commit it; the dev CLI loads it.

## Rules

**Spec and decisions**
- Don't change something tagged `(D-xxx)` on your own.
  - If the build shows it's wrong or impossible, stop that piece of work and raise it under "Raised with owner" in the progress file.
  - Settled changes are recorded in `plans/` following plans/README.md §2–§3.
- New facts found while building (benchmarks, library limits) go in `plans/research/`, with dates. Legal questions don't (see "Public repository").
- **Free and open source (D-027).** No payments, trial, licensing, accounts or watermark, and no server of ours. Keep the seams from v0.md §3.

**Public repository**
- Everything committed is public. Never copy code, UI or branding from other products.
- **No real people, shows or opinions in the repo.** Tests, fixtures, seed data, docs and research notes use synthetic media (`fixtures/`) and neutral labels ("Podcast A", "Episódio 128"). Don't quote what was said in real videos, and keep political, religious and other divisive topics out of examples.
- Real videos and anything derived from them (transcripts, clips, owner checks) stay in the git-ignored `local/` folder.
- No personal paths, user names or machine-specific folders in committed files; use environment variables or `os.tmpdir()`.
- **No legal analysis in the repo.** Legal notes go in the git-ignored `local/legal/`, never in `plans/` or code comments. Public docs state what the project does (its licenses, the notices it ships, the rights confirmation), not why that's legally sound.

**Architecture**
- **No Python, no PyTorch.** Native pieces:
  - ffmpeg: an LGPL build, run as a separate executable. Never libx264 or any other GPL or non-free component (D-012).
    - Development machines may have a GPL ffmpeg; Homebrew's is one.
    - So encoders come from one allowlist module, and a unit test fails if a GPL or non-free encoder (libx264, libx265, libfdk_aac…) appears in any ffmpeg arguments we build.
  - sherpa-onnx: Node bindings, run in an Electron utility process (D-021).
  - yt-dlp and its JavaScript runtime: sealed executables, never bundled. The link-import add-on downloads them on demand from their official releases (D-028).
- **The renderer has no Node access.** Files, processes, network calls to AI providers and secrets all live in the main process, behind the typed bridge, with every message validated by zod (D-019).
- **API keys** live only in the key store (`secrets.ts`, D-035): encrypted with `safeStorage` (DPAPI) on Windows, a 0600 file on macOS, where `safeStorage` would prompt for the Keychain. Never in SQLite, project files or logs.
  - The one exception: the dev-only CLI and `pnpm eval` read keys from the git-ignored `.env.local` (D-024).
  - The app never reads keys from environment variables or `.env` files.
- **Shared packages** (`packages/core`, `clip-finder`, `captions`, `i18n`) never import Node, Electron or DOM APIs, so they stay portable and easy to test.
- **Pipeline stages** write their results as files in the project folder, cached by source hash. Writes are atomic: write to a temporary file, then rename. The SQLite database is only an index that can be rebuilt from the project folders (D-019).
- **Times are source-video seconds everywhere.** A clip is a list of kept source ranges, and the output timeline comes from one mapping function in `packages/core` (D-023).
- **Preview/export parity:** one shared function turns the normalized crop plan into pixel values for both the CSS preview and ffmpeg. Round to even pixel values.

**Real-world robustness**
- **Windows is a first-class platform:**
  - paths with accents and spaces (`C:\Users\João\Área de Trabalho`);
  - never assume POSIX paths;
  - for ffmpeg's subtitles filter, run in the job folder and pass relative file names.
- **Something that only works on the Mac isn't done.**
  - CI builds and tests both OSes once the owner pushes.
  - Until then, keep the "Not verified on Windows" list in the progress file current.
- **Performance target:** a mid-range Windows laptop with integrated graphics and 8 GB of RAM. Keep heavy work out of the main process, and keep the UI responsive during jobs.
- **Errors tell the user what happened and what to do next.** Never show raw stack traces.

**UI**
- **No hardcoded user-facing strings.** Everything goes through i18next, in EN (the source language) and PT-BR (D-006).
- **Follow [plans/design.md](plans/design.md):** simple screens, responsive down to about 360 px, design tokens, the brand accent as a single token, an always-dark editor. Fonts and icons are bundled, since the app works offline.

**Privacy**
- **Logs are scrubbed:** the home folder becomes `~`, and transcripts, file names of user videos and API keys are never logged (D-017).

## Stack (D-019)

pnpm workspaces · TypeScript strict · electron-vite · electron-builder · React · Tailwind CSS + shadcn/ui (Radix) · lucide icons · TanStack Router (memory mode) · zustand + zundo · i18next · zod · Vercel AI SDK · SQLite (`node:sqlite` or better-sqlite3) through Drizzle · Vitest · Playwright for Electron · Biome.

**Dependencies (D-024):** prefer what's on this list or in the spec.
- **No need to ask** for a small, maintained package under a permissive license (MIT, BSD, Apache-2.0, ISC). Add it and list it in the progress file.
- **Raise it with the owner first** (under "Raised with owner") for:
  - anything copyleft (GPL, LGPL, AGPL). It must be compatible with VeroClip's AGPL-3.0: GPL-2.0-only isn't;
  - a native module that isn't in the spec;
  - a large framework.

## Commands

*These are created in milestone M0. Keep this list current.*

- `pnpm install`
- `pnpm dev`: run the desktop app with hot reload (renderer edits apply in place; main and preload edits rebuild and restart it). It uses the real data folder, like the packaged app
- `pnpm cli <command>`: the pipeline in headless Electron, for development (for example `pnpm cli transcribe <file> --lang pt`; add `--engine groq` for cloud transcription with `GROQ_API_KEY` from `.env.local`, D-025). `pnpm cli help` lists every stage command (`ingest`, `transcribe`, `find-clips`, `faces`, `analyze-faces`, `layout`, `render`, `contact-sheet`, `import-link`, `models`, `link-tools`, `eval-prep`, …). Set `VEROCLIP_DATA_DIR`, `VEROCLIP_MODELS_DIR` and `VEROCLIP_TOOLS_DIR` to keep dev data separate.
- `pnpm test`: Vitest
- `pnpm e2e`: Playwright for Electron (smoke, editor, parity, and the fixture → exported clip flow, which needs `VEROCLIP_MODELS_DIR`)
- `pnpm screenshots`: PNGs of every screen at 360, 768 and 1280 px, in light and dark, in EN and PT-BR
- `pnpm lint`: Biome + TypeScript
- `pnpm eval`: the clip-quality eval (D-018); `pnpm cli eval-prep` prepares its transcripts
- `pnpm fixtures`: regenerates the small test videos in `fixtures/` (macOS)
- `pnpm package`: builds the installer (`--mac --arm64 --dir` for a quick local app), with `THIRD_PARTY_NOTICES.txt` from `apps/desktop/scripts/notices.mjs`; check a packaged build with `node apps/desktop/scripts/check-packaged.mjs` and `check-packaged-pipeline.mjs`. After upgrading a package pinned in `apps/desktop/notices/sources.json`, update the pin and run `node apps/desktop/scripts/fetch-notices.mjs`
- Releases: the owner pushes a tag matching `apps/desktop/package.json` (`v0.1.0`); `.github/workflows/release.yml` builds and checks both installers and drafts the GitHub Release with the exact third-party sources attached (`scripts/release/sources.mjs`), which the owner publishes. `node scripts/release/notes.mjs <tag> <repository URL>` prints its notes
- Website (`apps/website`, D-037, D-038; https://veroclip.com, deployed to Cloudflare by `.github/workflows/website.yml` when the owner pushes): `pnpm --filter @veroclip/website serve` previews it at http://localhost:4321, `… screenshots` writes PNGs of both languages at 360, 768 and 1280 px in light and dark to `.artifacts/website/`, `… images` redraws its Open Graph images. On each release, update the download links and `softwareVersion` in both pages (the site's test fails until then)
- `pnpm --filter @veroclip/desktop icons`: redraws the app icons in `apps/desktop/build/` from the logo; run it after changing the mark or the `--brand` token
- Tools: `bash scripts/ffmpeg/build-macos.sh` and `bash scripts/ffmpeg/build-windows.sh` (a MinGW-w64 cross-build, on macOS, Linux or WSL; checked by `node scripts/ffmpeg/verify-windows.mjs`) fill `apps/desktop/resources/bin/` (git-ignored) with ffmpeg. For link import, `pnpm cli link-tools install` downloads the yt-dlp add-on
