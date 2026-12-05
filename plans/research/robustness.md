# Robustness pass on the Mac (2026-11-08)

Covers the v0.md §6 checklist items that can be tested on a Mac with synthetic and real sources. Run with ffmpeg 8.1.3 (LGPL build), Electron 45, `h264_videotoolbox`. Nothing here was run on Windows.

## How to repeat it

```
node scripts/robustness/make-sources.mjs      # sources into the scratch folder (never the repo), ~2 min
node scripts/robustness/run.mjs               # builds, then runs every source through the CLI, ~20 min
node scripts/robustness/scenarios.mjs         # kills, full disk (a 60 MB disk image, mounted and removed)
```

Both scripts write to a scratch folder outside the repo (`$VEROCLIP_SCRATCH/robustness/`, by default in the system temp folder): `out/results.md`, `out/results.json`, the renders and a contact sheet per render. The sources come from `say` (speech), the owner's real AV1 and VP9 podcast files in `local/` (`podcast-b.webm`, `podcast-a.webm`) (a talking head for face tracking, and real Portuguese speech for the two WebM cases) and ffmpeg's VideoToolbox encoders.

What `run.mjs` checks for each source: import, ingest (WAV 16 kHz mono and as long as the source audio; preview H.264, 360 on the short side, same orientation, 30 fps at most, with audio), transcribe (non-empty, word times inside the video, nothing invented in a silence), `find-clips --sample`, layout, and a 9:16 render (1:1 for some). Render checks: H.264 + AAC stereo 48 kHz, yuv420p, even size equal to the expected one, no rotation flag, duration equal to the sum of the kept ranges within one frame, A/V start and end within 60 ms, a clean full decode, and where the sound lands against the source's own audio (loudness-envelope cross-correlation, so cuts in the middle of speech are measured too). Four extra sources carry a flash and a 1 kHz beep every 2 s, so picture against sound is measured to the frame after a cut (aligned, VFR, sound late by 1.3 s, picture late by 1.3 s). A contact sheet of the rotated, vertical, square, 4K, three-person and tiny renders was checked by eye.

## Results (27 sources, final run: 27/27 pass)

| Source | What | Expected | Result | Renders | Sound vs source / markers |
|---|---|---|---|---|---|
| vfr-h264-phone.mp4 | VFR H.264 (avg 19 fps, r 30) | ok | pass | 9:16 1080x1920, 1:1 720x720 | 0 ms |
| iphone-hevc-rotated.mov | HEVC MOV, display matrix -90 (stored 1920x1080, shows 1080x1920) | ok | pass, upright | 9:16, 1:1 | 0 ms |
| prores-422.mov | ProRes 422 Proxy + PCM | ok | pass | 9:16 | 0 ms |
| vp9-opus.mkv | real VP9 + Opus, three people, PT-BR | ok | pass | 9:16 | 0 ms |
| av1-opus.webm | real AV1 60 fps + Opus, PT-BR | ok | pass | 9:16 | 0 ms |
| uhd-4k-h264.mp4 | 3840x2160 | ok | pass | 9:16 | 0 ms |
| hd-720p.mp4 | 1280x720 | ok | pass | 9:16 | 0 ms |
| vertical-1080x1920.mp4 | already 9:16 | ok | pass | 9:16, 1:1 | 0 ms |
| square-1080.mp4 | already 1:1 | ok | pass | 9:16, 1:1 | 0 ms |
| surround-5.1.mp4 | 5.1 AAC, speech only in the center channel | ok | pass | 9:16 | 0 ms |
| two-audio-default-second.mkv | tone first, speech second (default flag) | ok | pass (the speech track is chosen) | 9:16 | 0 ms |
| no-audio.mp4 | video only | noAudio | pass, rejected at import | - | - |
| audio-late-3s.mp4 | sound starts 3 s after the picture | ok | pass | 9:16 | 0 ms |
| video-late-2s.mkv | picture starts 2 s after the sound | ok | pass | 9:16 | 0 ms |
| sync-aligned.mp4 | flash/beep, aligned | ok | pass | 9:16 | flash 0 ms, beep 0 ms |
| sync-vfr.mp4 | flash/beep, VFR | ok | pass | 9:16 | flash 51 ms (frames dropped in the source itself), beep 0 ms |
| sync-audio-late.mp4 | sound 1.3 s late, cut from 0.4 s | ok | pass | 9:16 | 0 ms / 0 ms |
| sync-video-late.mkv | picture 1.3 s late, cut from 0.4 s | ok | **failed before the fix**, pass after | 9:16 | 0 ms / 0 ms |
| silence-middle.mp4 | 10 s speech, 45 s silence, 10 s speech | ok | pass (nothing transcribed inside the silence) | 9:16 | 0 ms |
| tiny-3s.mp4 | 2.6 s | ok | pass | 9:16 | 0 ms |
| audio-only.m4a, audio-only.wav | no picture | unsupportedFile | pass, rejected at import | - | - |
| truncated-nomoov.mp4 | cut at 40 %, no moov atom | unsupportedFile | pass, rejected at import | - | - |
| truncated-faststart.mp4 | header intact, file cut at 50 % | unsupportedFile | **failed before the fix** (half-length project, no error), pass after | - | - |
| garbage.mp4, empty.mp4 | random bytes, zero bytes | unsupportedFile | pass | - | - |
| João/Área de Trabalho/vídeo – teste (1).mov | accents, spaces, en dash, parentheses (also in the burned-in captions path) | ok | pass | 9:16, 1:1 | 0 ms |

Things that worked without any change (and the tests that would catch a regression are in `scripts/robustness/run.mjs`, plus the unit tests that were already there): rotation (probe swaps the size, ffmpeg's auto-rotation applies inside `-filter_complex` in 8.1, preview and render come out upright), VFR to CFR in preview and export, default audio track, 5.1 downmix, audio that starts late (the WAV pads silence; the render pads it too), vertical and square sources in the layout planner and render (the crop window is limited to the source width, `cropWindowSize`), clear error codes for audio-only, corrupt, empty and no-audio files.

## What was found and fixed

1. **Picture that starts after the sound lost its timing in the render** (`sync-video-late.mkv`, found by the flash/beep source). A cut starting before the first video frame had its picture pulled forward by the gap (0.9 s in the test; the audio was padded correctly, the video was not). Fix: probe reports `videoStartSec` (from the file start, like ffmpeg's own timeline), and the render plan holds the first frame (`setpts=PTS-STARTPTS,tpad=start_duration=…:start_mode=clone`) for ranges that start before it. Tests: `render-plan.test.ts` (padding, per range, no padding for normal files, with several layout pieces), `probe.test.ts` (late picture, MPEG-TS style offsets, containers with no stream duration).
2. **A truncated file with an intact header became a half-length project with no error** (`truncated-faststart.mp4`: 40 s declared, 20 s decodable). Fix: the audio stage compares the decoded WAV length with the audio length the container declares and rejects the file as `unsupportedFile` when it is more than 3 s and 5 % short (smaller gaps are normal). Tests: `ingest-truncation.test.ts`.
3. **ffmpeg kept encoding after the app was killed or quit during an export.** ffmpeg ignores the broken progress pipe. Fix: `runProcess` tracks its children and stops them when the app process exits (`killRunningProcesses`, test in `process-exit.test.ts`). Measured with the fix: after SIGTERM of the CLI the partial file stopped at 0.7 MB; after SIGKILL (no hook can run) ffmpeg still finished the 17 MB encode on its own (that case was the same before the fix; no SIGTERM run without the fix was recorded).
4. The dev CLI prints `error-code: <code>` on an AppError (`apps/desktop/src/main/index.ts`, three lines, so scripts can read the code).

## Interruptions and disk (scenarios.mjs)

- **Cancelled export:** a cancel through the abort signal leaves no partial file and no job folder (existing integration test `render.integration.test.ts`, still green). A hard kill of the process (crash, SIGKILL) leaves a hidden `.<name>.partial.mp4` next to the destination and one `jobs/render-*` folder; the next render of the same file replaces the partial, the job folder is never reused. Not fixed (see below).
- **Killed mid-transcription (SIGKILL at 70 %), then re-run:** `audio.wav` and its stamp survive, no `transcript.json`, a stale `transcribe.lock` from the dead process. The re-run reuses the project, skips the audio stage (WAV untouched), reclaims the lock, finishes (10-minute VP9 file: 1480 words in 24 s) and leaves no lock behind. The utility process died with the main process.
- **Full disk (60 MB APFS image mounted as the data folder / export folder, filled to the last 1 to 3 MB):** an export to the full volume fails with `diskFull` before ffmpeg starts and leaves nothing behind; ingest with the data folder on the nearly full volume fails with `diskFull` (WAV or preview, from ffmpeg's "No space left on device"). The volume was detached and the image deleted afterwards.

## Found, not fixed

- **A full disk at launch hangs the app (and the CLI) silently.** When the database can't be written, `openDatabase` (`storage/db.ts`) treats "disk I/O error / ENOSPC" as corruption: it moves `veroclip.db` aside as `veroclip.db.corrupt-<time>` (the user's index, rebuildable but the wrong response), then fails creating the new one; `createContext` rejects in `startCli`/`startApp` (`main/index.ts`) with nothing catching it, an unhandled rejection, so the process sits there with no window and no message. Suggested fix: in `openDatabase` only treat `SQLITE_CORRUPT`/`SQLITE_NOTADB` as corruption and let `SQLITE_FULL`/`SQLITE_IOERR` propagate; in `startApp` catch a failed `createContext`, show `errors.diskFull` (or generic) in a dialog and quit; same catch in `startCli` so it exits 1.
- **Hard-kill leftovers** (above): a hidden complete-or-partial file in the export folder and a job folder. A fix would write the partial into the job folder and move it at the end, or sweep stale `.partial` files of dead jobs; both need a design call (cross-volume moves for exports to an external drive).
- **1:1 crop of a very tight portrait source** (`vertical-1080x1920.mp4`, `iphone-hevc-rotated.mov`) puts the face center at 0.42 of the height plus the planner's 0.08 headroom offset, so the window starts below the top of the head and cuts the forehead. Face and captions are in frame, so it is acceptable, but the offset was tuned for 9:16 windows. Left alone: it is the planner's tuning, and the eval is the way to judge a change.
- The **editor preview copy** of a source whose picture starts late (`preview.mp4` is remuxed with both streams) isn't compared with the render. The render is right; whether the browser player shows the first frame during the gap wasn't checked.

## Not covered here

Three-hour sources and the 8 GB laptop memory figures, lots of music, screen sharing, sleep and hibernation, long Windows paths, external and network drives, the network and API-key items, antivirus. HDR/10-bit has its own integration test (`render.integration.test.ts`). The 5.1 test puts speech in the center channel only; a mix with speech in L/R and a loud LFE isn't covered.

## Not verified on Windows

Everything above ran on macOS. Specific to Windows and still to be run: the same `run.mjs` (it uses `say` for sources, so generate on the Mac and copy the folder, or swap in the committed fixtures), the accented path through the captions filter (relative file names, tested on the Mac only), `killRunningProcesses` (`child.kill()` is `TerminateProcess`, no signal named), the full-disk behavior (`classifyFfmpegFailure` matches the English "No space left on device"; Windows ffmpeg prints "No space left on device" too, but a localized Windows could differ in other tools), and the MF/NVENC/QSV encoders with `tpad`.
