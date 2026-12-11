<p align="center">
  <img src="apps/desktop/build/icon-win.png" width="112" alt="VeroClip logo">
</p>

<h1 align="center">VeroClip</h1>

<p align="center">
  <strong>Turn long videos into short vertical clips, on your own computer.</strong><br>
  Free and open source. No subscription, no watermark, and your video stays on your computer.
</p>

<p align="center">
  <a href="https://veroclip.com/"><strong>veroclip.com</strong></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/price-free-2ea44f" alt="Price: free">
  <img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="License: AGPL-3.0">
  <img src="https://img.shields.io/badge/platforms-Windows%20%7C%20macOS-555" alt="Platforms: Windows and macOS">
  <img src="https://img.shields.io/badge/status-preview-orange" alt="Status: preview">
</p>

<p align="center">
  <strong>English</strong> · <a href="README.pt-BR.md">Português (Brasil)</a>
</p>

VeroClip is a free, open-source desktop app for Windows and macOS. It turns podcasts, interviews and talks into short vertical clips: it finds the best moments with AI, reframes 16:9 video to 9:16 around the people on screen, adds animated word-by-word captions, and exports files ready to post. You can fix any clip in the editor: trim by clicking sentences in the transcript, change the framing per segment, and restyle the captions.

The heavy video work runs on your computer, which is why VeroClip can be free and unlimited. The two AI steps, transcription and clip finding, use your own API keys and cost about 10 cents per hour of video with the setup we recommend. On a recent computer, you can also run them locally, for free.

https://github.com/user-attachments/assets/f7da3809-55f9-41a5-8633-8e026d940ad6

> **Status: preview (0.1).** The app works from start to finish, but it's early, so expect rough edges. Download it from the [latest release](../../releases/latest) ([how to install](#install)), and please report problems in the [issues](../../issues).

## Why VeroClip

|  | **VeroClip** | OpusClip | Klap |
|---|---|---|---|
| **Price** | Free app; the AI costs cents, billed to your own account | Starter $15/month, Pro $29/month | Basic $29/month, Pro $79, Pro+ $189 |
| **Without paying** | Everything, with local AI | A free plan with a watermark; its clips are deleted after 3 days | A trial on 1 video; downloading needs a paid plan |
| **Limits** | None | Minutes of video per month | Clips per month, videos up to 3 hours |
| **Your video** | Never leaves your computer | Uploaded to their servers | Uploaded to their servers |
| **Account** | None | Required | Required |
| **AI model** | Your choice: OpenAI, Anthropic, Google, OpenRouter, or a local model | Theirs | Theirs |
| **Works offline** | Yes, with a local model | No | No |
| **Source code** | Open (AGPL-3.0) | Closed | Closed |

## What you pay

The app costs nothing. Reframing, captions and export, the expensive part of a clip tool, run on your computer. The AI steps, transcription and clip finding, use your own API keys: your providers bill your own accounts, and it comes to cents. You can also run them on your computer, for free.

| Video a month | VeroClip, recommended setup | VeroClip, all on your computer | OpusClip | Klap |
|---|---|---|---|---|
| 2 hours | **$0.26** | $0 | $15 (Starter) | $29 (Basic) |
| 5 hours | **$0.65** | $0 | $29 (Pro) | $29 (Basic) |
| 10 hours | **$1.30** | $0 | $58 (Pro, 2 packs) | $29 (Basic) |
| 20 hours | **$2.60** | $0 | $116 (Pro, 4 packs) | $79 (Pro) |
| 40 hours | **$5.20** | $0 | $232 (Pro, 8 packs) | $189 (Pro+) |

The recommended setup is Groq for transcription and OpenAI's gpt-6.1-sol for clip finding. The table counts Groq's paid plan; on its free plan, transcription costs nothing, within its limits. At 20 hours a month, OpusClip costs $1,392 a year and Klap $948. VeroClip costs about $31 with the recommended setup, about $53 with the most expensive one (Anthropic's top model, Claude Opus 5.5, with Groq's paid plan), and nothing if everything runs on your computer. Even with yearly billing at half price, OpusClip and Klap cost at least six times as much as VeroClip's most expensive setup.

### Pick your setup

**We recommend cloud AI for both steps:** Groq for transcription and a hosted model, such as OpenAI's gpt-6.1-sol, for clip finding. It's fast on any computer, it finds the best clips, and it costs cents. Groq's free plan needs no card, so you can start without paying anything for transcription.

**On a recent computer, local works well too.** Transcribing on your computer takes about 2–3 minutes per hour of video on an Apple M5 laptop, so you can skip Groq and keep the audio on your computer. On older computers it's much slower: about 25 minutes per hour of video on a laptop with a 2019 Ryzen 5 and 8 GB of RAM, where Groq takes about a minute.

| Transcription | Clip finding | Per hour of video | 20 hours of video a month |
|---|---|---|---|
| Groq, free plan | OpenAI gpt-6.1-sol (recommended) | about $0.09 | about $1.80 |
| Groq, paid plan | OpenAI gpt-6.1-sol | about $0.13 | about $2.60 |
| On your computer | OpenAI gpt-6.1-sol | about $0.09 | about $1.80 |
| On your computer | Claude Haiku 5.5 | under $0.01 | about $0.10 |
| On your computer | Local model (Ollama) | **$0** | **$0** |
| Groq, paid plan | Claude Opus 5.5 | about $0.22 | about $4.40 |

A local model for clip finding costs nothing and keeps even the transcript on your computer, but it's slower and finds weaker clips. On three of our test videos, `qwen3.5:4b`, the suggested Ollama model (it runs on a laptop with 8 GB of RAM), scored 2.7 out of 5 with our AI judge, against 3.5 for gpt-6.1-sol, and caught fewer of the moments the judge looks for. It took about 7 minutes per hour of video on an Apple M5 laptop, and takes longer on modest computers. On a computer with more memory, you can use a bigger local model.

<sub>**VeroClip** figures are estimates. Token counts were measured on our clip-quality test set (16 videos, about 20 hours): about 28,000 input and 3,400 output tokens per hour of video. Prices are each provider's list prices in November 2026: OpenAI's gpt-6.1-sol $2 / $10, Claude Haiku 5.5 $0.10 / $0.50 and Opus 5.5 $4 / $20 per million input / output tokens; Groq transcription $0.04 per hour of audio. On that test set, clip finding with gpt-6.1-sol cost about $0.11 per video, in line with these estimates. Groq's free plan needs no card and has hourly and daily limits; with a long video, the app transcribes part of it on your computer while the limits refill. Each model counts tokens a little differently, and prices change. Local transcription times were measured with NVIDIA Parakeet; the older laptop's is an estimate from one 2.5-hour video.<br>
**OpusClip** figures use its monthly prices ([opus.pro/pricing](https://www.opus.pro/pricing): Starter $15, Pro $29) and its help center ([how credits are consumed](https://help.opus.pro/docs/article/how-are-credits-consumed)): processing costs 1 credit per minute of the original video; Starter includes 150 credits a month and Pro 300 credits a month per pack, with more packs available. Each row uses the cheapest of these options, assuming each extra Pro pack costs the Pro price. Not counted: a Max plan sold through Agent Opus, top-up credits (no price published), and yearly billing, which the help center says costs less per credit. None of these would make OpusClip cheaper than VeroClip at these volumes.<br>
**Klap** figures use its monthly prices ([klap.app/pricing](https://klap.app/pricing)): Basic $29 for 100 clips a month, Pro $79 for 300 and Pro+ $189 for 1,000, or half that billed yearly. Klap counts the clips it makes, not the length of the video, so the table assumes 10 clips per hour of video. VeroClip's clip finder averaged about 13 on our test set.<br>
Checked on 2026-12-05. OpusClip and Klap are trademarks of their owners.</sub>

## How it works

1. **Import** a video file, or paste a link.
2. **Transcribe** it in any of 25 European languages, including English, Portuguese and Spanish: in the cloud with your own Groq key, fast on any computer, or on your computer with NVIDIA Parakeet, which is quick on recent machines.
3. **Find clips** with the AI model of your choice: OpenAI, Anthropic, Google, OpenRouter or any OpenAI-compatible endpoint with your own API key, or a local model through Ollama.
4. **Reframe** each clip from camera cuts and face positions: one person, both people in one crop, split screen, or the full frame over a blurred background.
5. **Edit and export** in 9:16, 1:1 or 4:5, with hardware video encoders.

The interface is available in English and Brazilian Portuguese.

## Privacy

Your video never leaves your computer: reframing, captions and export run on it. There's no VeroClip account and no VeroClip server. What else is sent depends on the setup you choose:

- **Clip finding** sends the transcript text, never the video, to the AI provider you choose with your own key. With Ollama, nothing leaves your computer.
- **Cloud transcription** sends the audio, never the video, to Groq with your own key. It's off until you choose Groq in Settings → Transcription and add your key; until then, transcription runs on your computer.
- **Your API keys** stay on your computer, in VeroClip's data folder. On Windows, Windows itself encrypts them; on macOS, they're in a file only your user account can read.
- **Logs** stay on your computer, with your user name, file names, transcripts and keys removed. "Export diagnostics" in Settings saves them to a file you can attach to a bug report.

## Importing from a link

Link import uses [yt-dlp](https://github.com/yt-dlp/yt-dlp) and [Deno](https://deno.com), which aren't part of the installer. The first time you import a link, VeroClip offers to download them from their official releases (about 70–95 MB, once), checks them, and keeps them in its data folder. Settings → Link import updates or removes them.

Only import videos you have the rights to use: your own content, or content whose owner allows it. Some sites' terms don't allow downloading. The app asks you to confirm this before your first link import.

## Install

Download the installer for your system from the [latest release](../../releases/latest):

| System | File |
|---|---|
| macOS on Apple Silicon (M1 or newer) | `VeroClip-<version>-mac-arm64.dmg` |
| Windows 10 or 11, 64-bit | `VeroClip-<version>-win-x64-setup.exe` |

There's no build for Intel Macs yet.

The builds aren't signed yet, so your system warns you the first time you open VeroClip:

- **macOS:** open the DMG, drag VeroClip into Applications and open it. When macOS says it can't verify the app, close the message. Then open **System Settings → Privacy & Security**, scroll down to the message about VeroClip, click **Open Anyway** and confirm.
- **Windows:** run the installer. If Windows says "Windows protected your PC", click **More info**, then **Run anyway**.

The first time it runs, VeroClip downloads its speech models (about 670 MB). Each release lists the SHA-256 checksum of every file in `SHA256SUMS.txt`.

## Building from source

You need Node.js 24 or newer and pnpm 11.

```sh
pnpm install

# ffmpeg (written to apps/desktop/resources/bin/, which git ignores)
bash scripts/ffmpeg/build-macos.sh       # macOS: builds an LGPL ffmpeg (needs meson, ninja and nasm)
bash scripts/ffmpeg/build-windows.sh     # Windows: cross-compiles it on macOS, Linux or WSL (needs MinGW-w64)

pnpm dev                                 # run the app with hot reload
```

The app downloads its speech models on first run, and the link-import add-on the first time you import a link (`pnpm cli link-tools install` does it from the command line).

Other commands:

| Command | What it does |
|---|---|
| `pnpm test` | Unit tests (Vitest) |
| `pnpm lint` | Biome and TypeScript |
| `pnpm e2e` | End-to-end tests (Playwright for Electron) |
| `pnpm screenshots` | Every screen at 360, 768 and 1280 px, light and dark, English and Portuguese |
| `pnpm cli help` | The pipeline from the command line, one stage at a time, for development |
| `pnpm package` | Build an installer |

## Repository layout

| Path | What |
|---|---|
| `apps/desktop` | The Electron app: main process (pipeline, storage, ffmpeg, transcription), preload bridge, React UI |
| `apps/website` | The website, [veroclip.com](https://veroclip.com/): plain HTML and CSS in English and Portuguese |
| `packages/core` | Shared types and pure logic: time mapping, crop math, the layout planner |
| `packages/clip-finder` | The clip-finding prompt, post-processing, model presets and the quality eval |
| `packages/captions` | Caption templates, the ASS subtitle generator and the bundled fonts |
| `packages/i18n` | English and Portuguese strings |
| `plans/` | The spec, the decision log and research notes. Start with [plans/README.md](plans/README.md) |
| `fixtures/` | Small synthetic test videos |

## Contributing

Bug reports, ideas and pull requests are welcome, in English or Portuguese. For a bug, please attach the file from Settings → "Export diagnostics", which has no videos, transcripts or keys in it.

- [CONTRIBUTING.md](CONTRIBUTING.md): how to report a bug, build and test, the project rules, and the license of contributions (AGPL, no CLA).
- [SECURITY.md](SECURITY.md): how to report a vulnerability privately.
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md): the Contributor Covenant.

Design decisions are recorded in [plans/DECISIONS.md](plans/DECISIONS.md). Please read the relevant entry before proposing a change to something marked as decided.

## License

Copyright © 2026 the VeroClip contributors.

VeroClip is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See [LICENSE](LICENSE).

VeroClip bundles third-party software under its own licenses, listed in the app under Settings → About and licenses, where "Open all license texts" shows every license in full. Each release attaches the exact sources of the third-party code it was built from. In particular, it runs [FFmpeg](https://ffmpeg.org) as a separate program, built without GPL or non-free parts and licensed under the LGPL.
