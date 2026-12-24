import { defineConfig } from '@playwright/test';

const fixturePort = Number(process.env.E2E_FIXTURE_PORT || 4173);

export default defineConfig({
  testDir: 'tests/e2e',
  // Windows 本机 Edge + 固定时钟下 4 workers 会造成字体加载滞后与上下文拆除超时，
  // 限制为 2 workers 并放宽单例超时，保证 37 项离线验收稳定。
  workers: 2,
  timeout: 60_000,
  use: {
    baseURL: `http://127.0.0.1:${fixturePort}`,
    channel: 'msedge',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node tests/e2e/fixture-server.mjs',
    url: `http://127.0.0.1:${fixturePort}/api/health`,
    env: { E2E_FIXTURE_PORT: String(fixturePort) },
    reuseExistingServer: false,
  },
});
