/** Playwright config for the caption preview check (caption-preview-bench.ts); not part of `pnpm e2e`. */
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: /caption-preview-bench\.ts/,
  workers: 1,
  reporter: [['list']],
  outputDir: '../../../.artifacts/test-results',
})
