# Research: reframing on real podcasts (M3)

**Measured:** 2026-11-08, for the D-014 measurement (v0.md M3) and the face-tracking speed. Dev Mac (Apple Silicon), Electron 45, MediaPipe Face Landmarker GPU delegate.

**Bottom line:**
- **Active-speaker detection should ship OFF.** On wide two-person shots of the two PT-BR podcasts, the raw detector cut to the wrong person **9 times out of 10**. With the shipped guards it never cuts at all (0 cuts in 10 minutes of wide shots), so leaving "Speaker" on buys nothing.
- The safe layouts work: in the same 10 minutes, every crop lands on a real person (7 split screens, 1 fit, 2 single crops on the guest).
- Face tracking runs at 42–90 analyzed frames/s, 4–9× real time at 10 fps sampling.

## Test set

- **Videos:** two PT-BR podcast episodes in `local/`, Podcast A (1080p VP9) and Podcast B (1080p60 AV1), each longer than 1.5 h.
  - Both are multi-camera podcast productions. Wide two-person shots are a minority: about 17% of Podcast A and 10% of Podcast B.
  - They were found with a 1 fps color rule (a set color that shows only in the wide shot) and checked on contact sheets.
- **Ranges:** ten 60 s stretches that are mostly wide shots:
  - Podcast A: 1560, 2420, 2540, 3420, 4085;
  - Podcast B: 520, 655, 2050, 2125, 2200 (seconds; each + 60 s; Podcast B 655 runs to 713).
- **Pipeline:** the 360p preview copy, shots with `scdet`, faces at 10 fps, speech regions from `silencedetect`. There is no transcript yet; the VAD speech regions will replace these.
- **How each cut was judged:** a strip of both faces from the 1080p source at 5 fps over the first 2.4 s of the cut (`.artifacts/layout/relaxed/*.png`, `.artifacts/layout/turns/*.png`). Who is talking was judged from the lips and gestures.

## Shot detection (`scdet` on the preview copy)

- **Scores are bimodal.** In 10 minutes of Podcast A, camera cuts score 14–28 and everything else stays under 3, so the threshold is 10.
- **Speed:** a 60 s range takes about 1 s.
- **Cut frequency:** a cut every ~9 s in close-up stretches. Wide shots last 20–60 s.

## Face tracking (MediaPipe Face Landmarker in the hidden window)

- **Small faces:** faces in these wide shots are 30–45 px tall in the 360p copy (8–13% of the frame height).
  - The landmarker's short-range detector sees the whole frame at 128 px and misses them all. In the first run, only 71 of 640 frames had a face.
  - **What was added:**
    - a discovery pass on eight ~200 px tiles, every 2 s and at each cut;
    - then one VIDEO-mode landmarker per small face, on a fixed crop around it, so landmark tracking carries between frames.
  - **Per-person recall in wide shots:** 15–92%.
  - People who sit side-on, partly hidden by a mic, are found least (15–30%). A host seen in profile is sometimes never found.
- **Speed and memory** (GPU delegate):

| Material | Analyzed frames/s | Landmarker time per frame | Wall time for 60 s of source |
|---|---|---|---|
| Close-ups (Podcast A 600–690) | 90 | 10 ms | 6.7 s |
| Wide shots (10 ranges) | 34–45 | 21–28 ms | 14–19 s |

  - Memory: the hidden renderer's working set is 420–630 MB (4 landmarker instances + WASM) and the GPU process ~160 MB; the JS heap is 45–190 MB. The main process is unaffected.
  - Ten 60 s clips: about 2–3 minutes on this Mac.
  - **Not measured:** the CPU delegate and the reference Windows laptop. Expect several times slower; measure before M5.
- **jawOpen on small faces is weak.** It mostly reads 0.00–0.05 on 30–45 px faces, with spikes when a hand or mic covers the mouth. On close-ups it behaves well (0.2–0.5 while talking).
- **Things that look like faces:** the landmarker also finds faces in on-screen pictures (a TV in the background, lower-third graphics) and on objects on the table.
  - The planner now drops them:
    - overlay zone: center below 70% of the height while people sit higher;
    - size spread: on-screen pictures vary in size (0.12–0.44), while seated people stay at 0.02–0.08;
    - presence: a dominant face must be there half the shot;
    - minimum face height: 6%.
  - Before these fixes, one Podcast A minute was a crop on an on-screen graphic, and one Podcast B minute was split between the TV and the guest.

## D-014: how often active-speaker detection cuts to the wrong person

Two passes over the same ten ranges, with focus = speaker:

| Pass | Speaker cuts | Wrong person | Right |
|---|---|---|---|
| Early guards (before the presence and screen fixes) | 3 | 3 (1 host behind the mic while the guest talked; 2 cuts to the background TV) | 0 |
| Relaxed thresholds (lead ×1.5, min activity 0.02, 1.5 s turns, faces ≥ 6%) | 10 | 9 | 1 (Podcast A 3473: the host laughs and talks) |
| Shipped guards (lead ×2, both faces in ≥ 60% of frames, faces ≥ 8% for the mouth signal, two people only) | 0 | 0 | 0 |

- **The pattern:** every wrong cut went to the listener whose mouth was hidden or touched:
  - a host who speaks into a mic that covers the mouth;
  - a host who listens with a hand over the mouth.
  - A hand moving over the mouth, or the mic edge, reads as jaw motion. Meanwhile the actual speaker (Podcast A's guest, Podcast B's guest in profile) shows small jawOpen changes on a 30–45 px face.
- **Recall is tiny too:** a clear leader exists in only 2–22% of speech samples.
- **Misfire rate:** 9/10 (relaxed) or 3/3 (early guards). With the shipped guards there are no cuts, so the feature does nothing on these shows.

**Recommendation: ship active-speaker detection OFF** (D-014's planned fallback: safe layouts only).
- The Reframe panel's default focus should be "Everyone".
- Whether to keep a "Speaker" choice at all is the owner's call (D-023), since today it behaves like "Everyone" on wide shots.
- **What could make it work later (not in v0):**
  - diarization (D-014's own path: audio says who, video says where);
  - or analyzing wide shots from the source at 720p+, instead of the 360p preview, so faces are 90+ px.

## Framing with the safe layouts (shipped defaults)

Per range: 7 split screens with the two real people (host on top), 1 fit (Podcast B 2200), and 2 single crops on the guest (Podcast A 4085, Podcast B 655, where the host was not found).
- No crop lands on a screen, a graphic or an object.
- Split panels use a zoom of up to 2× (face about 32% of the panel height). They read well on these 1080p sources, though the faces are soft.
- The sheets are in `.artifacts/layout/*-speaker-1.png`.
- **Still to improve:** missed hosts in profile, which needs better small-face recall (higher-resolution analysis), and hands detected as faces near a real face, which nudge the crop's vertical position slightly.

## Bundled model

- `apps/desktop/resources/mediapipe/face_landmarker.task`, float16 version 1 (3,758,596 bytes), from https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task
- sha256 `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff` (checked by a unit test).
- **License:** Apache-2.0 according to MediaPipe's model card (to confirm before release). The runtime is `@mediapipe/tasks-vision` 1.2.2 (Apache-2.0); its WASM is emitted next to the analysis page at build time.

## MediaPipe in a long-lived page (2026-11-08)

Found on the owner's first app run (Podcast B, 2.5 h, 20 clips analyzed in rank order on one analyzer):

- **VIDEO mode needs strictly increasing timestamps for a landmarker's whole life, not per job.** One clip later in the source followed by one earlier sent a timestamp going backwards: `Packet timestamp mismatch … minimum expected timestamp is 7532933001 but received 174900000`. The graph then rejects every frame until the landmarker is recreated. The error was thrown inside WebCodecs' output callback, so the job reported success with no frames: 17/20 clips got no faces. Fix: one clock per landmarker set (each job shifted to start 1 s after the last timestamp, keeping real frame spacing), errors from the callback fail the job, and a failed job recreates the landmarkers. After the fix: 20/20 clips with faces, about 2 minutes for the 20 clips on the M5 (`pnpm cli analyze-faces <project>`).
- **`@mediapipe/tasks-vision` tries to send telemetry** to `https://odml.pa.googleapis.com/v1/log`. The analysis page's CSP (`connect-src 'self' veroclip-media:`) blocks it, so nothing leaves the machine; the blocked attempts show as warnings in the log. Keep that CSP strict.
- **Faces on screens count:** a face on the studio TV is tracked like a person, and a guest seen in profile across the table isn't detected, so on that wide shot "Everyone" got one crop between them. To look at later in the planner (ignore faces inside a screen-like rectangle, or prefer fit when the faces are far apart).

## Face analysis speed (2026-11-11)

Owner's report: "Analyzing faces" takes 15–20 min for a ~70 min video on the low-end Windows laptop. Measured on the dev Mac (Apple Silicon) with Podcast B (all 20 clips, 1,083 s of padded clip ranges, 360p preview), with temporary per-step timers in the analysis page. The patch isn't committed.

**Where the time goes today** (10 fps; landmarker time split by caller):

| Delegate | Wall | Full-frame pass | Discovery tiles | Small-face crops |
|---|---|---|---|---|
| GPU | 180 s | 74 s | 23 s (4,528 runs) | 68 s (12,050 runs) |
| CPU | 293 s | 146 s | 35 s | 94 s |

- **The small-face crops run on 75% of frames, but 91% of frames already have a close-up face** (≥ 20% of the height). The crops mostly track faces on the studio TV, faces under the planner's 6% minimum, or nothing. They also crowd out real people: on the wide-shot clip (2045–2130 s) all 3 slots went to TV faces, the guest in profile was found in 28 of 890 frames, and the split screen put **the TV ad in the bottom panel**.
- **Discovery tiles** (8 landmarker runs every 2 s) repeat in close-up shots too.
- **Decoding** (WebCodecs, 30 fps decoded for 10 analyzed) is ~5% of the wall time; parsing the preview's `moov` again for every clip is ~0.3 s per clip.

**Sampling rate:** thinning the 10 fps face data and re-running the planner gives the same layout (same kind, crop within 2% of the width) on 20/20 clips at 5, 3.3 and 2 fps, for both Everyone and Speaker. At 1 fps one clip changes.

**Cheaper variants** (temporary knobs; layouts checked against the 10 fps run):
- **smart small faces:** open a crop only for faces ≥ 6% tall that the full-frame pass doesn't already see; drop a crop after ~1.5 s with no face; repeat discovery only while the shot looks wide.

| Variant | GPU wall | CPU wall | Layouts |
|---|---|---|---|
| 10 fps (today) | 180 s | 293 s | — |
| 3 fps | 85 s | — | 19/20 same; wide clip: split → single (guest lost) |
| smart, 10 fps | 116 s | — | 20/20 same kind; wide clip's split now host + guest (guest found in 611/890 frames) |
| smart, 3 fps | 63 s | — | 19/20 same; wide clip: fit (the TV face's presence crosses 15%) |
| smart, 3 fps, no blendshapes | 52 s | 83 s | same as above |

**YuNet spike** (`face_detection_yunet_2023mar.onnx`, MIT, 230 KB; onnxruntime-web 1.20.1 WASM in Node; the model's input is fixed at 640×640, so frames were letterboxed):
- 20–24 ms per frame on 1 thread, 11 ms on 4 threads.
- Wide clip at 2 fps: host in 160/160 frames, guest in profile in 158/160; split host + guest. It also finds the TV faces.
- Close-up clip: same layouts; crops within 0.01 of the width, with a small vertical offset (its box isn't the landmark box).
- It gives boxes and 5 points, so there's no `jawOpen`.
- **Input size:** with the input's height and width made symbolic (a protobuf edit of the graph input; the model's 12 Reshapes still work), it runs at 640×384: 12.7 ms on 1 thread (480×288: 7.1 ms). On the same frames it finds the same faces as at 640×640, in 11.4 ms per frame. Estimate for the 20 clips at 3 fps on 1 thread: about 37 s of inference, against 63–83 s for the smart MediaPipe variants.
- **Size:** onnxruntime-web's plain WASM build is 11.2 MB (`ort-wasm-simd-threaded.wasm`; the WebGPU build is 21.7 MB). MediaPipe today is 14.6 MB of WASM plus the 3.8 MB model.

**A lighter approach** (for comparison): analyze only the chosen clips, with YuNet on the CPU at 480 px wide and 3 fps, frames from an ffmpeg pipe (`fps` + `scale`), no GPU and no tracking, and a 10 fps speaker pass only when diarization is available.

**Not measured:** the owner's Windows laptop. The app doesn't log the face job's stats (delegate, frames, landmarker time), so its numbers can't be split yet.

**Shipped (2026-11-11)**, measured the same way on the dev Mac:
- the smart small-face crops: 180 s → 109 s at 10 fps, same layouts as the prototype;
- with 3 fps for Everyone (Speaker keeps 10): 50 s.
- In the app's own stage (one analysis page for every clip; `pnpm cli analyze-faces`), all 20 clips took 37 s (rtf 0.035), against about 2 minutes on 2026-11-08.
- Each clip now logs its timings (`clip analyzed`), and the stage logs a summary (`faces stage done`: delegate, GPU, cores, rtf).

## Face analysis speed on the low-end Windows laptop (2026-12-05)

Ryzen 5 3500U (8 threads) with Radeon Vega 8, Windows 11, `pnpm cli analyze-faces` on an 85-minute podcast: 20 Everyone clips (YuNet, 3 fps), 1,085 s of padded clip ranges, nothing cached.

- **The stage:** 145.5 s (rtf 0.134), against 37 s on the dev Mac for a similar set (rtf 0.035): about 3.8× slower. Before 2026-11-11 the same laptop spent 15–20 min on a 70-minute video.
- **Per clip:** 0.12–0.16 s of work per second of clip; the slowest clip (92 s) took 11.5 s. The first clip pays ~0.9 s of setup, the next ones ~0.25 s.
- **Where the time goes:** YuNet inference 60% (~26 ms per analyzed frame on one WASM thread, against ~6.5 ms on the Mac with the test fixture), reading frames out of the decoder 27%, setup 4%.
- **Decoding:** on the GPU (`videoDecode="hardware"`, D3D11 through ANGLE). Reading those frames as RGBA ran without errors on every clip; whether the framing follows the faces is still to be checked in the editor.
- **Not measured:** Speaker clips (MediaPipe at 10 fps, WebGL on the Vega 8). By the 2026-11-11 numbers they cost several times more per second of clip than Everyone.
- **Threads:** 4 WASM threads would cut the inference share (1.8× in Node), but 2.4 min for an 85-minute video doesn't call for it yet.

## YuNet check on the reference ranges (2026-11-11)

**Bottom line:** YuNet finds both people in 98% of wide-shot frames, where MediaPipe finds both in 31%. Once its boxes are converted, the layouts are better or the same in 12 of the 13 ranges. It is lighter on memory, and as fast or faster (much faster at 480 px wide).

**Setup:**
- **Ranges:** the 10 wide minutes above (Podcast A 1560, 2420, 2540, 3420, 4085; Podcast B 520, 655–713, 2050, 2125, 2200), plus 3 close-up stretches (Podcast A 600–690; Podcast B 3235.7–3296.4 and 7167.9–7244.6).
- **Settings:** 3 fps, Everyone, the dev Mac.
- **MediaPipe:** today's code, GPU delegate.
- **YuNet:** a temporary prototype in the real analysis page (not committed):
  - onnxruntime-web 1.20.1, WASM, 1 thread, memory arena off;
  - input 640×384 (the model's input made symbolic);
  - each sampled frame is cloned and queued in order (at most 3 waiting), then read with `VideoFrame.copyTo({ format: 'RGBA' })` into one reused buffer;
  - converted to BGR planar floats; outputs decoded at strides 8/16/32 (score ≥ 0.6, NMS 0.3); yaw from the eyes and the nose.
  - It loads under the page's CSP (`'wasm-unsafe-eval'`, same-origin module import) and sandbox.

**Detection** (face ≥ 6% tall within 0.09 of each person's seat):

| | Host | Guest | Both | Frames with a face on a screen |
|---|---|---|---|---|
| MediaPipe | 46% | 60% | 31% | 36% |
| YuNet | 98% | 98% | 98% | 47% |

- **Hardest case:** Podcast A's host, side-on behind the mic. Found in 1–66% of frames per range by MediaPipe, 96–100% by YuNet.

**Box conversion:**
- **What was measured:** 3,470 faces found by both. YuNet's box has the same width and center, but it's 1.12× taller: it starts 0.12 face-heights higher, and the chins line up.
- **Why it matters:** without the conversion, Podcast B 520 and 655 got a single crop on the guest. Their faces (0.15 tall) crossed `minYawFaceHeight`, so the host in profile was dropped.
- **With the conversion:** height ÷ 1.12, top + 0.12 × height. Close-up crops then match MediaPipe's within 0.01.

**Layouts** (Everyone; YuNet with converted boxes):
- Same: Podcast A 1560, 2420, 2540, 3420; Podcast B 2200 (both fit); the close-ups.
- Better with YuNet:
  - Podcast A 4085: split host + guest (MediaPipe: a single crop on the guest; the host was found in 1% of frames).
  - Podcast B 655: split (MediaPipe: fit).
  - Podcast B 2050: split (MediaPipe: fit).
  - Podcast A 600–690: one wide moment gets a split (MediaPipe: a single crop).
- Worse: Podcast B 2125, where YuNet gives fit and MediaPipe a split. YuNet sees the TV's faces in 18% of the frames, just over `minPresence` (0.15).
- Sheets: Podcast A 4085 shows the host's box behind the mic, and the ad's face on the low screen is ignored by the overlay rule.

**Speed:**
- **Per frame:** reading 1.6 ms, preparing 0.4 ms, inference 11.6–12 ms, decoding outputs < 0.1 ms.
- **Across the 13 ranges:** 12.4 ms per frame, against 21.1 for MediaPipe (wide shots 25–29 ms; close-ups ~7.5 ms, with no small-face work).
- **The 20 clips of Podcast B:** 58 s, against 50 s for MediaPipe on the GPU and 83 s for MediaPipe on the CPU without blendshapes.
- **At 480×270:** 6.8 ms per frame instead of 11.7, and the same detection: both people in 99–100% of frames in Podcast A 4085 and 1560 and Podcast B 2050 and 520. Fewer stray faces, too.

**Memory** (60 s range, working sets):
- YuNet: JS heap 131–136 MB, page 353–377 MB, GPU process 73–75 MB.
- MediaPipe: 148 MB, 387–497 MB, 159–171 MB.
- A first version that allocated buffers for every frame reached 783 MB.

**Not tested:**
- Windows: `copyTo` from hardware-decoded D3D11 frames, and speed on the laptop.
- More than 1 thread (needs cross-origin isolation for SharedArrayBuffer; 4 threads were 1.8× faster in Node).
- The layouts at 480 px.
- The dependency: onnxruntime-web brings protobufjs (pnpm skips its build script), flatbuffers, guid-typescript, long and platform. Check their licenses when adding it.

**Shipped (D-026, 2026-11-11):**
- **Model and runtime:**
  - OpenCV's official `face_detection_yunet_2026may.onnx`, the dynamic-input re-export. On two wide minutes at 480×270 it gives identical detections to the converted 2023mar model.
  - onnxruntime-web 1.31.1, whose WASM is 14.8 MB (1.20.1's was 11.2).
- **Measured on the Mac:**
  - The app's own stage (`pnpm cli analyze-faces`) on Podcast B's 20 clips takes 40.8 s with YuNet at 480 px and 3 fps: 7–7.4 ms of detection and about 2.3 ms reading pixels per frame. MediaPipe at 3 fps with lean crops takes 37 s.
  - Layouts are the same for 99.6% of clip time. The difference is a 3.5 s wide shot where MediaPipe split on the studio TV, and YuNet shows the whole shot.
  - Podcast A 4085 gets the host + guest split.
- **The editor:** re-planning a clip for Speaker runs MediaPipe at 10 fps on that clip. On the 15 s e2e fixture it takes about 2 s on the Mac.
