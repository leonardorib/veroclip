/**
 * Stands in for `rvfc-polyfill`, which JASSUB imports for browsers without
 * HTMLVideoElement.requestVideoFrameCallback. Electron's Chromium has it natively, and the
 * polyfill is GPL-3.0, so it must not be bundled (CLAUDE.md: no copyleft without the
 * owner). electron.vite.config.ts aliases the package to this empty module.
 */
export {}
