# Test fixtures

Small synthetic videos for unit, pipeline and end-to-end tests (v0.md §1). Regenerate them with `pnpm fixtures`, or only some with `pnpm fixtures talk-en-16x9`. It runs on macOS, because it encodes with the LGPL ffmpeg's VideoToolbox encoder.

| File | What |
|---|---|
| `talk-en-16x9.mp4` | 38 s of English speech over a test pattern, 640×360, 15 fps |
| `talk-ptbr-16x9.mp4` | 24 s of Brazilian Portuguese speech over a test pattern, 640×360, 15 fps |
| `vertical-9x16.mp4` | 4 s vertical video with a tone |
| `no-audio.mp4` | 3 s with no audio track (must be rejected clearly) |

After regenerating a talk, record its transcription again: `apps/desktop/e2e/fixture-data/talk-en-words.json` (from `pnpm cli transcribe-audio`) and the segments in `apps/desktop/test/fixtures/transcription/parakeet-tokens.json`.

## Voices

The speech is synthetic, made with [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) from two openly licensed [Piper](https://huggingface.co/rhasspy/piper-voices) voices:

- **English:** `en_US-ljspeech-high`, trained from scratch on the [LJ Speech dataset](https://keithito.com/LJ-Speech-Dataset/) (public domain).
- **Portuguese:** `pt_BR-cadu-medium`, trained on the cadu dataset from [OHF-Voice/voice-datasets](https://github.com/OHF-Voice/voice-datasets) (CC0), starting from the rdh base voice (CC0).

The texts were written for these tests. Real videos never go here; they live in the git-ignored `local/` folder.
