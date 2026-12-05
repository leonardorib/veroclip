# jassub@2.5.36.patch

**What it changes:** JASSUB's three caption renderers (`dist/worker/renderers/`: WebGL2,
WebGL1, Canvas2D) create their canvas with `desynchronized: false` instead of `true`.

**Why:** found 2026-11-10 on the owner's Windows machine (AMD Radeon Vega 8, 100 % scale).
With captions on, the editor preview turned black once the first caption was drawn: the
caption text showed on a solid black layer that covered the video. Turning captions off
brought the video back. macOS was never affected.

## The mechanism (most likely; the fix confirms it, the mechanism wasn't observed directly)

- The preview is layers: the video canvas, with the caption canvas on top. The caption
  canvas is transparent (alpha 0) everywhere except the words.
- Normally Chromium's compositor blends every layer using alpha and hands Windows one
  finished image.
- `desynchronized: true` asks for low latency (meant for pen drawing). On Windows, Chromium
  can then give the canvas its own surface that Windows shows directly (DirectComposition),
  skipping the compositor's blend.
- On that path the transparency was lost, so every transparent pixel showed as black.

Playwright screenshots read Chromium's composed image, not the screen, so the e2e suite
can't see this bug. It only shows on a real Windows screen.

## Whose bug

- **Mostly Chromium on Windows, possibly with the GPU driver.** `desynchronized` is a timing
  hint and must not change what is drawn.
- **JASSUB's default makes it likely:** captions follow video frames, so low latency gains
  nothing, and a transparent overlay is the fragile case. JASSUB has no option to turn it
  off, hence a patch rather than a setting.

## Keeping it

- `apps/desktop/test/renderer/jassub-patch.test.ts` fails if any renderer has
  `desynchronized: true` again.
- **On a JASSUB upgrade:**
  - recreate the patch with `pnpm patch jassub@<version>`, then `pnpm patch-commit <dir>`;
  - rename this file to match;
  - drop both if upstream makes the flag `false` or configurable.
- After changing `patchedDependencies`, `pnpm install` may say "Already up to date" without
  applying the patch. Run `pnpm install --config.optimistic-repeat-install=false`.
- **Not yet done:** report to JASSUB (ask for an option or a `false` default) and to
  Chromium (minimal page: a transparent desynchronized canvas over a video).

More context: `plans/research/caption-preview.md`.
