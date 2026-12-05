# Research: local transcription speed on mid-range laptops

**Researched:** 2026-11-07, for [Q-015](../OPEN-QUESTIONS.md).

**Target hardware:** a mid-range Windows laptop with 8–16 GB of RAM and integrated graphics (Intel Iris Xe/UHD/Arc or AMD Radeon), no dedicated GPU.

**Bottom line:** published numbers for this hardware are sparse and partly outdated. Nothing below replaces measuring on our own reference laptop (build step 1). "Not found" means not found, not "slow".

## What was found

The whisper.cpp numbers come from its benchmark thread. They time the **encoder only, for one 30-second window**, so the full time is higher, because decoding comes on top.

| Hardware | Engine / backend | Model | Speed | Source |
|---|---|---|---|---|
| i5-1135G7 (11th gen, Windows 10) | whisper.cpp, CPU, 8 threads, f16 | medium | Encoding alone takes 24.9 s per 30 s of audio, so it's slower than real time before decoding even starts | [whisper.cpp #89](https://github.com/ggml-org/whisper.cpp/issues/89), 2025-10-27 |
| i7-11800H (WSL2, AVX2), 2022 build | whisper.cpp, CPU, 8 threads | tiny / base / small / large (v1/v2) | Encoding takes 0.62 / 1.5 / 4.8 / 27.7 s per 30 s | same thread, 2022-10-26 (old build) |
| i5-8250U (Windows 11), 2022 build | whisper.cpp, CPU, 8 threads | large | Encoding takes 61.5 s per 30 s | same thread, 2022-10-28 |
| Ryzen 7 6800H (Radeon 680M), Core Ultra 7 155H (Arc) | whisper.cpp, **Vulkan on the integrated GPU** vs. CPU | not stated | CPU real-time factor about 0.3. The author **claims** the integrated GPU is "3–4x" faster than the CPU. No absolute numbers. | [whisper.cpp PR #3492](https://github.com/ggml-org/whisper.cpp/pull/3492), merged 2025-11-01, released in 1.8.3 on 2026-01-15 |
| Intel Iris Xe | whisper.cpp, Vulkan | large-v3-turbo q5_0 | No timings. The user reported GPU detection problems, likely caused by drivers. | same PR, 2026-01-15 |
| Rockchip RK3588 (ARM, not a laptop) | sherpa-onnx, CPU, int8 | parakeet-tdt-0.6b-v2 | Real-time factor 0.22 / 0.14 / 0.12 / 0.09 with 1 / 2 / 3 / 4 threads | [sherpa-onnx docs](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/offline-transducer/nemo-transducer-models.html), undated |
| Unnamed CPU, 2 threads | sherpa-onnx, CPU, int8 | parakeet-tdt-0.6b-v3 | Real-time factor 0.33 on one clip, 0.03 on another that was split by voice detection | same docs, undated |
| 2-vCPU x86 VM with AVX2 | ONNX Runtime, FP32 | parakeet-tdt-0.6b-v3 | Real-time factor 0.33 | [secondary mirror of a Reddit benchmark](https://bittide.aicompass.dev/article/cf69f0e5-d5d9-4cf3-a36d-fc6800a4bff0), about mid-2026 |

**Not found:**
- Absolute speeds on the integrated GPU (Vulkan or OpenVINO) for Iris Xe, UHD, Radeon 680M/780M or Arc.
- large-v3-turbo running on a laptop CPU, quantized or not.
- Parakeet on Intel or Ryzen laptop CPUs.
- Portuguese accuracy (WER) for any of these models.

## Parakeet features (checked 2026-11-07)

- **Word-level and segment-level timestamps:** listed on the model card, along with native punctuation and capitalization. In NeMo, timestamps are enabled with a flag and come back at character, word and segment level.
  - [NGC collection](https://catalog.ngc.nvidia.com/orgs/nvidia/-/collections/parakeet-tdt-0.6b/)
  - [Hugging Face mirror of the v3 model card](https://huggingface.co/RowBow/parakeet-tdt-0.6b-v3)
- **Languages:** v3 extends v2 (English only) to 25 European languages. Quality on Brazilian (vs. European) Portuguese is unknown.
- **Long audio:** up to 24 minutes with full attention, or up to 3 hours with local attention. In practice we'd split the audio at the silences that voice detection finds. [NVIDIA model card](https://build.nvidia.com/nvidia/parakeet-tdt-0_6b/modelcard)
- **Through sherpa-onnx:** timestamps per token for transducer models, grouped into words (confirmed while building; see below).

## Estimates for a 60-minute podcast on a typical integrated-graphics laptop

These are extrapolations, not measurements.

| Model | Estimated time | Notes |
|---|---|---|
| **large-v3-turbo, CPU only** | Probably 60 minutes or more, at or above real time | Probably impractical. Its encoder is the same size as large's. |
| **medium, CPU only** | 50 minutes or more | Marginal. |
| **small, CPU only** | Roughly 15–30 minutes | Newer builds are likely faster than these figures. |
| **base, CPU only** | Under 10 minutes | Noticeably less accurate. |
| **Parakeet v3 int8 (sherpa-onnx)** | Perhaps 5–15 minutes | The fastest option, but the widest uncertainty. Portuguese quality is unknown. |
| **Vulkan on the integrated GPU** | Possibly 3–4x faster than CPU | Only a developer's claim, made on better integrated GPUs than an average Iris Xe, which has also had driver problems. Benchmark it ourselves and keep a CPU fallback. |

## Measurements (2026-11-08, Mac, M1 build)

**Setup.**
- **Engine:** the M1 engine as built (`apps/desktop/src/main/transcription/`).
  - sherpa-onnx-node 2.0.1 (onnxruntime 1.28.2), running in an Electron 45 utility process.
  - Parakeet TDT 0.6B v3 int8 from Hugging Face `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`, pinned to commit `ed5d745`. That commit was re-exported on 2026-11-07; the files differ from the 2025-08 commit `2bda32e`.
  - Silero VAD (`silero_vad.onnx` from sherpa-onnx's `asr-models` release).
- **Settings:**
  - Voice detection: threshold 0.5, minimum silence 0.3 s, minimum speech 0.25 s, maximum speech 20 s.
  - Chunking: speech segments separated by up to 1.5 s are merged into decode chunks of at most 30 s, padded by 0.25 s.
  - Decoding: greedy.
- **Machine:** Apple M5 (4 performance + 6 efficiency cores), 24 GB. This is not the target hardware.
  - Other ffmpeg encodes were running at the same time. Load averages were between 5 and 29 on 10 cores, so every run lists its load.
- **Audio:** 30-minute excerpts (source 10:00–40:00) of the two PT-BR podcasts in `local/`, decoded with ffmpeg to a 16 kHz mono WAV.
- **Metrics:**
  - The RTF counts transcription only, after the models are loaded.
  - CPU-s/s is the worker's CPU time per second of audio.
  - Peak memory is the worker's peak RSS. Electron's process metrics sampled from the main process agree within 1%.
- **Command:** `pnpm cli bench-transcribe <wav> --threads 4,2,1`.

**Speed.**

| Audio | Threads | RTF | CPU-s/s | Model load | Peak RSS | Load avg (1 min) |
|---|---|---|---|---|---|---|
| Podcast B, 30 min, 1,490 s of speech, 77 chunks | 4 | 0.153 | 0.205 | 6.9 s | 1.61 GB | ~29 (heavy contention) |
| same | 2 | 0.036 | 0.068 | 0.8 s | 2.19 GB | ~6 |
| same | 1 | 0.053 | 0.053 | 0.8 s | 2.21 GB | ~6 |
| same | 4 (rerun) | 0.030 | — | 0.8 s | 1.92 GB | ~6 |
| Podcast A, 30 min, 1,505 s of speech, 79 chunks | 4 | 0.080 | 0.162 | 0.8 s | 1.75 GB | ~13–18 |
| same | 2 | 0.094 | 0.107 | 1.6 s | 1.72 GB | ~13–18 |
| same | 1 | 0.125 | 0.077 | 3.0 s | 1.62 GB | ~13–18 |
| same | 4 (rerun) | 0.030 | — | — | 1.75 GB | ~6 |
| 5 min of Podcast B, two runs per thread count | 1 | 0.053 / 0.057 | 0.057 | 0.75–1.1 s | 1.77–1.89 GB | ~6 |
| same | 2 | 0.035 / 0.039 | 0.072 | 0.8 s | 1.80–1.85 GB | ~6 |
| same | 4 | 0.028 / 0.030 | 0.106 | 0.8 s | 1.86–1.90 GB | ~6 |

**What this says.**
- **Speed:** on a quiet M5, a 30-minute podcast takes about 55 s with 4 threads and about 95 s with 1 thread.
- **Threads:**
  - Going from 1 to 2 threads gives 1.5x; going from 2 to 4 gives only 1.25x more, and the CPU time per audio second doubles.
  - **Under contention, more threads is much worse.** With load at ~29, 4 threads fell to RTF 0.15 and burned 4x the CPU time, because onnxruntime's worker threads spin while waiting and sherpa-onnx doesn't expose the setting to turn that off.
  - Default threads: half the logical cores, capped at 4 (`defaultThreads()`).
  - The pipeline should not run transcription in parallel with heavy ffmpeg work. If it must, it should use 2 threads.
- **Model load:**
  - About 0.8 s when the files are in the OS cache.
  - 5–7 s on the first run after a download, or under heavy load.
- **Memory:**
  - Peak RSS is 1.6–2.2 GB. The int8 encoder alone is 652 MB, and onnxruntime keeps more copies (prepacked weights).
  - It doesn't grow with the file's length: it stays flat over 30 minutes, because the WAV is streamed in 5 s blocks and only the audio still needed is kept.
  - On an 8 GB laptop that's tolerable, but it's the biggest single consumer. Run one transcription at a time, and never in the main process.
- **The target laptop:** unknown until the owner runs `bench-transcribe` on it.
  - A mid-range x86 core is likely 2–3x slower than an M5 performance core. On the other hand, int8 MatMul has good AVX2/VNNI kernels.
  - A guess of RTF 0.06–0.15 with 4 threads means **about 4–9 minutes for a 60-minute podcast.** This is unmeasured.
- **Download:**
  - 640 MB: Parakeet's 4 files from Hugging Face plus Silero (0.6 MB) from GitHub.
  - It downloaded at ~18 MB/s through Node's fetch, with HTTP Range resume per file.

**Word timings.**
- **TDT durations:** sherpa-onnx returns a duration per token for TDT models (`durations`) as well as start times.
  - Both step in 80 ms encoder frames.
  - Word end = last non-punctuation token's start + duration.
  - Punctuation tokens arrive as separate tokens (`"."`, `","`) and never stretch a word.
- **Word lengths** over 1 hour of audio: median 0.24 s, 5th–95th percentile 0.08–0.80 s, maximum 1.7 s (drawn-out words).
- **Speech regions:** 98.2–98.7% of words lie inside a Silero speech region (±0.3 s).
- **Words start before the detector's onsets.** After a pause of 0.6 s or more, the first word starts a median of **0.19–0.20 s before** Silero's onset (10th–90th percentile −0.36 to +0.07…+0.21 s). Either the detector's onsets lag or the token times run early; automatic checks can't tell which.
  - A rough energy-onset check was inconclusive: breaths and background noise make it unreliable.
  - The burned-in caption excerpts (below) settle it by eye.
  - If the words do run early, a constant offset in `groupTokensIntoWords` fixes it.

**PT-BR quality (one read-through of both 30-minute transcripts; no WER yet).**
- **Very usable:**
  - Fluent, with punctuation and capitals.
  - Colloquial forms are kept (`pra`, `tá`, `né`, `tu falou`).
  - No Spanish leaked in over 1 hour, and no text was invented in silences.
- **Errors are mostly proper nouns and fast asides:**
  - people's names were the most common errors (misheard, misspelled, or missing a syllable);
  - a word cut short in fast speech;
  - a garbled aside;
  - one wrong word, which it got right in the next sentence.
- **Sentence fragments:** a pause or a chunk edge often becomes a full stop in the middle of a sentence. The clip finder's sentence lines must tolerate fragments.
- **Merging into 30 s chunks reads better than decoding each detector segment alone.** On the same minute, segment by segment lost a comma, garbled a phrase and dropped a word; merged chunks got all three right.
- Excerpts (Podcast B at 20:00, Podcast A at 22:19) read as fluent, punctuated sentences; the one clear error in them is a misheard name.

**Owner checks prepared** in `local/owner-checks/m1/`:
- **Accuracy:** a 5-minute WAV (Podcast B, 20:00–25:00) and its transcript as text and JSON, to correct by hand.
- **Word timing:** two 60-second excerpts with word-by-word burned-in captions.
  - Each word is shown exactly from its start to its end.
  - Rendered with the bundled LGPL ffmpeg's `ass` filter. Homebrew's ffmpeg has no libass.

## Worker crash on long files, and the fix (2026-11-08)

- **Symptom:** the transcription utility process died with exit code 5 (SIGTRAP) on two of the 16 eval videos (a 75-min English lecture, a 96-min PT-BR podcast), every time.
- **Cause (from the macOS crash reports):** onnxruntime's `BFCArena::Extend` asked for a very large aligned block and Electron's allocator (PartitionAlloc) trapped instead of returning it. Plain Node serves such requests, which is why the earlier Node-based benchmarks never crashed. Two things feed it:
  1. **Over-long chunks.** The chunk planner allowed a chunk longer than 30 s when one voice-detection segment alone was longer (continuous speech, laughter, music). Parakeet's attention memory grows with the square of the chunk length; on the podcast, one stretch around 38–39 min jumped the worker from ~1.7 to 2.4 GB and crashed even in a fresh process.
  2. **Arena growth over time.** The arena doubles its extensions and never shrinks; the lecture crashed after ~17 min of audio although no single stretch reproduced it alone.
- **Fixes:** (1) any chunk over 30 s is split at its quietest 200 ms frames (`splitLongRange`), which also lowered the podcast excerpt's peak RSS from 2.4 to 1.6 GB; (2) files longer than ~10.5 min are transcribed in overlapping 10-minute windows, each in a fresh utility process, stitched at the longest silence between words (`transcription/windowed.ts`). Both videos now transcribe (128 s and 178 s on the M5). Overhead: one model load per window (~1 s warm).
- **Still to check on Windows:** the same allocator limits apply (PartitionAlloc is used there too), so the fix should carry over; peak memory per window on the 8 GB laptop.
