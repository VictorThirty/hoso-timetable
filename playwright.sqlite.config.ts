import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e-sqlite',
  timeout: 60_000,
  expect: { timeout: 8_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    channel: 'msedge',
    headless: true,
    viewport: { width: 1366, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node tests/e2e-sqlite/server.mjs',
    url: 'http://127.0.0.1:18787/api/health',
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
