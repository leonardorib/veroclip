/**
 * The hidden face-analysis page's entry (analysis.html). Its code lives in src/analysis,
 * outside the renderer root: an HTML `src="../analysis/…"` worked in the build, but the
 * dev server resolved it against the URL (`/analysis/page/main.ts`) and answered with
 * index.html, so the page never loaded under `pnpm dev`. An import from inside the root
 * resolves the same way in both.
 */
import '../analysis/page/main'
