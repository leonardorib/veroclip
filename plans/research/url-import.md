# Research: importing videos from a URL

**Researched:** 2026-11-07, for [Q-011](../OPEN-QUESTIONS.md).

## yt-dlp's JavaScript runtime (checked 2026-11-07)

- Since November 2025, full YouTube support in yt-dlp needs an **external JavaScript runtime**. Without one, YouTube support is "deprecated". [Gigazine](https://www.gigazine.net/gsc_news/en/20251113-yt-dlp-required-deno-javascript-runtime)
- **Supported runtimes:** Deno, Node, QuickJS (also QuickJS-ng) and Bun. Only Deno is enabled by default; the others are switched on with `--js-runtimes`. [yt-dlp man page](https://man.archlinux.org/man/extra/yt-dlp/yt-dlp.1.en), [yt-dlp issue #15012](https://github.com/yt-dlp/yt-dlp/issues/15012)
- **Minimum versions** (issue #15012): Node 20.0.0, QuickJS 2023-12-9 (2025-4-26 or later recommended for speed), Bun 1.0.31.
- The scripts yt-dlp runs in that runtime (yt-dlp-ejs) come bundled in the official yt-dlp executables.
- **Implication for us:** Electron can't serve as the Node runtime, because the app turns off Electron's `RunAsNode` fuse (security basics). We'd ship Deno (tens of MB), or QuickJS (small but slower; its speed on YouTube needs testing).

## yt-dlp packaging (first notes, before building)

- yt-dlp is released under the Unlicense (public domain). The official standalone executables are PyInstaller builds that carry their own Python, so we don't install Python. They also bundle third-party libraries under their own licenses, which go on our Licenses screen.
- PyInstaller executables are a frequent source of antivirus false positives. On macOS, a single-file PyInstaller build unpacks its libraries at run time, which may clash with notarization and the hardened runtime. If it does, use yt-dlp's folder (non-single-file) macOS build and sign every file inside it. Check this early in packaging.

## Building link import: measurements and findings (2026-11-08)

Done while building the first fetch script (since replaced by the add-on, D-028), `media/ytdlp.ts` and `pipeline/import-link.ts`. Machine: Apple Silicon Mac, home broadband, YouTube. Replaces the first notes above where they differ.

### What is pinned

| | Version | Asset | Download | Installed | sha256 |
|---|---|---|---|---|---|
| yt-dlp (macOS, arm64 and x64) | 2026.10.26 (stable, newest on 2026-11-08) | `yt-dlp_macos.zip` (onedir) | 54.2 MB | 129 MB, 134 files, universal arm64+x86_64 Mach-Os | `20d98fa6…3ef1` |
| yt-dlp (Windows x64) | 2026.10.26 | `yt-dlp_win.zip` (onedir) | 23.9 MB | 41 MB | `fd51b212…7419` |
| Deno, macOS arm64 | 2.9.8 | `deno-aarch64-apple-darwin.zip` | 38.8 MB | 82 MB | `9f0bf660…c98e` |
| Deno, macOS x64 | 2.9.8 | `deno-x86_64-apple-darwin.zip` | 42.8 MB | 99 MB | `4b2f5edd…eb2c` |
| Deno, Windows x64 | 2.9.8 | `deno-x86_64-pc-windows-msvc.zip` | 42.9 MB | 98 MB | `cba84b26…93bf` |

The full hashes are in `apps/desktop/src/main/link-tools/pins.ts` (they were in the fetch script until 2026-12-01). They were computed after downloading and match the digests GitHub shows. The script installs into `apps/desktop/resources/bin/<platform>/`: `yt-dlp/yt-dlp[.exe]` plus `_internal/`, `deno[.exe]`, `ytdlp-BUILDINFO.txt`, `licenses/`. It runs on any host with `--platform`; it checked the Windows and macOS x64 extractions from the Mac (the tools were not run). Installed total for macOS arm64: about 211 MB.

- **Homebrew's yt-dlp is the same code.** It reports 2026.10.26, git head `c91f8de0b`, the same commit as the standalone build. Differences: Homebrew's is the pip variant (Python 3.15 on the system), the standalone bundles Python 3.14, curl_cffi, brotli, websockets and yt_dlp_ejs 0.8.0. A nightly (`2026.11.04.232659`) exists but we pin stable.
- **Licenses to list on the Licenses screen:** yt-dlp itself is the Unlicense. The macOS and Windows zips carry `_internal/THIRD_PARTY_LICENSES.txt` (243 KB, 40 components); the fetch script copies it to `licenses/yt-dlp-THIRD_PARTY_LICENSES.txt`, and it should be shown as is. Deno is MIT (`licenses/deno-LICENSE.md`); its embedded V8 and Rust crates are covered by Deno's own notices, which the zip does not include, so a full list for Deno would have to come from its repository.

### Deno against QuickJS-ng: Deno wins by a wide margin

Same video (a 19 s clip), same machine, `-J` (metadata, which needs the JavaScript runtime to list the formats), caching off, three runs each, using the onedir build:

| Runtime | Time per yt-dlp call | Size |
|---|---|---|
| Deno 2.9.8 | **5.2, 5.6, 5.7 s** | 82 MB |
| QuickJS-ng 0.18.0 | **18.1, 18.6, 20.8 s** | 1.4 MB |
| none | 3.6 s, but formats are missing and yt-dlp warns | |

yt-dlp does not cache that JavaScript work between calls (tested with `--cache-dir`: still 20 s on runs 2 and 3). We call yt-dlp three times per import (metadata, audio, video), so QuickJS would add about 40 s to every import. **Decision: Deno, as D-015 says.** QuickJS-ng would only be worth revisiting if yt-dlp learns to cache that work or the three calls become one.

- **Trap, caught on the first try:** `--js-runtimes quickjs:<path>` *adds* a runtime; Deno stays enabled by default and is used if it is on PATH. Our first "QuickJS" numbers (about 9.6 s, close to Deno's) were actually Deno from Homebrew. The module always passes `--no-js-runtimes --js-runtimes deno:<bundled path>`, which also guarantees that packaged builds never use something from PATH. A unit test pins this.
- Each call spends about 4 to 5 s in the JavaScript runtime and startup. A possible later optimization: do the audio download with `--dump-single-json --no-simulate`, which prints the metadata and downloads in one call (saves one call, about 5 s).
- Deno writes its own cache under `~/Library/Caches/deno` (`DENO_DIR`). `runProcess` has no `env` option yet; setting `DENO_DIR` to a folder under our data root would keep the machine tidy. Not done.

### macOS single file against the zipped folder (onedir): onedir

| `--version` startup | run 1 | run 2 | run 3 |
|---|---|---|---|
| `yt-dlp_macos` (single file, 37 MB) | 4.9 s | 5.4 s | 5.2 s |
| onedir (`yt-dlp_macos.zip`) | 0.8 s | 1.4 s | 1.3 s |

A whole `-J` call took 9.0 s with the single file and 5.6 s with onedir. The single file unpacks itself into a temp folder at every start (this is also where it keeps unsigned code that hardened-runtime notarization cannot cover, and its bootloader leaves an orphan child if the parent is killed on cancel). **Onedir on both platforms.** The Windows `yt-dlp.exe` single file was not measured (no Windows machine); `yt-dlp_win.zip` is the same PyInstaller onedir layout, and is what the script installs.

### What happened end to end

`pnpm cli import-link https://www.youtube.com/watch?v=eRsGyueVLvQ --lang en --max-height 144` (Blender's *Sintel*, 14:48, Creative Commons; 128p H.264, about 19 MB plus 14 MB of audio): metadata at 4.4 s, **audio ready at 13.9 s**, project created at 25.8 s. Result: `source/audio.webm` (opus) and `source/video.mkv` (H.264 + opus; yt-dlp picks mkv because opus can't go in mp4), `project.json` with `source.kind = link`. The size estimate from the metadata was 33 MB for a 33 MB download.

- **Resuming works:** a download killed after 11 s restarted with "Resuming download at byte 29067981" and finished, leaving no `.part` file.
- **Format choice:** `-f 'bv*[height<=N]+ba/b[height<=N]'` with `-S res,vcodec:h264,fps` picks H.264 at the same resolution (cheap to decode on the 8 GB target; AV1 and VP9 are heavier to decode for every frame of face tracking). Note that `bv*` includes combined formats: for a 272p cap yt-dlp took the single combined format 18, with no merge step.
- **The audio is downloaded twice** (once alone for early transcription, once inside the merged video). On a typical talk that is a few percent of the bytes. The separate `audio.*` file stays in `source/` for the caller to delete once its transcription has read it.
- **Messages:** YouTube's current error text is mostly generic. A made-up id, a removed video and many private ones all print `This video is unavailable`, so the app says "removed or made private" for them. Captured on yt-dlp 2026.10.26: unavailable, age gate (`Sign in to confirm your age…`), unsupported site (`Unsupported URL`), not a URL, no DNS, proxy refused, a 404 on Vimeo, a live recording that isn't ready. Private, region-blocked, bot check, members-only, live and "YouTube changed" could not be reproduced on demand; the classifier handles the text that yt-dlp's source and issue tracker give for them, and the tests mark those samples as "documented". Live streams and premieres are also caught from the metadata (`live_status`), before any download. A real "private video" and a real region block need a check once the owner has an example (Waiting on owner).

### Not verified / to do when packaging

- **Windows:** nothing here was run on Windows (the script fetched and extracted `win32-x64`; tool start-up, antivirus behavior on a PyInstaller onedir folder, `taskkill` on cancel leaving an ffmpeg child, and paths with accents are untested).
- **macOS signing and notarization** (no longer needed for yt-dlp and Deno since D-028: the app downloads them and doesn't ship them; kept for reference):
  - The yt-dlp onedir has 102 `.so` and `.dylib` files plus `Python.framework`, all ad-hoc signed by yt-dlp. Each Mach-O must be re-signed with our identity and the hardened runtime (`codesign --deep` isn't enough for nested code; sign them one by one).
  - Deno ships signed by Deno's team with the hardened runtime and these entitlements: `allow-jit`, `allow-unsigned-executable-memory`, `allow-dyld-environment-variables`. When we re-sign it with our identity we must keep them, or V8 will crash at launch.
  - yt-dlp's Python may also need `disable-library-validation` if any library keeps another signature; if everything is re-signed with our identity it shouldn't.
- **Size:** about 211 MB installed on macOS arm64. The onedir is universal (arm64 + x86_64); thinning every Mach-O to arm64 with `lipo -thin` and re-signing should save about 60 MB. Windows is about 140 MB.
- **yt-dlp too old:** this case maps to the `linkYtdlpOutdated` message, which points to Settings → Link import → "Check for updates" (D-028).
- **CI watching new yt-dlp releases** (PLAN.md §4) is not built yet.

## The add-on, measured (2026-12-01, D-028)

On the dev Mac (Apple Silicon, home broadband), through `pnpm cli link-tools` and the same service the app uses:

- **Install from GitHub:** 14 s in all for the pinned yt-dlp 2026.10.26 and Deno 2.9.8 (93 MB of zips): download, extraction with the system `tar`, both tools started (`--version`), swap. The zips are deleted afterwards.
- **Update:** GitHub's API reported yt-dlp 2026.11.23 as the latest release. The app downloaded `yt-dlp_macos.zip`, checked it against the release's `SHA2-256SUMS`, kept the installed Deno, and swapped the new copy in.
- **A real link import with the updated add-on:** Blender's *Sintel* (Creative Commons, 14:48) at 144p: audio ready in 13.7 s, project created in 21.9 s.
- **Not verified on Windows:**
  - extraction with `System32\tar.exe` (the in-process fflate fallback is unit-tested only);
  - whether Defender scans, slows or quarantines the downloaded `yt-dlp.exe` and its `_internal` folder (the app then reports `linkToolsBlocked`);
  - renaming the add-on folder for an update or a removal while an antivirus holds a file (`linkToolsBusy`, retried briefly first);
  - downloads through a corporate proxy (Node's `fetch` doesn't use the system proxy).
