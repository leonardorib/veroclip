# Research: the caption preview with JASSUB (D-013)

**Checked:** 2026-11-08, on the owner's Mac (Apple M5, 10 cores, 24 GB, macOS 27, display at devicePixelRatio 2), in the built app (Electron 45, renderer served from `veroclip-app://`, the app's CSP). JASSUB 2.5.36 (npm `latest` was 2.5.37, published the same day; pnpm's release-age guard picked 2.5.36).

**Recommendation: go.** JASSUB draws the export's own ASS file over the preview, matches the ffmpeg + libass burn-in to the pixel, and costs well under a millisecond per frame here. The HTML fallback that D-013 allows isn't needed, so it wasn't prototyped.

## What was built

- `apps/desktop/src/renderer/src/components/caption-overlay.tsx`: `<CaptionOverlay ass video? toOutputTime? onReady? onError? ref />`. It fills the (positioned) preview panel; the ASS's PlayRes (1080×1920) is scaled to whatever size the panel has. The clock: give it the `<video>` and a source → output time mapping (D-023; `null` hides captions outside the clip), and it draws on every video frame (`requestVideoFrameCallback`) and after seeks. Or drive it with `ref.current.renderAt(outputSeconds)`. A new `ass` swaps in place: edits are coalesced, and the old frame stays until the new one is drawn (no flicker). Unmounting terminates the worker and frees libass.
- `lib/caption-renderer.ts`: the JASSUB wrapper, in canvas mode (`manualRender`), not video mode. In video mode JASSUB sizes its canvas to the `<video>` element's box, but our preview positions the whole source video inside an overflow-hidden 9:16 panel (`previewPlacement`), so captions must follow the panel, not the video.
- **Bundling** (`electron.vite.config.ts`): JASSUB's worker (`?worker&url`, ES-module worker), both WASM builds (SIMD "modern" with mimalloc, and plain) and their Emscripten glue (`?url`), and the six TTFs from `packages/captions/fonts/ttf` (alias `@caption-fonts`, `import.meta.glob`) are hashed renderer assets. All six fonts are preloaded (≈790 KB), so there's no flash of a fallback font when the template changes. `queryFonts: false`: system fonts are never queried. A bundled face (Poppins ExtraBold) is the default font, so JASSUB never loads its own Liberation Sans. The e2e test checks that every request is `veroclip-app:`/`blob:`/`data:`, that the WASM and the six TTFs load, and that JASSUB's default font doesn't. Note: Vite still emits JASSUB's `default.woff2` (146 KB, Liberation Sans, SIL OFL) into the build because `jassub.js` references it with `new URL(…)`; it's never loaded.
- The SIMD build is used when `WebAssembly` relaxed-SIMD validates (it does in Electron 45). The app isn't cross-origin isolated (no COOP/COEP headers), so libass runs single-threaded in the worker. That's enough (below); multithreading would need those headers on `veroclip-app://`.
- `/dev/captions` (dev and test mode only): the overlay over a 9:16 panel for each of the five templates, with synthetic word timings at any rate, a display-rate clock or a local video file, and test hooks (`window.__captionDev`).
- `apps/desktop/e2e/caption-overlay.e2e.ts`: the overlay draws (no ink before the first word, > 5000 ink pixels mid-sentence for `boxed`), redraws after a resize while paused, loads only bundled assets, and the GPL polyfill isn't bundled.
- `apps/desktop/e2e/caption-preview-bench.ts` (`npx playwright test -c e2e/bench.config.ts` after a build): the parity and performance numbers below.

## Parity with the export

Method: the same ASS file (from `generateAss`, 1080×1920, synthetic words at 4 words/s), the same moment (t = 1.299 s, frame 39 at 30 fps; ffmpeg's subtitles filter truncates the frame time to whole milliseconds), a flat `#4a4a6a` background. JASSUB: the dev page's parity panel (540×960 CSS px at devicePixelRatio 2 = a 1080×1920 canvas), screenshotted with Playwright. ffmpeg: our LGPL build (8.1.3, libass 0.17.5), cwd = the folder with the `.ass`, `color=…:s=1080x1920,format=rgb24,subtitles=x.ass:fontsdir=fonts`. At that moment `pop` is 50 ms into the active word's 80 ms scale-up, so the animation state is compared too.

| Template | Mean abs. difference (0–255) | Pixels differing by > 48 | Ink bbox JASSUB (x0,y0,x1,y1) | Ink bbox ffmpeg |
|---|---|---|---|---|
| karaoke | 0.71 | 0.053% | 314,1267,770,1425 | 314,1266,770,1425 |
| pop | 0.88 | 0.179% | 274,1223,805,1395 | 274,1223,806,1395 |
| one-word | 0.67 | 0% | 492,1150,592,1315 | 493,1150,592,1315 |
| boxed | 0.73 | 0.055% | 320,1259,764,1423 | 320,1259,764,1423 |
| clean | 0.77 | 0.096% | 140,1372,939,1545 | 140,1372,939,1545 |

Images (git-ignored): `.artifacts/caption-preview/parity/<template>-side-by-side.png` (JASSUB | ffmpeg | difference ×4, cropped to the caption area), the full frames `<template>-jassub.png` and `<template>-ffmpeg.png`, and `pop-zoom.png` (3× crop of both).

**Findings:** looked at side by side and zoomed, they are the same picture: same font, size, line positions, outline and shadow, keyword and highlight colors, the `boxed` highlight box (size, radius, position), and the same pop scale at that millisecond. The ink bounding boxes match within 1 px. The only differences are antialiasing at glyph edges (mean difference under 1 of 255; ≤ 0.2 % of pixels differ by more than 48), from the GPU compositing JASSUB's bitmaps versus libass's own blending in ffmpeg. The comparison blends in RGB; the real export is YUV 4:2:0, which softens colored edges slightly in the export itself; that's the encoder, not the caption renderer. Not compared: the preview at panel size (405×720 CSS px) against a downscaled export. libass renders directly at the canvas size there (810×1440 here), with positions and sizes from the script resolution (`LayoutResX/Y` set, so no aspect-ratio correction from the storage size); it looked right on screen.

## Performance

Method: the built app, the dev page with a 360p H.264 preview copy (640×360, 30 fps, a keyframe every 0.5 s, like the editor's) playing under the overlay in a 405×720 CSS px panel (an 810×1440 canvas). Each scenario ran 12 s. "Draw" is from `manualRender` to the frame being drawn (worker round trip plus libass plus the WebGL2 upload). "Frames missed by rVFC" counts jumps in `presentedFrames` (frames shown that the page never saw). CPU is `cumulativeCPUUsage` per process from `app.getAppMetrics()`, as a share of one core.

| Scenario | Overlay frames drawn | Skipped (busy) | Draw p50 / p95 / p99 / max (ms) | Video frames dropped | Frames missed by rVFC | Long tasks | Renderer CPU | GPU process CPU |
|---|---|---|---|---|---|---|---|---|
| video only (baseline) | – | – | – | 0 of 361 | 0 | 0 (0 ms) | 2% | 3% |
| karaoke, 4 words/s | 360 | 0 | 0.2 / 0.6 / 1.6 / 2.9 | 0 of 360 | 0 | 0 (0 ms) | 4% | 4% |
| pop, 4 words/s | 360 | 0 | 0.3 / 0.6 / 0.8 / 5 | 0 of 361 | 1 | 0 (0 ms) | 5% | 6% |
| one-word, 4 words/s | 361 | 0 | 0.6 / 1.2 / 1.5 / 4.3 | 0 of 360 | 0 | 0 (0 ms) | 6% | 9% |
| boxed, 4 words/s | 361 | 0 | 0.4 / 0.8 / 1.4 / 1.7 | 0 of 361 | 0 | 0 (0 ms) | 6% | 6% |
| clean, 4 words/s | 360 | 1 | 0.2 / 0.5 / 0.6 / 1.1 | 0 of 360 | 0 | 0 (0 ms) | 4% | 5% |
| pop, 8 words/s | 360 | 0 | 0.5 / 1 / 1.5 / 1.6 | 0 of 360 | 0 | 0 (0 ms) | 7% | 11% |
| boxed, 8 words/s | 361 | 0 | 0.4 / 0.7 / 0.9 / 1.6 | 0 of 361 | 0 | 0 (0 ms) | 5% | 7% |
| video only, CPU throttled ×4 | – | – | – | 0 of 360 | 1 | 0 (0 ms) | 77% | 1% |
| pop, 4 words/s, CPU throttled ×4 | 361 | 0 | 0.2 / 0.9 / 1.2 / 1.8 | 0 of 360 | 0 | 0 (0 ms) | 79% | 3% |
| boxed, 8 words/s, CPU throttled ×4 | 360 | 0 | 0.2 / 0.9 / 1.2 / 1.7 | 0 of 360 | 0 | 0 (0 ms) | 79% | 2% |
| video only, CPU throttled ×8 | – | – | – | 0 of 360 | 1 | 0 (0 ms) | 89% | 1% |
| pop, 4 words/s, CPU throttled ×8 | 360 | 0 | 0.3 / 1.9 / 2.4 / 3.2 | 0 of 360 | 0 | 0 (0 ms) | 91% | 3% |
| boxed, 8 words/s, CPU throttled ×8 | 361 | 0 | 0.1 / 1.3 / 1.9 / 9.8 | 0 of 360 | 0 | 0 (0 ms) | 90% | 2% |
| pop, 4 words/s, no video, every display frame | 720 | 1 | 0.5 / 0.9 / 1.2 / 7.5 | – | – | 0 (0 ms) | 7% | 9% |

This was the final run, with other heavy jobs running on the same machine. An earlier run on a quieter machine gave median draws of 0.1–0.3 ms, p99 ≤ 0.6 ms (2.6 ms for `one-word`) and renderer CPU of 2–3 %, the same as the video alone. Under DevTools throttling, the renderer CPU column is meaningless: Chromium throttles by busy-waiting the main thread.

**Findings:**
- At 4 and 8 words/s, with `pop` and `boxed` (the most animated), the overlay drew every one of the 360 video frames, skipped none, and never dropped a video frame (the one-frame rVFC gaps also happen with the video alone). Across all runs only two frames were skipped, in `clean` and the 60 Hz case; a skip just means the next frame is drawn instead. Median draw times are 0.2–0.6 ms and p99 is at most 1.6 ms. A few single frames reach 3–5 ms, probably when a new page of words is first rasterized; that's still far inside the 33 ms frame. There were no long tasks on the main thread. The overlay adds 0–5 % of one core to the renderer (and a little GPU-process time) over the video alone.
- The worst case, drawing on every display frame (60 Hz) with no video, still has a 0.5 ms median draw, at 7 % CPU.
- **Memory:** replacing the captions thousands of times (template and text edits) doesn't leak. JASSUB frees the previous track (`createTrackMem` calls `ass_free_track`, checked in its source), and the renderer's working set levels off as libass's caches fill (capped by JASSUB at 128 MB of bitmaps and 3000 glyphs by default). Mounting and unmounting the overlay 200 times (a new worker and WASM instance each time) doesn't leak either. Across 2,400 swaps the working set moved between 205 and 275 MB (a 3,600-swap run levelled off at 330–370 MB); across 200 mounts it stayed between 236 and 287 MB, ending lower than it started.
- Cold start (lazy route chunk, WASM compile, six fonts, first frame): 374 ms.

**The target Windows laptop** (mid-range, integrated graphics, 8 GB; D-019 performance target) is much weaker. This Mac's single-thread performance is roughly 2–3× a mid-range laptop's, and WASM is a little slower on x86. Chromium's CPU throttling (DevTools ×4 and ×8, a rough stand-in: it slows the page's main thread, and probably not the worker) raised p95 draw time to about 1 ms and 2 ms (one 9.8 ms outlier), still with no skipped or dropped frames. Even at 10× this Mac's cost, a draw would take a few milliseconds of a 33 ms frame budget, in a worker off the main thread. Estimate: no visible stutter at 30 fps on the target laptop. **Unverified on real Windows hardware**: the first Windows run should check `/dev/captions` with the bench.

## Licenses to ship with the app

JASSUB's npm package contains only its own MIT `LICENSE`; its build's notices file (`dist/license/all`, built by `Makefile_licence` in the JASSUB repo) isn't published. The About/Licenses screen and the bundled notices need, for JASSUB 2.5.36:

| Component | Where | License | What to ship |
|---|---|---|---|
| JASSUB | `jassub.js`, worker, glue | MIT | its `LICENSE` |
| libass | WASM | ISC | copyright + ISC text |
| FriBidi | WASM (statically linked) | **LGPL-2.1-or-later** | full LGPL-2.1 text, the notice, and the corresponding source (FriBidi + JASSUB's build) or a written offer |
| FreeType | WASM | FTL or GPL-2.0-or-later: we use **FTL** | FTL text, and the credit "Portions of this software are copyright © The FreeType Project (www.freetype.org). All rights reserved." in the docs |
| HarfBuzz | WASM | MIT ("Old MIT") | copyright + text |
| Brotli (WOFF2) | WASM | MIT | copyright + text |
| mimalloc | SIMD WASM | MIT | copyright + text |
| Emscripten runtime and libc (musl, libc++, compiler-rt) | WASM, glue | MIT / UIUC; Apache-2.0 WITH LLVM-exception | notices |
| expat | listed in JASSUB's license makefile | MIT | include if JASSUB's notices list it |
| abslink | renderer chunk and worker | Apache-2.0 | its license |
| throughput, lfa-ponyfill | bundled | MIT | their licenses |
| Liberation Sans (`default.woff2`) | emitted, never loaded | SIL OFL 1.1 | its license, or strip the file from the build |
| rvfc-polyfill | **not shipped** | **GPL-3.0** | nothing: aliased to an empty module |

The npm license string also names NTP, BSL-1.0, Zlib and MIT-Modern-Variant (from the bundled C libraries' sub-files).

**Shipped (2026-12-05).** JASSUB doesn't tag its releases: 2.5.36 is commit `ed0edc71b5` (published to npm five minutes after it), built with Emscripten 6.0.12, with five submodules (libass, FriBidi, FreeType, HarfBuzz, Brotli; no expat, though `Makefile_licence` still lists it). Instead of running JASSUB's license scripts, `apps/desktop/notices/sources.json` pins each library's license files at its submodule commit, and Emscripten's runtime, musl, libc++, libc++abi, compiler-rt and mimalloc texts at 6.0.12. `scripts/fetch-notices.mjs` fetches them into `notices/texts/`, and `scripts/notices.mjs` writes them, with every bundled npm package's texts, into `THIRD_PARTY_NOTICES.txt`, which the installer ships next to the app. Each release attaches the JASSUB and FriBidi sources at those commits (`scripts/release/sources.mjs`). Liberation Sans is no longer emitted: the build removes jassub.js's reference to it (`scripts/vite-plugins.ts`), since the app always passes a bundled face as `defaultFont`.

`lfa-ponyfill`'s install script (it downloads a Google Fonts list) is turned off in `pnpm-workspace.yaml`; it's only used if `queryFonts` is `'localandremote'`, which we never set.

## The unused polyfill

`jassub.js` imports `rvfc-polyfill` (GPL-3.0). Electron's Chromium has `requestVideoFrameCallback` natively, so the polyfill isn't needed: the renderer aliases the package to an empty module, and an e2e check makes sure its code never reaches the build.

## Not verified on Windows

- **2026-11-10, owner's Windows machine (AMD Vega 8, 100 % scale, `pnpm dev`):** the editor preview went black under the captions; turning captions off brought the video back. JASSUB 2.5.36 creates its caption canvas (WebGL2, WebGL1 and Canvas2D renderers alike) with `desynchronized: true`. On Windows, Chromium can present a low-latency canvas through its own DirectComposition layer, which doesn't keep the transparency, so the layer covered the video (the patch fixed it on the owner's machine). Playwright screenshots never showed it (they read Chromium's compositor output, not the screen), so e2e can't catch it. `patches/jassub@2.5.36.patch` sets `desynchronized: false`; `test/renderer/jassub-patch.test.ts` fails if an upgrade drops the patch. The latency gain doesn't matter here: captions follow the video's frames.
- Everything above ran on macOS only. On Windows: JASSUB's worker and WASM loading from `veroclip-app://` (same Chromium, expected to work), the WebGL2 path on Intel/AMD integrated GPUs (JASSUB falls back to WebGL1, then Canvas2D), and real performance on the target laptop.
- Font file names and asset URLs have no path logic (Vite assets and URLs only), so no `path.win32` concerns.
