# Research: the render engine (M3 rendering, M4 burn-in and formats)

**Measured:** 2026-11-08, Apple M5 (10 cores), macOS 27.0.1, our LGPL ffmpeg 8.1.3 build (`scripts/ffmpeg/build-macos.sh`), `h264_videotoolbox`. Code: `apps/desktop/src/main/render/`, `packages/core/src/render-layout.ts`, CLI `pnpm cli render` / `pnpm cli contact-sheet`.

## How a render is built

One ffmpeg process per clip, one pass (`buildRenderPlan`, pure):

1. **One input per kept range**, seeked at the input level: `-ss <start> -t <dur> -i src`. A clip from the third hour never decodes the first two. ffmpeg's accurate seek (on by default when transcoding) decodes from the keyframe before `start` and drops frames up to it, so the first frame of each input is source time `start` at pts 0.
2. **Pieces:** `layoutPieces` (core) cuts the output into pieces that sit inside one kept range and under one layout. A range with several pieces is `split` and each branch is `trim`med (`start`/`end` relative to the range start) and `setpts=PTS-STARTPTS`. Pieces of a range run in time order, so the branches drain one after the other and nothing piles up.
3. **Layouts**, at source resolution, then scaled to the output size (`lanczos`, BT.709 matrix, `setsar=1`):
   - `single`: `crop` with the pixels from core `resolveCrop` (the function the CSS preview uses) → `scale`.
   - `split`: `split=2` → two crops shaped like the two panels → `vstack`. Panels come from core `splitPanels`: 9:16 is 960 + 960, 4:5 (1350 tall, odd half) is 674 + 676.
   - `fit`: `split=2`; background = the centered cover crop (`resolveCrop` at the output aspect), scaled to a quarter of the output size, `gblur` (sigma = 3% of the output width, applied at quarter size), dimmed with `lutyuv` (×0.7 above black), scaled back up; foreground = the whole frame at output width (core `fitPlacement`); `overlay`. Never `boxblur`: it is GPL-only and absent from our build.
4. **Concat:** the pieces of a range are concatenated (video only), then the ranges are concatenated **with their audio** (`concat=n=R:v=1:a=1`). The concat filter starts each segment at the end of the longer stream of the previous one, so any sub-frame difference between a range's video and audio is absorbed at that cut and never accumulates.
5. **Audio per range:** `aresample=48000:async=1:first_pts=0` → `atrim=end=<dur>` → `aformat=fltp/48k/stereo` (5.1 is downmixed) → `afade` in and out over 6 ms.
6. **After the concat:** `fps=<source rate snapped, max 60>`, `setsar=1`, `format=yuv420p`, then `subtitles=captions.ass:fontsdir=fonts` (libass, same pass). ffmpeg runs with `cwd` = a per-job folder holding `captions.ass` and `fonts/*.ttf` (all six caption fonts, 790 KB), so the filter string only ever holds relative names (the Windows `C:` rule, PLAN.md §7). The source and output paths only appear as `-i` / output arguments.
7. **Output:** H.264 via the detected encoder (`h264EncoderArgs`), GOP 2 s, about 9 Mbps for 1080×1920 at 30 fps (scaled by pixel count, ×1.25 above 40 fps: 11.3 Mbps at 60 fps, 4 Mbps for 720×1280), AAC 192k stereo 48 kHz, BT.709 tags, `+faststart`. Written to `.<name>.partial.mp4` and renamed on success; on cancel or failure the partial file and the job folder are deleted. Free space is checked first (estimated size ×1.5 plus 200 MB).

Caption times: `generateAss` maps words through `mapSpanToOutput` (D-023), so the ASS file is already on the output timeline, which is what the `subtitles` filter sees after the concat (words inside a cut are dropped, a word clipped by a cut is kept if half of it survives: `timeWords`). On the renders below, captions change in step with the cuts.

## Measurements

| Clip | Source | Output | Speed (× realtime, wall, whole CLI render) |
|---|---|---|---|
| 60 s single at 2 h 20 min, captions | AV1 1080p60 (`podcast-b`) | 1080×1920 60 fps | 3.7× (16.3 s) |
| same | AV1 1080p60 | 720×1280 60 fps | 6.4× (9.3 s) |
| 27 s single → split → single, captions | AV1 1080p60 | 1080×1920 | 2.8–3.2× |
| 18 s fit, no captions | AV1 1080p60 | 1080×1920 | 2.3–3.2× |
| 46.5 s, 3 kept ranges, captions | VP9 1080p30 (`podcast-a`) | 1080×1920 30 fps | 7.1× (6.6 s) |
| 60 s fit, captions | VP9 1080p30 | 1080×1920 30 fps | 6.7× (9.0 s) |
| 20 s single 1:1, captions | VP9 1080p30 | 1080×1080 | 6.9–10× |

Variation between runs (2.3–3.2× on the same command) comes from other jobs on the machine.

**Where the time goes** (18 s of the AV1 source, `-benchmark`): decode alone 0.97 s (18.6×), + crop and lanczos upscale to 1080×1920 1.40 s (13×), + `h264_videotoolbox` encode 4.9 s (3.7×). **The hardware encoder is the bottleneck** at about 220 frames/s for 1080×1920; 60 fps sources cost twice the frames of 30 fps ones. Seeking deep into a 2.6 h file costs nothing measurable.

**Memory:** a 50 s clip from 3 kept ranges with single/fit/split layouts on the AV1 source peaked at 464 MB RSS (3.7×); one range with one layout peaked at about 200 MB. Each extra kept range opens another decoder (about 130 MB for 1080p AV1 with dav1d). Fine for typical clips (1–3 ranges) on an 8 GB laptop; a clip trimmed into many pieces (10+) could reach 1.5 GB. If that shows up, either merge close ranges into one input with `trim`/`atrim` (decoding the short gaps), or limit decoder threads per input.

## What was checked on real footage

Artifacts in `.artifacts/renders/` (git-ignored): MP4s, `*.sheet.png` contact sheets, `*.cut*.png` frame strips around cuts.

- **ffprobe on every render:** h264 High + aac LC, even dimensions, yuv420p, `color_space=bt709`, both streams start at 0.000, video and audio durations equal to the sum of the kept ranges exactly (e.g. 46.500 s, 1395 frames at 30 fps; 60.000 s, 3600 frames at 60 fps).
- **A/V sync against the source:** audio cross-correlated with the source at mapped times (after the first, second and third range, and 50 s into a clip at 2 h 20 min): offset 0 to 0.6 ms.
- **Video timing:** with segments cut at the camera cuts found by `scdet` (1267.883 s, 1274.033 s), the layout switches on exactly the first frame of the new shot (`av1-mixed-cuts.png`); at range joins the first frame of the next range is the requested source time (`av1-cut-single.cut.png`, `vp9-3ranges.cuts.png`).
- **Clicks at cuts:** around each cut, the largest sample-to-sample jump is below the largest jump elsewhere in the same 100 ms (0.037 vs 0.26, 0.0002 vs 0.07), and the 1 ms envelope dips to about 0 at the cut and recovers over the 6 ms fade.
- **Looked at:** 9:16 single, split (both people on the wide shot) and fit (blurred, dimmed background), a mixed clip, two- and three-range clips, 1:1, 4:5 at 720p (split panels 450 + 450), VP9 and AV1 sources. Captions render in the bundled fonts with PT-BR accents (`JOÃO`, `ESTÁ`, `PRÓXIMA`).
- **HDR/10-bit:** a synthetic 10-bit HEVC source tagged BT.2020 (VideoToolbox only writes the matrix tag, so the check looks at primaries **or** matrix) renders as 8-bit yuv420p tagged BT.709 with sane colors (integration test).

## Findings and open points

- **HDR (PQ/HLG) is not tone mapped.** The LGPL build has no zscale or libplacebo, and the `colorspace` filter knows no PQ/HLG transfer, so BT.2020 sources are converted with `colorspace` treating the transfer as BT.2020 SDR: correct hues, but HDR comes out flat and dim. Options if iPhone HDR matters: add zimg (WTFPL) to our ffmpeg build and use `zscale`+`tonemap`, or VideoToolbox's tone mapping on macOS.
- **The `scale` filter changes the SAR** when the even-rounded crop isn't exactly the output's shape (608×1080 → 1080×1920 is 0.06% off), and `concat` refuses inputs with different SARs. Every layout chain ends with `setsar=1` (the 0.06% stretch is invisible).
- **Packaging:** the caption fonts must ship in `resources/fonts` (`captionFontsDir`). `electron-builder.yml` needs an `extraResources` entry from `../../packages/captions/fonts/ttf` to `fonts`; not added yet.
- **Speed knobs not tried yet:** VideoToolbox `-prio_speed 1` or `-realtime 1`, and 30 fps output for 60 fps sources (halves the encode). Quality versus speed needs the owner's eye.
- **`h264_amf` leaves the H.264 VUI empty (2026-11-10, BtbN n8.1.3, AMD Radeon Vega 8).** It ignores `-color_primaries/-color_trc/-colorspace`, so the stream says "unknown" and decoders assume BT.601: the parity check scored 16.5/7.0/9.0 with green decoding as (18, 255, 8). The encoder has no option for it; the `h264_metadata` bitstream filter (part of libavcodec, in both our builds) writes BT.709 limited into the SPS after encoding, which brings parity back to 2.1/2.2/4.9. Every export runs it, whatever the encoder. The preview copy (ingest) has the same gap with AMF but passes the source's own tags through, so it can't use a fixed BT.709; not handled yet.
- **Captions in split/fit:** the templates place captions around 60% height, which sits on the split seam or the bottom of the fit foreground. That's a template choice (packages/captions), not a render issue.

## Not verified on Windows

- ~~`subtitles=captions.ass:fontsdir=fonts` with `cwd` in an accented folder, and font loading in our Windows build (D-030).~~ Works (2026-12-02, owner's Windows 11 machine: a `%TEMP%\Área de Teste João\` data folder; see ffmpeg-builds.md).
- NVENC / QSV with this filtergraph (bitrate and `-g` behavior), and the speed of every encoder on the reference laptop. AMF and `h264_mf` render correctly with our build (owner's Windows machine, 2026-12-02; AMF's parity scores match 2026-11-10's).
- `fs.statfs` free-space numbers on NTFS and network drives; renaming the partial file while antivirus scans it (`withFsRetry` is used).
- Memory and speed of 1080p AV1 decode with several ranges on the 8 GB laptop.
