# VeroClip — UI design

This topic file is part of the spec (D-023). It follows the same rules and tags as [PLAN.md](PLAN.md) (see [README.md](README.md) §4–§5). The behavior behind the editor (reframing, the crop editor, captions) is specified in PLAN.md §4–§5. This file covers screens, layout and look.

**Identity:** VeroClip has its own name, logo, colors and fonts (D-023). The structure is a simple library → clips → editor flow that works on desktop and phone widths.

## Principles

- **Simple beats feature-dense.** Each screen has one obvious main action. Advanced options sit one click deeper.
- **Responsive.** Every screen works from about 360 px wide to a large desktop window:
  - **Wide (768 px and up):** side panels and multiple columns.
  - **Narrow (below 768 px):** side panels become bottom sheets, columns stack, and the timeline collapses.

  The Electron window can be resized down to the narrow layout. A responsive UI can later be reused for a web version. A React Native app would reuse the shared logic packages, not the screens (D-023).
- **Works offline.** UI fonts and icons are bundled; nothing loads from the internet. Only clip finding needs the network (PLAN.md §4).
- **Honest progress.** Long work (downloads, transcription, clip finding) always shows its current stage, a progress bar and a time estimate.
- **Every user-facing string is translated** (EN and PT-BR, D-006).

## Look

- **Themes:**
  - The library and clips screens follow the OS setting (light or dark).
  - The editor is always dark, the convention around video.
- **Design tokens on `:root`:** colors, radius, spacing, shadows, font families. The brand accent is **one token**, so the owner can change the brand color in one line. Until the brand exists, use a neutral palette with one restrained accent.
- **Logo:** the brand-colored rounded tile holding a wide outlined frame with a tall clip cut through it: wide video in, vertical clip out (D-033). `logo.tsx` draws it with the brand token, and the app icons are drawn from it (`pnpm --filter @veroclip/desktop icons`).
- **Style:** generous whitespace, rounded cards (radius about 12–16 px), soft shadows in the light theme, and subtle motion only.
- **Fonts:** one bundled sans-serif for the UI, optionally a bundled display font for headings. Caption fonts are separate and also bundled (PLAN.md §4).
- **Components:** shadcn/ui on Tailwind, with lucide icons (D-019).

## Screens

### 1. Library ("Videos")

- **Title,** plus a single input bar: "Drop a file or paste a link", with a main button ("Find clips").
  - A small dropdown in the bar sets the **video's language** (default: the last one used; D-021). Languages Parakeet doesn't support are listed as needing a cloud key, and are disabled in v0.
  - Pasting a link asks once for confirmation that the user has the rights to the content (D-015).
  - **The link-import add-on (D-028):** when it isn't installed yet, "Find clips" on a valid link opens a dialog instead of starting the import:
    - what it is, in a sentence or two: yt-dlp, the open-source tool that downloads the video, and Deno, which runs the JavaScript some sites need; downloaded once from their official releases and checked before use; its size;
    - Cancel / Download. While it works: a progress bar for the download, then "Unpacking…" and "Checking that it runs…", and Cancel;
    - on success the dialog closes and the import starts on its own; on failure it shows the error's message and "Try again" (the download resumes).
  - **Estimate and part of the video (D-025):** before processing starts, a line under the bar gives the transcription estimate, for example "about 25 min on this computer" or "about 2 min with Groq".
    - "Only part of the video" opens a start and end time. Only that range is transcribed and searched for clips.
    - When the wait would be long, the line suggests choosing a part. Without a Groq key, it also points to Settings → Transcription.
    - When Groq's allowance covers only part of the video, it says so: "Your Groq plan can do 1 h right away. The whole video: about 20 min." It also offers "First hour only".
- **A grid of project cards:** thumbnail, title, duration and status (processing with a progress bar, ready, or failed with a short reason). Each card has a "…" menu: rename, show in folder, delete.
- **Empty state:** suggests a short 10–20 minute video for a first try.

### 2. Processing

- **Opening a project that's still processing** shows its stages as a list: download (for links), preparing, transcribing, finding clips, optimizing for editing (the preview copy, encoded while clips are found), analyzing faces. Each has a status, the current stage has progress and an estimate, and there's a Cancel button.
- **Errors** say what happened and what to do next, for example "the API key was rejected → open settings", never a raw stack trace.
- **A link that failed because of the add-on (D-028)** gets its fix as a button next to "Try again":
  - the site changed and the installed yt-dlp no longer works with it: "Update yt-dlp and try again" (progress and Cancel while it runs). If yt-dlp is already the newest, it says so ("a fix may not be out yet") and doesn't retry; a failed update shows its message and leaves the installed copy as it was;
  - the add-on is missing or damaged: "Download the add-on…" opens the add-on dialog, and the import runs again once it's installed.
- **Transcribing with Groq (D-025):** the stage shows both engines' share, for example "Groq: 1 h 50 min done · this computer: 10 min left".
  - When Groq waits for its allowance or stops, one line says why and what happens next. For example: "Groq's free plan allows 2 h of audio per hour. The rest continues on this computer. Add a card on Groq to raise the limit" (with a link).
  - Never an error for the whole project: the video always finishes.

### 3. Clips ("Clips N")

- **Breadcrumb:** Videos › video title (duration).
- **Header:**
  - the clip count;
  - the main actions: "Export all" and "Find more clips";
  - a **source timeline strip** showing where each clip sits in the original video. Clicking a segment jumps to that clip.
  - when automatic framing didn't run for some clips, a soft note under it says how many, why ("finding faces took too long on this computer", or that it didn't work) and that they keep a centered crop, which the editor can adjust (owner, 2026-12-05; PLAN.md §5 "Time limit").
- **One row per clip,** ordered by score:
  - **On the left:** a live 9:16 preview (the 360p copy with the crop applied in CSS, plus the caption preview), a favorite toggle, and actions under it: Edit, Export, "…" (duplicate, delete).
    - A click plays or pauses it, with sound (no hover playback). While it plays, a speaker button mutes it; the mute carries over to the other cards. Only one card plays at a time (owner, 2026-11-08).
    - So pausing is obvious: a pointer cursor over the preview; while it plays, a pause icon shows when the mouse moves over it and fades after 2 s of stillness; a thin progress line runs along the bottom.
    - It shows the captions the export will burn in (the clip's template and edits, or the default template for a clip never edited). Before it plays, the still first frame shows the first caption, so the look can be judged without playing (owner, 2026-11-10).
  - **On the right:**
    - the title (editable);
    - the rank and score ("#1 · 92/100");
    - the AI's one-line reason, in a soft card;
    - the hook line;
    - the clip's transcript, fading out after a few lines. When it's cut, "Show more" expands it in place (owner, 2026-11-09).
- **On narrow screens,** the right column stacks under the preview.
- **Selecting several clips** enables batch export.

### 4. Editor (always dark)

**Layout:**
- **Top bar:**
  - back;
  - the video title and a clip switcher ("#1 ▾");
  - a "…" menu;
  - undo and redo;
  - the main **Export** button.
- **Center:** the 9:16 preview, playing live from the preview copy with the CSS crop and the JASSUB caption overlay (PLAN.md §5), with play/pause and the current time.
  - **Moving the captions** (owner, 2026-11-09): hovering the caption block outlines it; pressing selects it (the outline stays until a press elsewhere or Escape) and drags it, with a move cursor. The horizontal center snaps, with a guide line. One drag is one undo step. Arrow keys nudge the selected block.
- **Tool rail beside the preview:** **Trim**, **Reframe**, **Captions**.
- **Panel for the active tool:**
  - wide layout: on the right side;
  - narrow layout: a bottom sheet below the preview, with the tool rail beside the preview.
- **Timeline at the bottom** (wide layout, collapsible with "Hide timeline"):
  - a caption/word track;
  - the audio waveform;
  - the segments track (camera shots and layout segments);
  - zoom.

  Scrubbing, splitting at the playhead and dragging segment edges follow PLAN.md §5.

**The Trim panel (transcript-based):**
- The clip's transcript is shown as sentences, with a few sentences of context before and after.
- Kept sentences are highlighted. **Clicking a sentence removes or restores it.** Removed stretches inside the clip appear as "[…]" and become cuts. Adding sentences before or after the clip extends it.
- There's a search box.
- **Data model:** a clip is an ordered list of kept source ranges (D-023). See PLAN.md §5.

**The Reframe panel:**
- **Output format:** Vertical 9:16, Square 1:1, Portrait 4:5.
- **Segments:** a segment switcher ("Segment 1 ▾", with previous and next) and a reset-to-auto button.
- **The source frame,** with a draggable crop rectangle locked to the output's aspect ratio. Split-screen segments show two rectangles.
- **Layout per segment:** single, split or fit. "Apply to every segment in this shot".
- **AI behavior,** for the whole clip:
  - **Focus: Speaker / Everyone.** "Speaker" allows the cautious active-speaker detection; "Everyone" uses only safe layouts (D-014, D-023).
  - **Which layouts the AI may use:** single, split, fit.
  - **A change re-frames the clip right away (D-026).**
    - The automatic segments are replaced; segments the user edited are kept. It's one undo step.
    - While it works, the toggles are disabled and a status line says so. For Speaker it warns that it can take a minute, since the clip is analyzed again with MediaPipe.
    - If it fails, a message says nothing changed.

**The Captions panel:**
- **An on/off switch,** plus three tabs:
  - **Text:** the caption lines, editable. Edits keep the word timings.
  - **Presets:** tiles showing each template's look, rendered with the real bundled fonts (D-013).
  - **Style:**
    - position: vertical and horizontal % (or drag the captions on the preview);
    - highlight colors;
    - font, weight and size;
    - colors and effects (fill, outline, shadow, box);
    - display: lines, characters per line, margins.
- **"Apply this style to every clip in the project".**
- Emoji are optional and can come after v0 (D-013).

**Not in the editor:** intro, outro, logo and B-roll "elements", publishing and scheduling (D-023).

**Keyboard shortcuts (wide layout):**
- Space: play/pause
- ←/→: one frame
- Shift+←/→: one second
- S: split at the playhead
- Delete: remove the selected segment or sentence
- Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z: undo, redo

### 5. Export dialog

- **Choices:** the format(s), a quality preset, and the destination folder (remembered).
- **Clips:** the current clip, or the clips selected in batch.
- **Progress** is shown per clip. When it's done: "Show in folder".

### 6. Settings

- **AI:**
  - the provider;
  - the API key, stored on this computer (D-035);
  - the model ID, free-form with presets (D-018);
  - an optional custom base URL;
  - Ollama: its address and a model picker.
- **Transcription (D-025):**
  - "Transcribe with": this computer (the default) or Groq. Groq needs a key.
  - **The Groq key,** stored on this computer like the AI key, with a short, plain explanation, since few users know Groq:
    - what Groq is (it runs OpenAI's open Whisper model on its own chips, so an hour of audio takes about a minute);
    - only the audio is sent; the video stays on this computer;
    - the free plan's limit, and that adding a card on Groq raises it (about $0.04 per hour of audio);
    - links to create a key and to Groq's Zero Data Retention setting.
  - **"Test key"** transcribes a short bundled clip, checks that word timings come back, and shows the plan's limit, for example "Your plan: 2 h of audio per hour".
  - **This month:** hours sent to Groq and the estimated cost, counted by the app.
- **Link import (D-028):** the add-on's state, in one card:
  - not installed: one line on what it is, and "Download (size)";
  - installed: "yt-dlp 2026.10.26 · Deno 2.9.8", "Check for updates" (with the result inline: up to date, or updated to a version) and "Remove";
  - damaged (a file is missing, for example removed by an antivirus): an explanation and "Repair";
  - working: progress and Cancel; after a failure, the error's message.
- **Languages:** the UI language (EN or PT-BR, defaulting to the OS language) and the default video language.
- **Output:** the default export folder and quality.
- **System:**
  - the hardware encoder detected (read-only);
  - the models installed, with their size;
  - "Export diagnostics" (D-017);
  - About and Licenses.

### 7. First run

1. Welcome, in the OS language, with a switch for the UI language.
2. **AI setup:** paste an API key or point to Ollama. This step can be skipped, and clip finding then asks for it.
3. **Model download,** with a progress bar, a checksum check and the ability to resume.
4. The hardware encoder is detected silently in the background (PLAN.md §4).
5. Done → the library, with the empty-state hint.
