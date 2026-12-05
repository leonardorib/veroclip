# Research: caption rendering

**Researched:** 2026-11-07, for [Q-009](../OPEN-QUESTIONS.md).

## libass / ASS (from general knowledge, unverified)

- libass is the ASS subtitle renderer that ffmpeg's `subtitles` filter uses. It has a permissive license (ISC), it's mature (mpv, VLC and Aegisub use it), and it renders during the same ffmpeg pass as the video, at negligible extra cost.
- **What ASS can do:**
  - Karaoke timing (`\k`) and per-word animation (`\t`: scale, color, rotation and blur over time, with a simple easing exponent).
  - Fades (`\fad`), motion (`\move`), outlines, shadows and clipping.
  - Vector drawing (`\p`), which can draw shapes such as rounded boxes behind words. That requires measuring text with the font's metrics.
- **What ASS can't do well:**
  - Color emoji. libass doesn't render color emoji fonts well. Workaround: overlay emoji images with ffmpeg at the right timestamps.
  - Gradients, arbitrary easing curves, and complex effects.
- **Matching the preview to the export:** JASSUB, a libass build compiled to WebAssembly (used by Jellyfin's web player, among others), can draw the same ASS file over a `<video>` element in real time. The preview and the export would then use one engine. Its performance with fast word-by-word animation still needs checking.

## libass behaviour that the caption generator relies on (2026-11-08)

Checked in the libass source (master, ~0.17.5: `ass_font.c`, `ass_render.c`, `ass_parse.c`) and confirmed by burning the generated files in with our LGPL ffmpeg 8.1.3 + libass 0.17.5 (`apps/desktop/resources/bin/darwin-arm64/ffmpeg`), cwd = the job folder, relative file names, `subtitles=x.ass:fontsdir=fonts`, `h264_videotoolbox`.

- **Font size:** libass sizes a face so that `\fs` equals usWinAscent + usWinDescent (GDI/VSFilter behaviour), not the em. `packages/captions` stores sizes as em pixels and converts (`assFontSize`).
- **Positioned events:** with `\pos` and `\an5`, the event is centered on its advance-width box horizontally and on the win-metrics line box vertically. Ink extents don't count. So word positions and box positions can be computed exactly from advance widths + kerning.
- **Drawings (`\p1`):** the bbox is the drawing's own point bbox; a path starting at 0,0 centers exactly with `\an5`.
- **Escapes:** `\{` and `\}` print literal braces (works in 0.17.5; verified on video). `\n`, `\N`, `\h` are the only other backslash escapes; we put U+2060 (word joiner) between a user backslash and n/N/h. No bundled font has U+2060, but HarfBuzz hides default-ignorables, so it renders with zero width (verified: the highlight box, sized from our measurement, still fits the word exactly).
- **Our ffmpeg build** uses `--disable-autodetect`, so libass has no system font provider: only fonts from `fontsdir` are used. Good for consistency, but every file in that folder is tried as a font ("Error opening memory font 'OFL.txt'"), so the TTFs live alone in `packages/captions/fonts/ttf/`.
- **`LayoutResX/Y`** are set to the output size next to `PlayResX/Y`. libass ≥ 0.17 then ignores the storage size for aspect-ratio correction. This matters for JASSUB, which may be given the source video's size while drawing over a cropped preview. **Not yet verified in JASSUB.**

## Caption fonts (2026-11-08)

- google/fonts (commit 5bb2873) has **static** TTFs for Poppins, Anton, Bebas Neue and Archivo Black; Montserrat and Inter are variable-only there, so we skipped them.
- Poppins Bold's name ID 1 is plain "Poppins" (Bold is a style), which could match a user-installed Poppins Regular on renderers with a system font provider. We bundle SemiBold, ExtraBold and Black, whose name ID 1 families are unique ("Poppins ExtraBold", …).
- Poppins has no Latin kerning at all (GPOS only has Devanagari mark features). Anton, Archivo Black and Bebas Neue do kern; their pairs are in the metrics table.
- Measurement accuracy: measured widths match libass rendering to within a pixel or two at 70–150 px (the boxed highlight's padding is visibly symmetric on burned-in frames).

## Visual check of the five templates (2026-11-08)

Rendered all five templates over 8 s of a 9:16 crop of a real podcast (and 1:1, 720×1280), with a cut, keywords, a text edit, braces, a backslash and 27-letter words. Findings, all fixed before commit:
- The highlight box nearly touched the next word: box templates now get a wider word gap (padding + outline + 0.12 em).
- The pop scale (118 %) made long words collide with neighbours: the layout now gives each word a `maxScale`, and the pop caps at it.
- Too-wide single words shrink the page's font size; nothing clipped at 1080 or 720 px wide.
