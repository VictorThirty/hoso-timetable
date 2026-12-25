import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createRefreshManager } from '../refresh.js';
import { createSqliteStorage } from '../lib/sqlite-storage.js';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { makeScheduleDoc, makeRuntimeBody } from '../../test/fixtures/schedule-fixtures.js';

const T0 = Date.parse('2026-12-19T19:00:00+08:00');

function makeTempDir(t, closers = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoso-sqlite-int-'));
  t.after(async () => {
    for (const close of closers.splice(0).reverse()) {
      try {
        await close();
      } catch {
        // 清理阶段忽略
      }
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  return dir;
}

const silentLogger = { info() {}, warn() {}, error() {}, log() {} };

test('SQLite 模式下多 manager 版本重载、跨进程锁感知与写库失败保留旧内存', async (t) => {
  const closers = [];
  const root = makeTempDir(t, closers);
  const dirA = path.join(root, 'a');
  const dirB = path.join(root, 'b');
  const dbPath = path.join(root, 'shared', 'data', 'hoso.sqlite');
  const clock = { now: T0 };
  const now = () => clock.now;

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const storageA = createSqliteStorage({ dataDir: dirA, dbPath, now });
  const storageB = createSqliteStorage({ dataDir: dirB, dbPath, now });
  closers.push(() => storageA.close(), () => storageB.close());

  const doc1 = makeScheduleDoc({ name: 'ready' });
  const docB = structuredClone(doc1);
  docB.items = docB.items.map((it) => ({ ...it, title: `B-${it.title}` }));

  let queue = [{ doc: doc1 }, { doc: docB }];
  const fetchSchedule = async () => queue.shift();
  const managerA = createRefreshManager({ storage: storageA, fetchSchedule, now, logger: silentLogger });
  const managerB = createRefreshManager({ storage: storageB, fetchSchedule, now, logger: silentLogger });
  await managerA.init();
  await managerB.init();

  assert.equal(managerB.getSnapshot(T0).status, 503);

  await managerA.refresh({ trigger: 'cli' });
  assert.equal(managerB.getSnapshot(T0).status, 200);
  assert.equal(managerB.getSnapshot(T0).body.items.length, doc1.items.length);
  assert.equal(managerB.getStatus().trigger, 'cli');

  clock.now = T0 + 120_000;
  await managerB.refresh({ trigger: 'cli' });
  assert.equal(managerA.getSnapshot(T0 + 120_000).status, 200);
  assert.equal(managerA.getSnapshot(T0 + 120_000).body.items[0].title, `B-${doc1.items[0].title}`);

  const externalLock = await storageB.acquireLock({ runId: 'external-run', pid: process.pid, waitMs: 200 });
  assert.equal(managerA.isRefreshing(), true);
  assert.equal(managerA.getSnapshot(T0 + 120_000).body.meta.refreshing, true);
  await externalLock.release();
  assert.equal(managerA.isRefreshing(), false);

  const originalSave = storageB.saveSchedule.bind(storageB);
  storageB.saveSchedule = async () => {
    throw Object.assign(new Error('simulated sqlite io error'), { code: 'SQLITE_IOERR' });
  };
  clock.now = T0 + 240_000;
  queue.push({ doc: doc1 });
  await assert.rejects(() => managerB.refresh({ trigger: 'cli' }));
  storageB.saveSchedule = originalSave;
  assert.equal(managerB.getSnapshot(clock.now).body.items[0].title, `B-${doc1.items[0].title}`);
  assert.equal(storageA.loadCache().doc.items[0].title, `B-${doc1.items[0].title}`);
});

test('真实 Express + SQLite 追番接口跨重启持久化与批量原子写', async (t) => {
  const closers = [];
  const dataDir = makeTempDir(t, closers);
  const storage = createSqliteStorage({ dataDir });
  await storage.ensureDirs();
  const config = loadConfig({ argv: ['--data-dir', dataDir, '--port', '8787'], env: {}, warn: () => {} });
  config.localSyncCorsEnabled = true;

  const doc = makeScheduleDoc({ name: 'ready' });
  const manager = {
    getSnapshot: () => ({ status: 200, body: makeRuntimeBody(doc) }),
    getHealth: () => ({ app: 'hoso-timetable', status: 'ok' }),
    refresh: async () => makeRuntimeBody(doc),
  };
  const app = createApp({ config, manager, followsStore: storage, logger: silentLogger });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  config.allowedHosts = [`127.0.0.1:${port}`];
  config.allowedOrigins = [`http://127.0.0.1:${port}`];

  closers.push(
    storage.close,
    () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  );

  const base = `http://127.0.0.1:${port}`;
  let res = await fetch(`${base}/api/follows`);
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).mediaIds, []);

  res = await fetch(`${base}/api/follows/810076`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ followed: true }),
  });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).mediaIds, [810076]);

  res = await fetch(`${base}/api/follows/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mediaIds: [810001, 810076, 0] }),
  });
  assert.equal(res.status, 400);
  assert.deepEqual(storage.listFollows().mediaIds, [810076]);

  res = await fetch(`${base}/api/follows/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mediaIds: [810001, 810076] }),
  });
  assert.equal(res.status, 200);

  res = await fetch(`${base}/api/follows/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ops: [{ mediaId: 810076, followed: false }, { mediaId: 810200, followed: true }] }),
  });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).mediaIds, [810001, 810200]);

  await new Promise((resolve) => server.close(resolve));
  storage.close();

  const reopened = createSqliteStorage({ dataDir });
  closers.push(() => reopened.close());
  assert.deepEqual(reopened.listFollows().mediaIds, [810001, 810200]);
  assert.ok(reopened.listFollows().revision >= 3);
});
