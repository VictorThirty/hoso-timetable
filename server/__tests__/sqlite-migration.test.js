import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { makeScheduleDoc } from '../../test/fixtures/schedule-fixtures.js';
import { createSqliteStorage } from '../lib/sqlite-storage.js';

function makeMemoryLogger() {
  const entries = [];
  return {
    entries,
    info: (event, fields) => entries.push({ level: 'info', event, fields }),
    warn: (event, fields) => entries.push({ level: 'warn', event, fields }),
    error: (event, fields) => entries.push({ level: 'error', event, fields }),
  };
}

function makeHarness(t, prefix = 'hoso-sqlite-migration-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const cleanup = [];
  const track = (resource) => {
    cleanup.push(resource);
    return resource;
  };
  t.after(() => {
    for (let i = cleanup.length - 1; i >= 0; i -= 1) {
      try {
        cleanup[i]?.close?.();
      } catch {
        // best-effort close
      }
    }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return {
    root,
    makeStorage(opts) {
      return track(createSqliteStorage(opts));
    },
    openRawDb(dbPath) {
      return track(new DatabaseSync(dbPath));
    },
  };
}

function writeLegacyFiles(legacyRoot, { scheduleDoc, statusObj, withBom = false }) {
  const dataDir = path.join(legacyRoot, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const schedulePath = path.join(dataDir, 'schedule.json');
  const statusPath = path.join(dataDir, 'status.json');
  if (scheduleDoc !== undefined) {
    const text = JSON.stringify(scheduleDoc, null, 2);
    fs.writeFileSync(schedulePath, withBom ? '\uFEFF' + text : text, 'utf8');
  }
  if (statusObj !== undefined) {
    const text = JSON.stringify(statusObj, null, 2);
    fs.writeFileSync(statusPath, withBom ? '\uFEFF' + text : text, 'utf8');
  }
  return { schedulePath, statusPath };
}

function snapshotFile(p) {
  const buf = fs.readFileSync(p);
  const stat = fs.statSync(p);
  return { bytes: buf, mtimeMs: stat.mtimeMs };
}

function assertFileUntouched(p, snap) {
  assert.ok(fs.existsSync(p), `旧文件应保留不被改名/删除：${p}`);
  const after = snapshotFile(p);
  assert.ok(after.bytes.equals(snap.bytes), '旧文件字节必须保持不变');
  assert.equal(after.mtimeMs, snap.mtimeMs, '旧文件 mtime 必须保持不变');
}

function readMarker(dbFile) {
  const raw = new DatabaseSync(dbFile);
  try {
    const row = raw.prepare('SELECT value FROM app_meta WHERE key = ?').get('legacy_json_migrated_v1');
    return row ? JSON.parse(row.value) : null;
  } finally {
    raw.close();
  }
}

test('默认路径迁移旧 schedule.json/status.json：去 BOM、保留字节与 mtime、写标记且只执行一次', async (t) => {
  const h = makeHarness(t, 'hoso-mig-basic-');
  const legacyRoot = path.join(h.root, 'app-root');
  const doc = makeScheduleDoc({ name: 'ready' });
  const statusObj = {
    schemaVersion: 1,
    lastAttemptAt: '2026-12-19T10:59:00.000Z',
    lastOk: true,
    lastError: null,
    lastSuccessAt: '2026-12-19T10:59:06.000Z',
    trigger: 'startup',
    runId: 'legacy-run',
    durationMs: 6000,
    attempts: 1,
    targetKey: null,
    nextAttemptAt: null,
  };
  const { schedulePath, statusPath } = writeLegacyFiles(legacyRoot, {
    scheduleDoc: doc,
    statusObj,
    withBom: true,
  });
  // 固定旧 mtime 以便精确断言不变
  const fixedTime = new Date('2026-01-02T03:04:05Z');
  fs.utimesSync(schedulePath, fixedTime, fixedTime);
  fs.utimesSync(statusPath, fixedTime, fixedTime);
  const schedSnap = snapshotFile(schedulePath);
  const statusSnap = snapshotFile(statusPath);

  const s = h.makeStorage({ dataDir: legacyRoot });
  assert.equal(s.paths.dbPath, path.join(legacyRoot, 'data', 'hoso.sqlite'));

  // ensureDirs 之前未导入
  assert.deepEqual(s.loadCache(), { state: 'missing' });
  assert.equal(s.loadStatus(), null);

  await s.ensureDirs();
  await s.ensureDirs(); // 同实例重复调用只尝试一次

  assert.deepEqual(s.loadCache(), { state: 'ok', doc });
  assert.deepEqual(s.getStateVersion(), { schedule: 1, status: 1 });
  const st = s.loadStatus();
  assert.equal(st.lastOk, true);
  assert.equal(st.trigger, 'startup');
  assert.equal(st.runId, 'legacy-run');
  assert.equal(st.durationMs, 6000);

  assertFileUntouched(schedulePath, schedSnap);
  assertFileUntouched(statusPath, statusSnap);

  const marker = readMarker(s.paths.dbPath);
  assert.ok(marker);
  assert.equal(marker.done, true);
  assert.equal(marker.importedSchedule, true);
  assert.equal(marker.importedStatus, true);
  assert.equal(marker.legacyDataDir, legacyRoot);
  assert.ok(Number.isFinite(Date.parse(marker.at)));

  // 迁移完成后把旧文件改掉/删掉，新实例也不会重新导入（标记防复活）
  fs.writeFileSync(schedulePath, JSON.stringify(makeScheduleDoc({ name: 'multi-edge' })));
  fs.unlinkSync(statusPath);
  const s2 = h.makeStorage({ dataDir: legacyRoot });
  await s2.ensureDirs();
  assert.deepEqual(s2.loadCache(), { state: 'ok', doc });
  assert.equal(s2.loadStatus().runId, 'legacy-run');
});

test('标记防复活：即使快照行被外部清空，已有迁移标记也不会再次导入旧 JSON', async (t) => {
  const h = makeHarness(t);
  const legacyRoot = path.join(h.root, 'resurrect');
  const doc = makeScheduleDoc();
  writeLegacyFiles(legacyRoot, { scheduleDoc: doc, statusObj: { lastOk: false } });

  const s1 = h.makeStorage({ dataDir: legacyRoot });
  await s1.ensureDirs();
  assert.equal(s1.loadCache().state, 'ok');

  // 模拟快照表被清空（数据被清理），旧 JSON 仍在
  const raw = h.openRawDb(s1.paths.dbPath);
  raw.prepare('DELETE FROM schedule_snapshot').run();
  raw.prepare('DELETE FROM schedule_items').run();
  raw.prepare('DELETE FROM refresh_status').run();
  s1.close();

  const s2 = h.makeStorage({ dataDir: legacyRoot });
  await s2.ensureDirs();
  assert.deepEqual(s2.loadCache(), { state: 'missing' });
  assert.equal(s2.loadStatus(), null);
});

test('dbPath 位于正式 <X>/data/hoso.sqlite 而 dataDir 指向干扰 .dev-data 时从 <X> 导入', async (t) => {
  const h = makeHarness(t);
  const formalRoot = path.join(h.root, 'prod');
  const decoyDataDir = path.join(formalRoot, '.dev-data');

  const prodDoc = makeScheduleDoc({ name: 'ready' });
  const decoyDoc = makeScheduleDoc({ name: 'empty-today' });

  writeLegacyFiles(formalRoot, {
    scheduleDoc: prodDoc,
    statusObj: { lastOk: true, runId: 'prod-run' },
  });
  writeLegacyFiles(decoyDataDir, {
    scheduleDoc: decoyDoc,
    statusObj: { lastOk: false, runId: 'dev-run' },
  });

  const s = h.makeStorage({
    dataDir: decoyDataDir,
    dbPath: path.join(formalRoot, 'data', 'hoso.sqlite'),
  });
  await s.ensureDirs();

  assert.deepEqual(s.loadCache(), { state: 'ok', doc: prodDoc });
  assert.equal(s.loadStatus().runId, 'prod-run');

  const marker = readMarker(path.join(formalRoot, 'data', 'hoso.sqlite'));
  assert.equal(marker.legacyDataDir, formalRoot);
  // paths 仍保持传入的 dataDir 对应目录
  assert.equal(s.paths.dataDir, decoyDataDir);
});

test('legacyDataDir 显式指定优先；非 <...>/data/*.sqlite 路径回退 dataDir；自定义 dbPath 同级推导', async (t) => {
  const h = makeHarness(t);

  // 1. 显式 legacyDataDir 优先于推导
  const explicitLegacy = path.join(h.root, 'explicit-legacy');
  const formalRoot = path.join(h.root, 'formal-ignored');
  writeLegacyFiles(explicitLegacy, {
    scheduleDoc: makeScheduleDoc({ name: 'multi-edge' }),
  });
  writeLegacyFiles(formalRoot, { scheduleDoc: makeScheduleDoc({ name: 'ready' }) });
  const s1 = h.makeStorage({
    dataDir: path.join(h.root, 'd1'),
    dbPath: path.join(formalRoot, 'data', 'hoso.sqlite'),
    legacyDataDir: explicitLegacy,
  });
  await s1.ensureDirs();
  assert.equal(s1.loadCache().doc.meta.seasonLabel, makeScheduleDoc({ name: 'multi-edge' }).meta.seasonLabel);
  assert.equal(readMarker(s1.paths.dbPath).legacyDataDir, explicitLegacy);

  // 2. dbPath 父目录名不是 data（如 <X>/custom/hoso.sqlite）→ legacyRoot 回退 dataDir
  const dataDir2 = path.join(h.root, 'fallback-root');
  const fallbackDoc = makeScheduleDoc({ name: 'stale' });
  writeLegacyFiles(dataDir2, { scheduleDoc: fallbackDoc });
  const s2 = h.makeStorage({
    dataDir: dataDir2,
    dbPath: path.join(h.root, 'custom-dir', 'hoso.sqlite'),
  });
  await s2.ensureDirs();
  assert.deepEqual(s2.loadCache().doc, fallbackDoc);
  assert.equal(readMarker(s2.paths.dbPath).legacyDataDir, dataDir2);
});

test('无效/不兼容旧文件：记 legacy_migration.skipped、跳过导入、写标记、不动旧文件', async (t) => {
  const h = makeHarness(t);
  const logger = makeMemoryLogger();
  const legacyRoot = path.join(h.root, 'invalid-legacy');
  const dataDir = path.join(legacyRoot, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  // schedule.json 是合法 JSON 但不满足不变量；status.json schemaVersion=2
  const badDoc = makeScheduleDoc();
  badDoc.meta.weekTotal = 999;
  fs.writeFileSync(path.join(dataDir, 'schedule.json'), JSON.stringify(badDoc));
  fs.writeFileSync(path.join(dataDir, 'status.json'), JSON.stringify({ schemaVersion: 2 }));

  const schedSnap = snapshotFile(path.join(dataDir, 'schedule.json'));
  const statusSnap = snapshotFile(path.join(dataDir, 'status.json'));

  const s = h.makeStorage({ dataDir: legacyRoot, logger });
  await s.ensureDirs();

  assert.deepEqual(s.loadCache(), { state: 'missing' });
  assert.equal(s.loadStatus(), null);
  assertFileUntouched(schedulePath(legacyRoot), schedSnap);
  assertFileUntouched(path.join(dataDir, 'status.json'), statusSnap);

  const skipped = logger.entries.filter((e) => e.event === 'legacy_migration.skipped' && e.level === 'warn');
  assert.equal(skipped.length, 2, 'schedule 与 status 各记一次 warn');
  const marker = readMarker(s.paths.dbPath);
  assert.equal(marker.done, true);
  assert.equal(marker.importedSchedule, false);
  assert.equal(marker.importedStatus, false);

  // 修正旧文件后重开也不会再导入（标记已写）
  writeLegacyFiles(legacyRoot, { scheduleDoc: makeScheduleDoc() });
  const s2 = h.makeStorage({ dataDir: legacyRoot });
  await s2.ensureDirs();
  assert.deepEqual(s2.loadCache(), { state: 'missing' });
});

function schedulePath(legacyRoot) {
  return path.join(legacyRoot, 'data', 'schedule.json');
}

test('旧文件 JSON 语法损坏 / 非对象 status：跳过且只记 warn；两文件均不存在时也写标记', async (t) => {
  const h = makeHarness(t);
  const logger1 = makeMemoryLogger();
  const root1 = path.join(h.root, 'broken-json');
  const dataDir1 = path.join(root1, 'data');
  fs.mkdirSync(dataDir1, { recursive: true });
  fs.writeFileSync(path.join(dataDir1, 'schedule.json'), '{not valid json');
  fs.writeFileSync(path.join(dataDir1, 'status.json'), '[1,2,3]');

  const s1 = h.makeStorage({ dataDir: root1, logger: logger1 });
  await s1.ensureDirs();
  assert.deepEqual(s1.loadCache(), { state: 'missing' });
  assert.equal(s1.loadStatus(), null);
  assert.equal(logger1.entries.filter((e) => e.event === 'legacy_migration.skipped').length, 2);
  const m1 = readMarker(s1.paths.dbPath);
  assert.equal(m1.importedSchedule, false);
  assert.equal(m1.importedStatus, false);

  // 两个旧文件都不存在 → 也写标记，之后放入旧文件不会复活导入
  const logger2 = makeMemoryLogger();
  const root2 = path.join(h.root, 'no-legacy');
  const s2 = h.makeStorage({ dataDir: root2, logger: logger2 });
  await s2.ensureDirs();
  const m2 = readMarker(s2.paths.dbPath);
  assert.ok(m2 && m2.done === true);
  assert.equal(m2.importedSchedule, false);
  assert.equal(m2.importedStatus, false);

  writeLegacyFiles(root2, { scheduleDoc: makeScheduleDoc() });
  const s3 = h.makeStorage({ dataDir: root2, logger: logger2 });
  await s3.ensureDirs();
  assert.deepEqual(s3.loadCache(), { state: 'missing' });
});

test('首次迁移时若 DB 已有快照/状态行（标记未写），不覆盖已有数据且标记 imported*=false', async (t) => {
  const h = makeHarness(t);
  const legacyRoot = path.join(h.root, 'preexisting');
  const legacyDoc = makeScheduleDoc({ name: 'ready' });
  writeLegacyFiles(legacyRoot, {
    scheduleDoc: legacyDoc,
    statusObj: { lastOk: true, runId: 'legacy-run' },
  });

  const dbFile = path.join(legacyRoot, 'data', 'hoso.sqlite');
  const s1 = h.makeStorage({ dataDir: legacyRoot, dbPath: dbFile, legacyDataDir: path.join(h.root, 'empty-legacy') });
  // 先写库（不经 ensureDirs），再让 DB 已有数据后执行迁移逻辑
  const newerDoc = makeScheduleDoc({ name: 'new-week' });
  await s1.saveSchedule(newerDoc);
  await s1.saveStatus({ lastOk: false, runId: 'db-run' });
  // 清掉上一个 legacyDataDir 影响，直接用同一 DB 新实例从 legacyRoot 导入测试
  s1.close();

  const s2 = h.makeStorage({ dataDir: legacyRoot, dbPath: dbFile });
  await s2.ensureDirs();
  assert.deepEqual(s2.loadCache(), { state: 'ok', doc: newerDoc });
  assert.equal(s2.loadStatus().runId, 'db-run');

  const marker = readMarker(dbFile);
  assert.equal(marker.importedSchedule, false);
  assert.equal(marker.importedStatus, false);

  // legacyRoot 下的旧文件依旧未被改动
  const rawLegacy = fs.readFileSync(path.join(legacyRoot, 'data', 'schedule.json'), 'utf8');
  assert.deepEqual(JSON.parse(rawLegacy), legacyDoc);
});

test('旧 status.json 无 schemaVersion 且含部分字段时规范化导入', async (t) => {
  const h = makeHarness(t);
  const legacyRoot = path.join(h.root, 'status-no-ver');
  writeLegacyFiles(legacyRoot, {
    statusObj: {
      lastOk: false,
      lastError: { code: 'timeout', message: '上游超时' },
      attempts: 2,
    },
  });
  const s = h.makeStorage({ dataDir: legacyRoot });
  await s.ensureDirs();
  assert.deepEqual(s.loadStatus(), {
    schemaVersion: 1,
    lastAttemptAt: null,
    lastOk: false,
    lastError: { code: 'timeout', message: '上游超时' },
    lastSuccessAt: null,
    trigger: null,
    runId: null,
    durationMs: null,
    attempts: 2,
    targetKey: null,
    nextAttemptAt: null,
  });
  const marker = readMarker(s.paths.dbPath);
  assert.equal(marker.importedSchedule, false);
  assert.equal(marker.importedStatus, true);
});
