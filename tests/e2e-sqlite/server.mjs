import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../../server/config.js';
import { createRuntime } from '../../server/runtime.js';
import { renderStandaloneHtml } from '../../scripts/build-standalone.mjs';
import { FIXTURE_NOWS, makeScheduleDoc } from '../../test/fixtures/schedule-fixtures.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.E2E_SQLITE_PORT || 18787);
const T0_MS = Date.parse(FIXTURE_NOWS.ready);
const silentLogger = { info() {}, warn() {}, error() {}, log() {} };

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hoso-e2e-sqlite-'));
const dataDir = path.join(tmpRoot, 'data-dir');
const dbPath = path.join(dataDir, 'data', 'hoso.sqlite');

const config = loadConfig({
  argv: ['--data-dir', dataDir, '--db-path', dbPath, '--port', String(PORT), '--host', '127.0.0.1'],
  env: { HOSO_AUTO_STOP: '1' },
  warn: () => {},
});
config.autoStop = true;
config.localSyncCorsEnabled = true;

const offlineFetch = async () => {
  throw Object.assign(new TypeError('offline e2e network disabled'), {
    cause: { code: 'ECONNREFUSED' },
  });
};

const runtime = createRuntime(config, { fetchImpl: offlineFetch, now: () => T0_MS, logger: silentLogger });
runtime.scheduler.check = () => 'skipped-e2e';

let refreshCalls = 0;
const origRefresh = runtime.manager.refresh.bind(runtime.manager);
runtime.manager.refresh = (...args) => {
  refreshCalls += 1;
  return origRefresh(...args);
};

const seedDoc = makeScheduleDoc({ name: 'ready' });
await runtime.init();
await runtime.storage.saveSchedule(seedDoc);
await runtime.storage.saveStatus({
  schemaVersion: 1,
  lastAttemptAt: seedDoc.meta.generatedAt,
  lastOk: true,
  lastError: null,
  lastSuccessAt: seedDoc.meta.generatedAt,
  trigger: 'cli',
  runId: 'e2e-seed',
  durationMs: 10,
  attempts: 0,
  targetKey: null,
  nextAttemptAt: null,
});

runtime.presence?.setOnIdle?.(() => {});
runtime.presence?.start?.();

const embeddedDoc = structuredClone(seedDoc);
embeddedDoc.items = embeddedDoc.items.map((item) => ({ ...item, title: `EMBEDDED-${item.title}` }));
const standaloneHtml = await renderStandaloneHtml({
  doc: embeddedDoc,
  buildDir: path.join(PROJECT_ROOT, 'dist.standalone'),
});
const standalonePath = path.join(tmpRoot, 'standalone.html');
fs.writeFileSync(standalonePath, standaloneHtml, 'utf8');

const sendJson = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  if (url.pathname === '/__e2e/meta') {
    sendJson(res, 200, {
      port: PORT,
      apiOrigin: `http://127.0.0.1:${PORT}`,
      baseUrl: `http://127.0.0.1:${PORT}/`,
      dbPath,
      dataDir,
      standalonePath,
      nowIso: FIXTURE_NOWS.ready,
      seedItemCount: seedDoc.items.length,
    });
    return;
  }
  if (url.pathname === '/__e2e/state') {
    sendJson(res, 200, {
      refreshCalls,
      presence: runtime.presence?.snapshot?.() ?? null,
      follows: runtime.storage.listFollows(),
    });
    return;
  }
  runtime.app(req, res);
});

server.requestTimeout = 15_000;
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(PORT, '127.0.0.1', resolve);
});
console.log(`[e2e-sqlite] listening on http://127.0.0.1:${PORT}`);

let closing = false;
const shutdown = () => {
  if (closing) return;
  closing = true;
  server.closeAllConnections?.();
  server.close(() => {
    try {
      runtime.close();
    } catch {}
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
