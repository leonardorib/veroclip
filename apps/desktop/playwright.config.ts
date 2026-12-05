import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  workers: 1,
  reporter: [['list']],
  outputDir: '../../.artifacts/test-results',
  // Kept for failed tests only: their app logs (e2e/launch.ts) and error context.
  preserveOutput: 'failures-only',
  projects: [
    { name: 'e2e', testMatch: /.*\.e2e\.ts/ },
    { name: 'screenshots', testMatch: /screenshots\.ts/ },
  ],
})
