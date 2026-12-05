# Open questions

Questions are listed in suggested debate order; earlier answers constrain later ones. When a question is resolved, remove it from this list and add a one-line pointer under [Resolved](#resolved). See [README.md](README.md) §2.

The "Notes" on each question are starting points for the debate, not conclusions.

**Status (2026-12-03):** no open questions. Q-022 is deferred, with a default for the build, so planning meets the build-handoff rule ([README.md](README.md) §8). IDs are never reused, so some numbers are missing.

## Releasing to the public

### Q-022 · Code signing for public builds (deferred)

- **Status:** deferred until v1's first public release (2026-11-30).
- **Default for the build:** unsigned builds, as in v0 (D-022): ad-hoc signed on macOS, unsigned on Windows.
- **Question:** How are public builds signed on each OS, and who holds the certificates?
- **Notes (verify before acting):**
  - **macOS:** Developer ID signing and notarization need a paid Apple Developer Program membership. Without them, users have to right-click → Open, and newer macOS versions make that harder. With them, API keys could move back into the Keychain without prompts (D-035).
  - **Windows:**
    - Azure Artifact Signing (formerly Trusted Signing) offers Public Trust certificates only to organizations in the USA, Canada, the EU and the UK, and to individual developers in the USA and Canada ([Microsoft docs](https://learn.microsoft.com/azure/trusted-signing/quickstart)).
    - An OV code-signing certificate from a traditional certificate authority is a yearly purchase, available worldwide.
    - Some programs sign open-source projects for free (SignPath Foundation is one). Whether VeroClip qualifies is unverified.
  - **Either way,** every bundled executable is signed too (PLAN.md §6), and CI needs access to the signing keys without exposing them to pull requests from forks.

## Pending checks (owner actions)

These aren't debates. They're facts to confirm before building on the decisions that depend on them.

- [ ] **Compliance review before the first public release:**
  - ffmpeg LGPL (D-012): source and build script published with each release, the notice in the app;
  - JASSUB's bundled FriBidi (LGPL-2.1) and its notices (D-013).
- [ ] **Name clearance for VeroClip:** a trademark search (D-001).
- [ ] **Model licenses and attribution:** the app downloads models from their upstream releases rather than redistributing them, but the Licenses screen should credit each one. The app lists Parakeet as CC-BY-4.0; confirm each model's license on its model card (D-021).
- [ ] **Get the reference laptop early:** a mid-range Windows machine with integrated graphics and 8 GB of RAM (PLAN.md §7). Build step 1 starts by verifying Parakeet on it, using 30–60 minute PT-BR and English podcasts: speed, PT-BR accuracy and word-timing precision (D-021).

## Resolved

- ~~Product name~~ → [D-001](DECISIONS.md#d-001--product-name-veroclip): VeroClip.
- ~~UI language~~ → [D-006](DECISIONS.md#d-006--english-ui-by-default-pt-br-from-day-one): English UI by default, PT-BR from day one.
- ~~Q-007 Electron vs. Tauri~~ → [D-009](DECISIONS.md#d-009--framework-electron-confirmed): Electron confirmed.
- ~~Q-008 ffmpeg licensing~~ → [D-012](DECISIONS.md#d-012--ffmpeg-lgpl-build-with-os-and-hardware-encoders-no-libx264): an LGPL build with OS and hardware encoders, no libx264.
- ~~Q-009 Caption renderer~~ → [D-013](DECISIONS.md#d-013--captions-ass--libass-templates-as-data-jassub-preview): ASS + libass, templates as data, JASSUB preview.
- ~~Q-010 Speaker diarization in v1~~ → [D-014](DECISIONS.md#d-014--no-diarization-in-v1-cautious-video-only-active-speaker-detection): not in v1; cautious video-only active-speaker detection, speaker data optional.
- ~~Q-011 URL import (yt-dlp)~~ → [D-015](DECISIONS.md#d-015--import-from-a-link-with-bundled-yt-dlp-in-v1): yes, with bundled yt-dlp. Since [D-028](DECISIONS.md#d-028--link-import-yt-dlp-as-an-add-on-downloaded-on-demand-not-bundled), yt-dlp is an add-on downloaded on demand.
- ~~Q-016 Crash reports, telemetry and privacy~~ → [D-017](DECISIONS.md#d-017--diagnostics-local-logs-and-an-export-opt-in-crash-reports-no-usage-analytics): local logs and a diagnostics export; opt-in Sentry crash reports, scrubbed; no usage analytics.
- ~~Q-017 Measuring clip quality and recommended models~~ → [D-018](DECISIONS.md#d-018--clip-quality-measured-by-an-ai-judge-only): an AI judge only, with a fixed test set and an eval command; per-provider presets.
- ~~Q-018 Frontend and tooling stack~~ → [D-019](DECISIONS.md#d-019--frontend-and-tooling-stack-local-storage-is-files-plus-a-sqlite-index): Tailwind + shadcn/ui, i18next, a typed IPC bridge, Vitest/Playwright, Biome; project files plus a SQLite index.
- ~~Q-020 Release process~~ → [D-020](DECISIONS.md#d-020--releases-date-based-versions-beta-channel-staged-rollouts): date-based versions, stable and beta channels, staged rollouts, feed as kill switch, CI pipeline with manual promotion. Since [D-029](DECISIONS.md#d-029--versions-semver-starting-at-010), versions follow SemVer from 0.1.0.
- ~~Q-015 Transcription strategy on weak hardware~~ → [D-021](DECISIONS.md#d-021--transcription-parakeet-only-locally-whispercpp-only-if-parakeet-disappoints): Parakeet only, locally; cloud key for slow machines and other languages; whisper.cpp only if Parakeet disappoints.
- ~~License and business model~~ → [D-027](DECISIONS.md#d-027--free-and-open-source-under-the-agpl-30): free and open source under the AGPL-3.0; no payments and no server of ours.
- ~~Q-019 Project documents, privacy section and support~~ → [D-031](DECISIONS.md#d-031--contributions-inbound--outbound-no-cla-the-project-documents): CONTRIBUTING, SECURITY and a code of conduct; contributions under the AGPL with no CLA; the privacy section in EN and PT-BR; support through GitHub issues.
