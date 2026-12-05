# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue: on this repository's **Security** tab, choose **Report a vulnerability**. This opens a private advisory that only the maintainers can see.

Include what you found, how to reproduce it, and what an attacker could do with it. If you can, attach a minimal example rather than a real video or real API keys.

VeroClip is maintained by volunteers, so there's no bug bounty and no guaranteed response time. We aim to acknowledge a report within a week, keep you updated while we fix it, and credit you in the release notes if you'd like.

## Supported versions

VeroClip is in early development (0.x). Fixes go into the next release; older releases aren't patched.

## What's in scope

VeroClip is a desktop app with no server of its own. Examples of what we'd like to hear about:

- the interface reaching Node.js, the file system or other processes outside the typed, validated bridge;
- API keys leaving the app's key store (the `Secrets` folder in VeroClip's data folder): written to logs, project files, the database or diagnostics exports, readable by other user accounts, or sent anywhere other than the provider they belong to;
- data sent anywhere other than what the README's Privacy section describes;
- a crafted video file, project folder or link that makes VeroClip run code, read or write files outside its own folders, or pass unexpected arguments to ffmpeg or yt-dlp;
- the link-import add-on installing files that don't match their pinned checksums.

Out of scope: problems in the AI providers' own services, in yt-dlp, Deno or ffmpeg themselves (please report those upstream), and attacks that need someone who already controls the user's computer.
