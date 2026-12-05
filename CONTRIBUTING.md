# Contributing to VeroClip

Thanks for your interest! VeroClip is a small, free project, so the most useful contributions are clear bug reports, testing on your own computer (especially Windows), translations and focused pull requests. Issues and pull requests can be written in English or Portuguese.

By taking part, you agree to follow the [code of conduct](CODE_OF_CONDUCT.md). To report a security problem, see [SECURITY.md](SECURITY.md) instead of opening an issue.

## Reporting a bug

Open an issue with the bug report form. It asks for:

- what you did, what you expected and what happened;
- your operating system and the VeroClip version (Settings → About and licenses);
- the file from **Settings → Export diagnostics**. It has the app's logs with your user name, file names, transcripts and API keys removed, and never contains videos.

Please don't attach videos you don't have the rights to share, or anything with API keys.

## Before you write code

- **Small fixes** (a typo, a clear bug with an obvious fix): just open a pull request.
- **Anything bigger** (a feature, a new dependency, a change in how something works): open an issue first, so we can agree on the approach before you spend time on it.
- **Decided items:** design decisions live in [plans/DECISIONS.md](plans/DECISIONS.md), and the spec marks them with tags like `(D-012)`. If you'd like to change one, open an issue that explains what the decision missed. Please don't change a decided item quietly in a pull request.

[plans/README.md](plans/README.md) explains how the planning docs fit together. [plans/BUILD-NOTES.md](plans/BUILD-NOTES.md) has practical notes for building and debugging.

## Setting up

Follow [Building from source](README.md#building-from-source) in the README: Node.js 24, pnpm, and an LGPL ffmpeg built by our scripts. Then:

| Command | When |
|---|---|
| `pnpm lint` | Always (Biome and TypeScript) |
| `pnpm test` | Always (unit tests) |
| `pnpm e2e` | For anything the app does end to end. Set `VEROCLIP_MODELS_DIR` to a folder with the speech models (`pnpm cli models download`) to run every test |
| `pnpm screenshots` | For UI changes: look at the PNGs at 360, 768 and 1280 px, light and dark, English and Portuguese |

CI runs lint, the unit tests, the end-to-end tests and the Windows installer on every pull request.

## Project rules

These keep VeroClip private, portable and legally clean. A pull request that breaks one can't be merged as is.

- **Privacy:**
  - everything runs on the user's computer, with no server of ours;
  - only the transcript text goes to the user's AI provider, and only the audio goes to Groq when cloud transcription is on;
  - API keys live only in the app's key store (DPAPI on Windows, a file only the user can read on macOS);
  - logs never contain transcripts, file names of user videos or keys, and the home folder is shown as `~`.
- **Licenses:**
  - VeroClip is AGPL-3.0-or-later;
  - ffmpeg is an LGPL build run as a separate program, and no GPL or non-free encoder may appear in the ffmpeg arguments we build (a unit test checks this);
  - new dependencies should be small, maintained and permissively licensed (MIT, BSD, Apache-2.0, ISC). Discuss anything copyleft, any native module, or any large framework in an issue first.
- **No Python and no PyTorch.** Native pieces are ffmpeg (a separate program), sherpa-onnx (Node bindings) and the link-import add-on, which is downloaded on demand.
- **Architecture:**
  - the interface has no Node access: files, processes, network calls to AI providers and secrets live in the main process, behind a typed bridge where every message is validated;
  - the shared packages (`packages/*`) never import Node, Electron or browser APIs;
  - times are source-video seconds everywhere.
- **Windows is a first-class platform:**
  - never assume POSIX paths, and test path logic with `path.win32` too;
  - think of user folders with accents and spaces (`C:\Users\João\Área de Trabalho`);
  - something that only works on the Mac isn't done.
- **Interface text:**
  - every string goes through i18next, in English (`packages/i18n/src/locales/en.json`) and Brazilian Portuguese (`pt-BR.json`);
  - if you don't speak Portuguese, add the English string and say so in the pull request: someone will translate it;
  - error messages say what happened and what to do next.
- **Test data is synthetic.** Tests, fixtures and docs never contain real people, shows, quotes from real videos, or political or religious topics. Use neutral labels ("Podcast A"). Real videos for local testing go in the git-ignored `local/` folder.
- **Style:** Biome formats the code (`pnpm exec biome check --write`). Commits are small, one logical change each, with a message that says what changed and why.

The same rules, written for AI coding agents, are in [CLAUDE.md](CLAUDE.md). The project is built with their help, and you're welcome to use them too: you're responsible for every line you submit, and the checks above apply all the same.

## License of contributions

VeroClip is licensed under the [GNU Affero General Public License v3.0 or later](LICENSE). By submitting a contribution, you agree that it's licensed under the same terms ("inbound = outbound"). You keep the copyright of your work. There's no contributor license agreement to sign.

You can certify that you have the right to submit your work with a sign-off line, following the [Developer Certificate of Origin](https://developercertificate.org/): commit with `git commit -s`. It's welcome, but not required.
