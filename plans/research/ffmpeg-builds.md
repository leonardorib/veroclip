# Research: the LGPL ffmpeg builds we bundle

**Researched and built:** 2026-11-08, for [D-012](../DECISIONS.md#d-012--ffmpeg-lgpl-build-with-os-and-hardware-encoders-no-libx264), milestone M4.

**Update 2026-12-02 ([D-030](../DECISIONS.md#d-030--windows-ffmpeg-our-own-minimal-lgpl-build-not-btbns)):** Windows now uses our own cross-build too (next section but one). The BtbN section is kept as the record of what it replaced.

## Summary

| | macOS (arm64, x64) | Windows (x64) |
|---|---|---|
| How | Our own build from source: `scripts/ffmpeg/build-macos.sh` | Our own MinGW-w64 cross-build: `scripts/ffmpeg/build-windows.sh`, checked by `verify-windows.mjs` (D-030; was BtbN's prebuilt release) |
| FFmpeg | 8.1.3 release tarball | 8.1.3 release tarball (the same) |
| License | LGPL 2.1 or later | LGPL 2.1 or later (BtbN's was LGPL 3) |
| Output (git-ignored) | `apps/desktop/resources/bin/darwin-arm64/`, `darwin-x64/` | `apps/desktop/resources/bin/win32-x64/` |
| Size | ffmpeg 24.6 MB + ffprobe 24.4 MB (arm64); 30.0 + 29.9 MB (x64) | ffmpeg.exe 36.3 MB + ffprobe.exe 36.1 MB, static (BtbN shared: 165.9 MB) |
| Compressed (zip -9) | 11.6 + 11.5 MB (gzip, arm64) | 30.6 MB for both (BtbN shared: 69.0 MB) |

Folder names follow Node's `process.platform-process.arch` (also electron-builder's `${platform}-${arch}`): the Intel Mac build compiles as `x86_64` but lands in `darwin-x64`.

FFmpeg 9.0.2 is also out (2026-09-18) and BtbN builds it too (`n9.0.2-...-win64-lgpl-9.0.zip`). We pin 8.1.x as the brief says; moving to 9.x is a version bump in both scripts plus a re-run of the checks.

## macOS build

### What is pinned

All tarballs are checked against a sha256 in the script. Cross-checks done on 2026-11-08: ffmpeg against its GPG signature (key `FCF986EA15E6E293A5644F10B4322F04D67658D8`, from [ffmpeg.org/ffmpeg-devel.asc](https://ffmpeg.org/ffmpeg-devel.asc)); dav1d against its published `.sha256`; fribidi, harfbuzz and libass against the digest GitHub shows for the release asset; freetype was downloaded over https from savannah only.

| Component | Version | License | Source |
|---|---|---|---|
| ffmpeg | 8.1.3 | LGPL 2.1+ | https://ffmpeg.org/releases/ffmpeg-8.1.3.tar.xz |
| libass | 0.17.5 | ISC | https://github.com/libass/libass/releases/download/0.17.5/libass-0.17.5.tar.xz |
| freetype | 2.14.3 | FTL (we use it under this, not the GPL option) | https://download.savannah.gnu.org/releases/freetype/freetype-2.14.3.tar.xz |
| fribidi | 1.0.17 | **LGPL 2.1+** | https://github.com/fribidi/fribidi/releases/download/v1.0.17/fribidi-1.0.17.tar.xz |
| harfbuzz | 15.0.0 | MIT | https://github.com/harfbuzz/harfbuzz/releases/download/15.0.0/harfbuzz-15.0.0.tar.xz |
| dav1d | 1.5.4 | BSD-2-Clause | https://downloads.videolan.org/pub/videolan/dav1d/1.5.4/dav1d-1.5.4.tar.xz |

The exact sha256 values are in the script and in each `BUILDINFO.txt`. Versions are the latest stable that were at least about two weeks old on 2026-11-08, except freetype (2.15.0 had been out for a month, 2.14.3 was kept as the conservative pick).

### How it is configured

The exact line is written to `BUILDINFO.txt`. The main choices:

- **No `--enable-gpl`, `--enable-nonfree` or `--enable-version3`.** `ffmpeg -L` reports "GNU Lesser General Public License ... version 2.1 or later".
- **`--disable-autodetect`** plus explicit `--enable-...`, and `PKG_CONFIG_LIBDIR` pointing at our private prefix, so nothing from Homebrew (this Mac has GPL ffmpeg dependencies installed) can leak in.
- **Static libraries:** libass, freetype, fribidi, harfbuzz and dav1d are static. `otool -L` shows only `libSystem`, `libz`, `libiconv`, `libbz2` and `/System` frameworks (VideoToolbox, AudioToolbox, CoreMedia, CoreVideo, CoreFoundation, CoreText, CoreServices, ApplicationServices). harfbuzz needs no libc++.
- **libass without fontconfig, with Core Text kept on.** Fonts come from `fontsdir=`. Core Text stays on as a fallback for glyphs the bundled font lacks (a missing family falls back to Helvetica; see the test below). libunibreak is off.
- **harfbuzz** is built with only the shaper (no raster/vector/gpu/subset, no ICU, no glib) but with FreeType support, because ffmpeg's `drawtext` needs `hb-ft.h`.
- **`--disable-network`.** ffmpeg only ever sees local files, and there is no TLS library in the build. If yt-dlp is ever pointed at this ffmpeg for HLS downloads, revisit this.
- **libavdevice is on, but only the `lavfi` input device** (`--disable-indevs --disable-outdevs --enable-indev=lavfi`). `-f lavfi` is a libavdevice component; the first build disabled avdevice and could not run `-f lavfi -i color=...`.
- `--enable-videotoolbox --enable-audiotoolbox` (VideoToolbox H.264/HEVC/ProRes encoders and decoding hwaccel, plus `aac_at`, Apple's AAC encoder, which is also LGPL-clean and mac-only), `--enable-zlib --enable-bzlib --enable-iconv` from the system.
- Every other native decoder, encoder, demuxer and muxer stays enabled (full default component set), so any video the user imports opens.
- The configuration line contains no machine paths (`--prefix=/usr/local`, library flags come from pkg-config). `strings` finds no `/Users/` paths or user names in the binaries.
- Deployment target macOS 12.0 (`VEROCLIP_MACOS_MIN`). Ad-hoc signed; the release build re-signs with the Developer ID.
- `x86_64` on Apple Silicon is a cross-compile (`clang -arch x86_64`, meson cross file, nasm for the assembly). On an Intel runner it is a native build.

### Results (Apple M5, 10 cores, macOS 27.0.1, Apple clang 21)

- **Build time from empty cache:** arm64 1 min 33 s wall (389 s CPU); x86_64 cross-compile 1 min 53 s. Re-running with nothing changed takes about 1.7 s (per-component stamps). Cache: about 470 MB per arch, 37 MB of tarballs.
- **Checks (`scripts/ffmpeg/verify.sh`, also run at the end of the build):**
  - only `/usr/lib` and `/System` libraries linked;
  - `-buildconf` has no `--enable-gpl` or `--enable-nonfree`, no GPL library flag;
  - 28 filters, 6 encoders, 19 decoders, 16 demuxers, 5 muxers and the `file` and `pipe` protocols present;
  - no libx264, libx265, libfdk_aac or libxvid encoder.
- **Present:** filters `subtitles ass scale crop gblur avgblur overlay vstack hstack split concat trim atrim setpts asetpts afade aresample select scdet fps format pad drawbox showwavespic loudnorm volume amix drawtext`; encoders `h264_videotoolbox hevc_videotoolbox prores_videotoolbox aac aac_at png mjpeg pcm_s16le`; decoders include `libdav1d` (preferred for AV1) next to the native `h264 hevc vp8 vp9 av1 prores mpeg4 ...`; the `videotoolbox` hwaccel.
- **x86_64 binary:** verified statically only (x86_64 Mach-O, minos 12.0, otool clean, config line, `HAVE_X86ASM 1`). **It was never run:** Rosetta is not installed on this Mac. CI must run `verify.sh` on an Intel or Rosetta runner.

### Decode speed (ffmpeg built here, `-ss 600 -f null -`, `-benchmark`)

| Source | 10 s, audio + video | 60 s, video only | CPU time per video second |
|---|---|---|---|
| AV1 1080p60 + Opus (`podcast-b`, 2.6 h), libdav1d | 37.7x realtime | 49.9x (2993 fps) | 0.15 s |
| VP9 1080p30 + Opus (`podcast-a`, 1.7 h), native vp9 | 31.3x | 42.9x (1286 fps) | 0.06 s |

Peak memory was about 110 MB (AV1) and 74 MB (VP9). The CPU-time column is the useful one for planning the 8 GB Windows laptop: the AV1 file costs about 0.15 core-seconds per second of video on M5 cores, so a full pass over the 2.6 h file is about 24 core-minutes here; a mid-range laptop will be several times slower. Decoding is multi-threaded, so wall time shrinks with cores. Measure on the reference laptop.

### Caption render test (done by hand)

- 1080x1920 `-f lavfi color` clip, a hand-written ASS file (PlayRes 1080x1920, `\k` karaoke tags, PT-BR text "Olá, João! Ação já ÀÉÎÕÜ"), Montserrat ExtraBold from [JulietaUla/Montserrat](https://github.com/JulietaUla/Montserrat) (OFL, static TTFs), `-vf subtitles=test.ass:fontsdir=fonts` with **cwd set to the folder holding the files and only relative names**, `h264_videotoolbox` + `aac`. ffprobe: h264 1080x1920 yuv420p plus aac, 5.0 s. The extracted PNG shows the text in Montserrat ExtraBold with correct accents, and the karaoke colors switch at the right words.
- libass log: `fontselect: (Montserrat ExtraBold, 400, 0) -> Montserrat-ExtraBold` from the fonts folder, `Shaper: FriBidi 1.0.17 HarfBuzz-ng 15.0.0`, `Using font provider coretext`. Also fine with a cwd named `João Área de Trabalho` and file names containing a space (`filename='legenda teste.ass'`).
- libass start-up cost with Core Text is negligible (about 10 to 30 ms).
- A style whose family is not in the fonts folder falls back to the system font (Helvetica) instead of failing.
- End-to-end "fit" layout on the AV1 source: `split`, `scale`+`crop`+`gblur` background, `overlay`, `subtitles`, `loudnorm`, `aresample`, `h264_videotoolbox` and `aac`: 10 s of 1080p60 became 1080x1920 in 3.3 s (3x realtime).

## Windows build: our own cross-build (2026-12-02, D-030)

**Why:** BtbN's "lgpl" build (below) has about 50 libraries compiled in, among them software encoders for H.264 (OpenH264), HEVC (Kvazaar), H.266 (VVenC), AV1 and VP8/9, plus network protocols (SSH, SRT, RIST, ZeroMQ), SDL, game-music and AMR codecs. We used none of it, and only ffmpeg's own license text shipped with it.

**How:** `bash scripts/ffmpeg/build-windows.sh` on macOS (Homebrew `mingw-w64` 14.0.0, GCC 16.2, posix threads) or Linux (CI: Ubuntu's `mingw-w64`, the `-posix` compilers when present). The first build took about 8 minutes on the M5; the cache (`win64/` next to the macOS one) is 611 MB.

**What is pinned** (sha256 in the script; every release asset's checksum matches the digest GitHub lists, libvpl's tag archive has none):

| Component | Version | Why it's there | License |
|---|---|---|---|
| FFmpeg | 8.1.3 | | LGPL-2.1-or-later |
| libass, FreeType, HarfBuzz, FriBidi, dav1d | as on macOS | captions, AV1 decoding | ISC, FTL, MIT, LGPL-2.1+, BSD-2 |
| zlib | 1.3.2 (1.4 is a month old) | PNG, compressed MP4/MKV headers; macOS uses the system's | Zlib |
| nv-codec-headers | 12.1.14.1 | NVENC. Headers only: the driver's DLL is loaded at run time. 12.1 needs Windows driver 531.61+ (2023); SDK 13 would need newer drivers | MIT |
| AMF headers | 1.5.3 | AMF (AMD). Headers only (ffmpeg needs 1.4.36+) | MIT |
| libvpl | 2.17.0 | QSV (Intel), through oneVPL's dispatcher, which finds the driver's runtime | MIT |
| MinGW-w64 runtime, winpthreads | license texts from v14.0.0 | linked into every MinGW executable | BSD-style, MIT |

**How it's configured:** like macOS (`--disable-autodetect`, `--disable-network`, only the `lavfi` input device, static), plus `--target-os=mingw32 --enable-w32threads --enable-mediafoundation --enable-d3d11va --enable-dxva2 --enable-ffnvcodec --enable-nvenc --enable-amf --enable-libvpl`. The AMF headers reach the compiler through `CPATH`, and zlib gets a hand-written `zlib.pc`, so no path of the build machine ends up in the configure line baked into the binary. libvpl's static `vpl.pc` lacks `-lstdc++`; the script adds it (the C++ runtime is linked in under GCC's runtime library exception).

**Checked without running it** (`verify-windows.mjs`, which reads the PE files):
- **Imports:** `advapi32 bcrypt gdi32 kernel32 ole32 shell32 user32` plus 12–13 Universal CRT API sets (`api-ms-win-crt-*`, part of Windows 10 and 11). No MinGW runtime DLL, no DLL next to the executables, and no `mfplat.dll`: ffmpeg loads Media Foundation itself (`mfenc.c`), so it still starts on N editions.
- **Configuration:** no `--enable-gpl`, `--enable-nonfree` or `--enable-version3`; external libraries exactly `libass libfreetype libharfbuzz libfribidi libdav1d libvpl`; "LGPL version 2.1 or later".
- **Encoders and filters:** `h264_mf hevc_mf h264_nvenc hevc_nvenc h264_qsv hevc_qsv h264_amf hevc_amf` and the dav1d decoder are in; the long names of x264, OpenH264, x265, Kvazaar and VVenC aren't. Every filter we use is in.
- **On Windows** the same script also runs the executables and checks the encoder, decoder, filter, demuxer and muxer lists (as `verify.sh` does on macOS). CI does that on every push.

**Run on Windows (2026-12-02, the owner's machine: Windows 11 Home 26300, not N; Ryzen 5 3500U with Radeon Vega 8, driver 26.20.14046.3), with CI's build:**
- `verify-windows.mjs` passes, the programs run. Its first real run caught a bug in the verifier, not the build: `ffmpeg -L` wraps "GNU Lesser General Public / License" over two lines (fixed).
- Encoders by test encode: `h264_amf` and `h264_mf` work; `h264_nvenc` and `h264_qsv` fail quickly ("received no packets"), as they should without that hardware. The app picks `h264_amf` and caches it.
- Clips rendered through both AMF and MF in a `%TEMP%\Área de Teste João\` data folder, from `vídeo de teste ção.mp4`: 1080×1920, BT.709 tags (`h264_metadata`), AAC; captions in Poppins with correct accents (libass with `fontsdir=`), colors unchanged.
- `pnpm e2e`: the fixture → exported clip flow and the parity check pass (meanAbsDiff single 2.13, split 2.22, fit 4.87, the same as with BtbN's AMF in November). The packaged build (`--dir`) runs the whole pipeline (`check-packaged-pipeline.mjs`), and the owner exported a captioned clip in `pnpm dev`: font, colors and sync fine.
- Not covered: Windows 10, N editions, NVIDIA and Intel hardware.

**CI's build differs from the Mac's:** Ubuntu's MinGW-w64 is GCC 13 and links the older C runtime (`msvcrt.dll`, part of every Windows) instead of the Universal CRT that Homebrew's MinGW 14 uses; the executables are 34.9 + 34.6 MB. The first CI build took 20 min 37 s. The CI artifact is the one tested above and the one the Windows installer ships.

**Getting it on a Windows development machine:** download the `ffmpeg-win32-x64` artifact of a CI run (`gh run download -n ffmpeg-win32-x64 -D apps/desktop/resources/bin/win32-x64`), build it in WSL (`sudo apt-get install mingw-w64 meson ninja-build nasm cmake pkg-config nodejs`, then the script), or copy the folder built on a Mac.

## Windows build: BtbN (2026-11-08, replaced by D-030)

**Pin:** BtbN/FFmpeg-Builds release [`autobuild-2026-10-31-12-59`](https://github.com/BtbN/FFmpeg-Builds/releases/tag/autobuild-2026-10-31-12-59) (a month-end tag: BtbN deletes daily autobuilds after about two weeks and keeps the last one of each month).

| Variant | Asset | Size | sha256 |
|---|---|---|---|
| static (script default) | `ffmpeg-n8.1.3-27-g8dca1586f4-win64-lgpl-8.1.zip` | 167,778,744 | `d4c2a42673917b4a97104a3e9f082729a9730796b98664e37c0b7eba6c6c613d` |
| shared | `ffmpeg-n8.1.3-27-g8dca1586f4-win64-lgpl-shared-8.1.zip` | 80,356,594 | `5cef7bc48e513f3cee7c881e8b2999d835541edb1846c3e89443a67f8f8556ab` |

Both hashes were computed after downloading and match the digests GitHub shows. The FFmpeg commit is [`8dca1586f468`](https://github.com/FFmpeg/FFmpeg/commit/8dca1586f468bfcbb78ae3ed618af1361d9f140a) (2026-10-30, on release/8.1). The BtbN build scripts at the time were most likely commit [`5031c6f10824`](https://github.com/BtbN/FFmpeg-Builds/tree/5031c6f10824) (2026-10-28, MIT).

### Verified without running it

`fetch-windows.mjs` reads the configuration line out of the binaries and checks it (it also passes `--verify-only` on an installed folder, and both variants pass). What the line and the binary strings show:

- **No `--enable-gpl`, no `--enable-nonfree`.** Explicit `--disable-libx264 --disable-libx265 --disable-libxvid --disable-libfdk-aac --disable-libxavs2 --disable-libdavs2 --disable-libvidstab --disable-librubberband`. The binary's license string is "LGPL version 3 or later".
- **`--enable-version3`:** BtbN's build is LGPL v3, not v2.1 (needed by its opencore-amr, gmp and similar libraries). Our macOS build is v2.1+. See "Open points".
- **libass:** `--enable-libass` (plus freetype, harfbuzz, fribidi, fontconfig). The binary contains libass's provider table with both `directwrite (with GDI)` and `fontconfig`, and libass tries DirectWrite before fontconfig, so fontconfig should not be hit on Windows. Unverified at run time.
- **AV1 decoding:** `--enable-libdav1d` (also libaom, librav1e, libsvtav1 encoders).
- **Hardware encoders:** `--enable-ffnvcodec` (NVENC; the strings `h264_nvenc hevc_nvenc av1_nvenc` are present), `--enable-libvpl` (QSV: `h264_qsv hevc_qsv av1_qsv`), `--enable-amf` (`h264_amf hevc_amf av1_amf`).
- **Media Foundation:** there is no `--enable-mediafoundation` in the line, because ffmpeg autodetects it on Windows; the encoders `h264_mf`, `hevc_mf`, `aac_mf`, `av1_mf` are in the binary and so are `mfplat.dll` function lookups.
- **Software H.264 fallback option:** `--enable-libopenh264` (Cisco's BSD encoder, built from source). That is an alternative to `h264_mf` when no hardware encoder works.
- All the filters we need are present (checked through their description strings, which only exist when the filter is built in), including `subtitles ass gblur vstack hstack concat scdet showwavespic loudnorm drawbox afade amix pad fps select` and the `color` source. `-f lavfi` is available in the full build.

### Static or shared?

Static means 2 x 131 MB executables (each carries the whole codec set, so ffprobe is as big as ffmpeg), about 109 MB compressed. Shared is one set of 7 DLLs shared by both executables: 166 MB, about 69 MB compressed. Shared is also what ffmpeg's own guidance recommends on Windows ("use dynamic linking"), and it lets a user replace the libraries. The cost: the DLLs must sit next to the executables. We recommend **shared** unless a reason against it appears; the script's `DEFAULT_VARIANT` is `static` only because the brief asked for it first. Switching is `--variant shared` plus the same path in the app.

## Surprises

1. **Several filters exist only in GPL builds**, so they can never run in an LGPL ffmpeg: `boxblur` (the brief listed it), `cropdetect`, `eq`, `hqdn3d`, `mpdecimate`, `blackframe`, `colormatrix`, `delogo`, `histeq`, `interlace`, `perspective`, `pullup`, `sab`, `smartblur`, `spp`, `tinterlace`, `vaguedenoiser` and a dozen more (every `*_filter_deps="gpl"` in ffmpeg's `configure`). Use `gblur` or `avgblur` for the blurred background, and `colorbalance`, `curves` or `colorlevels` instead of `eq`. The Windows build lacks them too. The encoder allowlist test should be joined by a filter allowlist.
2. **Variable fonts do not work with libass 0.17.5 here.** With only `Montserrat[wght].ttf` (Google Fonts' current release) in the fonts folder, neither "Montserrat ExtraBold" nor "Montserrat" with bold matched, and libass fell back to Helvetica. Bundle static instances (`Montserrat-ExtraBold.ttf`, ...). This matters for M4's caption fonts.
3. **Keep license files out of the fonts folder:** libass tries to load every file in `fontsdir` and logs `Error opening memory font 'OFL.txt'` (harmless, but noisy).
4. **`lavfi` lives in libavdevice**; disabling avdevice breaks `-f lavfi`.
5. **A static Windows build is large** (131 MB per executable).
6. macOS ships bash 3.2, which errors on expanding an empty array under `set -u`. The scripts use the `${arr[@]+"${arr[@]}"}` idiom.
7. FFmpeg 9.0.x is already current (see above).

## LGPL compliance artifacts to publish

Next to our downloads (and linked from the About/Licenses screen), per [D-012](../DECISIONS.md#d-012--ffmpeg-lgpl-build-with-os-and-hardware-encoders-no-libx264):

- **macOS:** the source tarballs for ffmpeg 8.1.3 (with its `.asc`) and fribidi 1.0.17 (the second LGPL component), and our `scripts/ffmpeg/build-macos.sh` plus the `BUILDINFO.txt` of the shipped build. Mirror the other four tarballs too; they are permissive, but the exact inputs should stay reproducible. Ship `licenses/` (the license texts are copied next to the binaries by the script). FreeType's license asks for a credit line ("portions of this software are copyright The FreeType Project") in the documentation; put it in About.
- **Windows (D-030):** the ten source tarballs `build-windows.sh` pins (ffmpeg and fribidi are the LGPL ones; mirror the rest for reproducibility), the script itself and the shipped `BUILDINFO.txt`, and `licenses/` (13 files, copied by the script: every library's license, the MIT notices of the NVIDIA and AMD headers, and the MinGW-w64 runtime and winpthreads texts). State that ffmpeg is a separate program and where its source is.
- Leave ffmpeg's license headers untouched.

## Open points and risks

- ~~**LGPL v3 on Windows vs v2.1+ on macOS.**~~ Resolved by D-030: both are LGPL v2.1+ now.
- **Windows, partly verified (2026-12-02):** start-up, `h264_mf` and AMF, `fontsdir=` with accented paths and `-f lavfi` work on Windows 11 with an AMD iGPU (above). Still open: Windows 10, N editions, NVIDIA and Intel hardware.
- **Possible size optimization (Windows):** shared DLLs instead of two static executables would roughly halve the 72 MB (one copy of libavcodec), at the cost of DLLs next to the executables.
- **The x86_64 macOS binary has not been run** (no Rosetta here).
- The macOS CI job should run the build on `macos-14` (arm64) and either an Intel runner or the cross-compile with `verify.sh` under Rosetta, and sign the binaries with the Developer ID.
- **Possible size optimization (macOS):** ffprobe is as big as ffmpeg (24 MB each) because both link every codec. A second, slimmer configure for ffprobe only would save about 20 MB per arch.

## Sources

- FFmpeg legal and compliance checklist: https://www.ffmpeg.org/legal.html
- FFmpeg releases: https://ffmpeg.org/releases/ and https://ffmpeg.org/download.html
- BtbN/FFmpeg-Builds: https://github.com/BtbN/FFmpeg-Builds (release tag `autobuild-2026-10-31-12-59`)
- libass: https://github.com/libass/libass, freetype: https://freetype.org, fribidi: https://github.com/fribidi/fribidi, harfbuzz: https://github.com/harfbuzz/harfbuzz, dav1d: https://code.videolan.org/videolan/dav1d
- Montserrat (OFL): https://github.com/JulietaUla/Montserrat and https://github.com/google/fonts/tree/main/ofl/montserrat
