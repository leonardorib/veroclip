# Research: speaker-aware framing once diarization exists

**Written:** 2026-11-07, for [Q-010](../OPEN-QUESTIONS.md) and D-014. Diarization is not in v1; this is the starting design for when it's added. Nothing here is built or measured yet.

## The principle

- **The audio decides who is speaking; the video decides where that person is.** Mouth movement alone is a weak "who is talking" signal (mics, hands and laughter fool it; see [reframing.md](reframing.md)). With speaker labels from diarization, mouth-area motion is only used to link each label to a face.
- **Only act on wide shots where two or more faces are visible together.** Single-face shots of a multi-camera edit keep a crop on that face.
- **A wrong cut looks worse than no cut.** When the link between voices and faces is ambiguous, fall back to a safe layout (D-014): both faces in one crop, split screen, or the dominant face.

## Linking speakers to faces

1. **One cheap pass over the clip's frames** (about 10 fps, 480 px wide): face boxes, plus a coarse motion grid (absolute pixel difference from the previous grayscale frame, averaged over small cells). Camera cuts come from shot detection.
2. **Wide shots:** shots where two or more horizontally separated faces appear together in a good share of frames (for example 40%, for at least 1 s).
3. **Seats:** cluster the face centers of the wide shots by position (podcast guests sit still, so positions work better than tracked identities). Drop clusters seen in too few frames. Each seat keeps its median position and size. `packages/core/src/layout/seats.ts` already does this for the planner.
4. **Mouth motion per seat:** the motion grid averaged over the lower part of the face box.
5. **Score table:** for each speaker, use only frames where that speaker talks alone (no overlapping speech, nothing within about 0.25 s of a cut). For each seat, divide its mouth motion in those frames by its average motion while anyone talks; 1.0 means no difference. Ignore speakers with very little speech.
6. **Mapping:** try every assignment of speakers to seats (2–4 speakers is the realistic range) and sum the scores. Accept the best only if it beats the runner-up by a clear margin per speaker and every assigned seat scores above 1.0. Otherwise use the safe layout.
7. **Per-shot check:** re-run the scoring on each wide shot alone. If a speaker's seat moves clearly less than another seat there, exclude that shot from speaker cuts. This catches reverse camera angles that swap sides.

## Building the crop timeline

- Turns come from the diarized words, with a minimum turn length (around 1.2 s) so the crop doesn't ping-pong.
- Each cut lands at a turn start, snapped to a nearby camera cut (within about 0.3 s), slightly before the speaker starts.
- Inside wide shots, the crop sits on the speaker's seat. A speaker with no face on screen keeps the previous framing.
- Sustained overlapping speech (about 0.6 s or more) becomes a split screen, one panel per face.
- Slivers shorter than about 0.4 s merge into a neighbor from the same shot.
- The planner already accepts speaker turns from any source (D-014), so diarization feeds the same `layout.json` path as the video-only detector.

## What diarization would cost us

- Our transcription is local (D-021), so speaker labels don't come for free with it. sherpa-onnx has a diarization pipeline with Node bindings, which would share the transcription runtime.
- On the 8 GB target laptop it adds a model download and processing time to the slowest stage. Measure both before deciding.
