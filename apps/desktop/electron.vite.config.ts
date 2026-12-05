import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import pkg from './package.json' with { type: 'json' }
import { dropJassubDefaultFont, thirdPartyReport } from './scripts/vite-plugins'

// Embedded in every build (v0.md §3): the version (SemVer, D-029) and the release date.
const buildDefines = {
  __APP_VERSION__: JSON.stringify(pkg.version),
  __BUILD_DATE__: JSON.stringify(
    process.env.VEROCLIP_RELEASE_DATE ?? new Date().toISOString().slice(0, 10),
  ),
}

const shared = resolve(__dirname, 'src/shared')

export default defineConfig({
  main: {
    define: buildDefines,
    resolve: { alias: { '@shared': shared } },
    plugins: [thirdPartyReport('main')],
    build: {
      // Bundle every JS dependency (including the workspace packages, which ship TS
      // source) so the packaged app needs no node_modules except native modules.
      externalizeDeps: false,
      rollupOptions: {
        external: ['electron', 'sherpa-onnx-node', /^sherpa-onnx-/],
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          // The transcription utility process (D-021), forked with utilityProcess.fork.
          'transcribe-worker': resolve(__dirname, 'src/main/transcribe-worker.ts'),
        },
        // CommonJS output: some bundled deps (fflate) declare their own `require` in
        // their ESM builds, which clashes with electron-vite's ESM shims.
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  preload: {
    resolve: { alias: { '@shared': shared } },
    plugins: [thirdPartyReport('preload')],
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          // The hidden face-analysis window (M3).
          analysis: resolve(__dirname, 'src/analysis/preload.ts'),
        },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    define: buildDefines,
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src/renderer/src'),
        '@shared': shared,
        // The bundled caption fonts (D-013), imported as renderer assets by the caption
        // preview (JASSUB). Never system fonts, never the network.
        '@caption-fonts': resolve(__dirname, '../../packages/captions/fonts/ttf'),
        // JASSUB imports this GPL-3.0 polyfill; Chromium doesn't need it. Never bundle it.
        'rvfc-polyfill': resolve(__dirname, 'src/renderer/src/lib/no-rvfc-polyfill.ts'),
      },
    },
    // JASSUB's worker dynamically imports libass's Emscripten glue, so it must be an ES
    // module worker.
    worker: { format: 'es', plugins: () => [dropJassubDefaultFont(), thirdPartyReport('worker')] },
    plugins: [react(), tailwindcss(), dropJassubDefaultFont(), thirdPartyReport('renderer')],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          // The hidden face-analysis page (M3), emitted as out/renderer/analysis.html; its code is in src/analysis.
          analysis: resolve(__dirname, 'src/renderer/analysis.html'),
        },
      },
    },
  },
})
