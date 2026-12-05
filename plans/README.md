# VeroClip planning docs

**Phase:** building v0 (since 2026-11-08). See [v0.md](v0.md). These docs remain the spec, and new decisions keep being recorded here.
**Last restructured:** 2026-11-06 · **Free and open source since:** 2026-11-30 (D-027)

Nothing here is final. Any decision can be reopened. The rules below only make sure that reopening a decision leaves a trail and that the spec stays clean.

## Files

| File | What it holds | Read it when |
|---|---|---|
| [PLAN.md](PLAN.md) | The current spec: what we're building, written as if already decided. | You need to know what VeroClip is and does. |
| [v0.md](v0.md) | Topic file, part of the spec: the v0 build brief (scope, seams for v1, milestones, robustness checklist). | You're building v0. |
| `local/v0-progress.md` | Build status, not spec, and not in the repository (git-ignored, D-032): milestone status, what's waiting on the owner, what's raised, and what's unverified on Windows (D-024). | You're starting a build session on the owner's machine. |
| [BUILD-NOTES.md](BUILD-NOTES.md) | Build know-how, not spec: repo map, how to run things, gotchas found while building, how parallel agents work. | You're starting a build session or hit something odd. |
| [design.md](design.md) | Topic file, part of the spec: UI screens, layout and look. | You're working on the UI. |
| [DECISIONS.md](DECISIONS.md) | A numbered log of decisions with alternatives and rationale. | You want to know *why*, or you're about to change something. |
| [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md) | Everything still undecided, in suggested debate order. | You're choosing what to discuss next. |
| [research/](research/) | Dated findings from research and measurements (provider features and prices, benchmarks, license notes). One file per topic: [transcription](research/transcription.md), [cloud transcription](research/cloud-transcription.md), [reframing](research/reframing.md), [diarization](research/diarization.md), [render](research/render.md), [captions](research/captions.md), [caption preview](research/caption-preview.md), [ffmpeg builds](research/ffmpeg-builds.md), [URL import](research/url-import.md), [robustness](research/robustness.md), [local clip finding](research/local-clip-finding.md). | A decision depends on facts that can change. |

## Rules

### 1. One home for each kind of information

- **PLAN.md is the *what*.** It describes current truth only, with no debate and no "we considered X". If you read PLAN.md (plus the topic files it links to), you know everything needed to build.
- **DECISIONS.md is the *why*.** It's append-only history.
- **OPEN-QUESTIONS.md is the *not yet*.** It only gets shorter as questions are resolved.
- Never keep the same content in two places. Link instead.

### 2. Recording a decision

When a debate settles, make these changes together, in the same edit session:

1. Add a `D-xxx` entry to DECISIONS.md using the template there.
2. Update PLAN.md (or the topic file) to the new truth and tag the statement with `(D-xxx)`.
3. Remove the question from the open list in OPEN-QUESTIONS.md and add a one-line pointer under "Resolved".

### 3. Changing a decision

- Never rewrite the substance of an accepted decision. Instead, add a new entry that says `Supersedes D-xxx`.
- In the old entry, change only the status line, to `Superseded by D-yyy`. If the new decision replaces only part of the old one, use `Partially superseded by D-yyy` and say which parts still stand.
- Rewrite PLAN.md to the new truth. PLAN.md never shows the old version; DECISIONS.md does.

### 4. Tags in PLAN.md and topic files

- `(D-012)`: decided; see DECISIONS.md.
- `(open: Q-022)`: unresolved; see OPEN-QUESTIONS.md.
- **Untagged:** baseline from the first plan. It's the current direction and will be built as written unless someone reopens it. Not everything needs a debate; tag only what was actually discussed.

### 5. Writing PLAN.md

- Write in the present tense, as a spec: "The app stores keys in the OS keychain", not "we should probably…".
- One line of *why* is allowed when it stops a builder from undoing the decision (for example, "Don't bundle Python: it's the biggest time sink in this space"). Longer rationale goes in DECISIONS.md.
- Keep unresolved items visible inline with `(open: Q-xxx)` so nobody builds on them by accident.

### 6. When something grows

- **A PLAN.md section grows:** move it to its own topic file, `plans/<topic>.md` (for example `pipeline.md` or `editor.md`). Do this when the section passes about 150 lines, or when it's something you'd hand to someone (or an agent) on its own. Leave a 2–5 line summary and a link in PLAN.md. PLAN.md stays the entry point, and topic files follow the same rules as PLAN.md.
- **DECISIONS.md gets hard to skim** (about 30+ entries or about 500 lines): move to `decisions/D-xxx-short-slug.md`, one file per decision, and turn DECISIONS.md into an index table.
- **Research piles up:** create one file per topic in `research/`. Decisions cite research files; they don't paste them.
- Restructuring is allowed at any time. Update the file table above whenever files are added, moved or split. If a restructure changes these rules, record it as a decision.

### 7. IDs, dates and facts that go stale

- IDs are zero-padded (`D-001`, `Q-001`) and are never reused or renumbered, even after a question is resolved or a decision is superseded.
- Always use absolute dates (`2026-11-06`), never "last week".
- Anything that can change (prices, a provider's limits, certificate rules, API features) gets a date and a source. Put it in `research/` if it's more than a couple of lines.

### 8. Build handoff

When planning ends and building starts:

- Every question in OPEN-QUESTIONS.md must be either resolved or explicitly **deferred with a default** that the builder uses (for example, "Deferred to post-v1. Default: no diarization").
- The build brief and the project's `CLAUDE.md` are generated from PLAN.md and its topic files. The builder works from the spec, not from the debate history.
- DECISIONS.md stays as a reference. The builder checks it before changing anything that's tagged as decided.
