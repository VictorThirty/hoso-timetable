import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { makeScheduleDoc } from '../../test/fixtures/schedule-fixtures.js';
import { RefreshError } from '../lib/errors.js';
import { openHosoDatabase } from '../lib/sqlite-db.js';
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

function makeHarness(t, prefix = 'hoso-sqlite-storage-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const cleanup = [];
  const track = (resource) => {
    cleanup.push(resource);
    return resource;
  };
  t.after(() => {
    for (let i = cleanup.length - 1; i >= 0; i -= 1) {
      try {
        if (typeof cleanup[i] === 'function') cleanup[i]();
        else if (typeof cleanup[i]?.close === 'function') cleanup[i].close();
      } catch {
        // best-effort close
      }
    }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return {
    root,
    track,
    makeStorage(opts = {}) {
      const s = track(createSqliteStorage(opts));
      return s;
    },
    openDb(dbPath) {
      return track(openHosoDatabase({ dbPath }));
    },
    openRawDb(dbPath) {
      return track(new DatabaseSync(dbPath));
    },
  };
}

function deadChildPid() {
  const res = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
  assert.ok(res.pid > 0, '应拿到已退出子进程的 pid');
  return res.pid;
}

test('openHosoDatabase：参数校验、建表、PRAGMA、follows_state 初始化与幂等重开', (t) => {
  const h = makeHarness(t);
  assert.throws(() => openHosoDatabase({}), TypeError);
  assert.throws(() => openHosoDatabase({ dbPath: '' }), TypeError);
  assert.throws(() => openHosoDatabase({ dbPath: '   ' }), TypeError);

  const dbFile = path.join(h.root, 'nested', 'deep', 'hoso.sqlite');
  const db = h.openDb(dbFile);
  assert.ok(fs.existsSync(dbFile), '应自动创建父目录并生成 sqlite 文件');

  const uv = db.prepare('PRAGMA user_version').get();
  assert.equal(Number(Object.values(uv)[0]), 1);
  const mode = db.prepare('PRAGMA journal_mode').get();
  assert.equal(String(Object.values(mode)[0]).toLowerCase(), 'wal');
  const fk = db.prepare('PRAGMA foreign_keys').get();
  assert.equal(Number(Object.values(fk)[0]), 1);
  const bt = db.prepare('PRAGMA busy_timeout').get();
  assert.equal(Number(Object.values(bt)[0]), 5000);

  const expectedTables = [
    'app_meta',
    'schedule_snapshot',
    'schedule_items',
    'catalog_items',
    'refresh_status',
    'follows',
    'follows_state',
    'refresh_lock',
  ];
  for (const table of expectedTables) {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table);
    assert.ok(row, `缺少表 ${table}`);
  }
  const fsRow = db.prepare('SELECT * FROM follows_state WHERE id = 1').get();
  assert.equal(Number(fsRow.revision), 0);
  assert.ok(typeof fsRow.updated_at === 'string' && fsRow.updated_at.length > 0);

  // 重复打开同一路径（IF NOT EXISTS + INSERT OR IGNORE）不报错、不重置 revision
  db.prepare('UPDATE follows_state SET revision = 7 WHERE id = 1').run();
  const db2 = h.openDb(dbFile);
  assert.equal(Number(db2.prepare('SELECT revision FROM follows_state WHERE id = 1').get().revision), 7);

  const mem = h.openDb(':memory:');
  assert.ok(mem.prepare('SELECT * FROM follows_state WHERE id = 1').get());
});

test('createSqliteStorage：参数、kind/paths、默认 dbPath、:memory:、close 幂等与 ensureDirs/cleanStaleTemps', async (t) => {
  const h = makeHarness(t);
  assert.throws(() => createSqliteStorage(), TypeError);
  assert.throws(() => createSqliteStorage({ dataDir: '' }), TypeError);
  assert.throws(() => createSqliteStorage({ dataDir: 'x', dbPath: '' }), TypeError);

  const dataDir = path.join(h.root, 'instance');
  const s = h.makeStorage({ dataDir });
  assert.equal(s.kind, 'sqlite');
  assert.ok(Object.isFrozen(s.paths));
  assert.equal(s.paths.dataDir, dataDir);
  assert.equal(s.paths.data, path.join(dataDir, 'data'));
  assert.equal(s.paths.cache, path.join(dataDir, 'cache'));
  assert.equal(s.paths.logs, path.join(dataDir, 'logs'));
  assert.equal(s.paths.schedule, path.join(dataDir, 'data', 'schedule.json'));
  assert.equal(s.paths.status, path.join(dataDir, 'data', 'status.json'));
  assert.equal(typeof s.paths.lock, 'string');
  assert.equal(s.paths.dbPath, path.resolve(dataDir, 'data', 'hoso.sqlite'));
  assert.equal(s.paths.db, s.paths.dbPath);
  assert.ok(s.paths.corruptPath(Date.parse('2026-12-19T11:00:00Z')).endsWith('.json'));

  await s.ensureDirs();
  for (const d of [s.paths.data, s.paths.cache, s.paths.logs, path.dirname(s.paths.dbPath)]) {
    assert.ok(fs.statSync(d).isDirectory());
  }

  // 清理临时文件：超龄 .tmp- 删除，新 .tmp- 与非 tmp 及 .sqlite/-wal/-shm 保留
  const oldTmp = path.join(s.paths.data, 'schedule.json.tmp-111');
  const freshTmp = path.join(s.paths.cache, 'x.tmp-222');
  const normal = path.join(s.paths.data, 'keep.json');
  const fakeWal = path.join(s.paths.data, 'a.tmp-333-wal');
  const fakeSqlite = path.join(s.paths.cache, 'b.tmp-444.sqlite');
  for (const f of [oldTmp, freshTmp, normal, fakeWal, fakeSqlite]) fs.writeFileSync(f, 'x');
  const oldDate = new Date(Date.now() - 20 * 60 * 1000);
  fs.utimesSync(oldTmp, oldDate, oldDate);
  fs.utimesSync(fakeWal, oldDate, oldDate);
  fs.utimesSync(fakeSqlite, oldDate, oldDate);

  const removed = await s.cleanStaleTemps();
  assert.deepEqual(removed, [oldTmp]);
  assert.equal(fs.existsSync(oldTmp), false);
  assert.equal(fs.existsSync(freshTmp), true);
  assert.equal(fs.existsSync(normal), true);
  assert.equal(fs.existsSync(fakeWal), true);
  assert.equal(fs.existsSync(fakeSqlite), true);

  // close 幂等
  s.close();
  s.close();
  assert.doesNotThrow(() => s.close());

  // :memory: 也可用
  const mem = h.makeStorage({ dataDir: path.join(h.root, 'mem'), dbPath: ':memory:' });
  assert.equal(mem.paths.dbPath, ':memory:');
  await mem.ensureDirs();
  await mem.saveSchedule(makeScheduleDoc());
  assert.equal(mem.loadCache().state, 'ok');
});

test('saveSchedule / loadCache：往返一致、catalog 有无/空数组、revision 递增与 bad_payload', async (t) => {
  const h = makeHarness(t);
  const dataDir = path.join(h.root, 'a');
  const s = h.makeStorage({ dataDir });

  assert.deepEqual(s.loadCache(), { state: 'missing' });
  assert.deepEqual(s.getStateVersion(), { schedule: 0, status: 0 });

  const doc1 = makeScheduleDoc({ name: 'ready' });
  await s.saveSchedule(doc1);
  const loaded1 = s.loadCache();
  assert.equal(loaded1.state, 'ok');
  assert.deepEqual(loaded1.doc, doc1);
  assert.deepEqual(s.getStateVersion(), { schedule: 1, status: 0 });

  // 再次保存 revision +1，旧 items 被替换而非追加
  const doc2 = makeScheduleDoc({ name: 'empty-today' });
  await s.saveSchedule(doc2);
  const loaded2 = s.loadCache();
  assert.equal(loaded2.state, 'ok');
  assert.deepEqual(loaded2.doc, doc2);
  assert.equal(s.getStateVersion().schedule, 2);

  // 无 catalog 时不附 catalog，且清空旧 catalog_items
  const docNoCat = makeScheduleDoc({ name: 'ready' });
  delete docNoCat.catalog;
  await s.saveSchedule(docNoCat);
  const loadedNoCat = s.loadCache();
  assert.equal(loadedNoCat.state, 'ok');
  assert.equal(Object.hasOwn(loadedNoCat.doc, 'catalog'), false);
  assert.deepEqual(loadedNoCat.doc, docNoCat);
  assert.equal(s.getStateVersion().schedule, 3);

  // catalog 为空数组时仍附 catalog: []
  const docEmptyCat = structuredClone(docNoCat);
  docEmptyCat.catalog = [];
  await s.saveSchedule(docEmptyCat);
  const loadedEmptyCat = s.loadCache();
  assert.equal(loadedEmptyCat.state, 'ok');
  assert.deepEqual(loadedEmptyCat.doc.catalog, []);

  // 非法文档拒绝 bad_payload 且不破坏旧数据
  await assert.rejects(
    s.saveSchedule({ schemaVersion: 1, meta: {}, items: [] }),
    (err) => err instanceof RefreshError && err.code === 'bad_payload',
  );
  const badInvariant = makeScheduleDoc();
  badInvariant.meta.weekTotal += 1;
  await assert.rejects(
    s.saveSchedule(badInvariant),
    (err) => err instanceof RefreshError && err.code === 'bad_payload',
  );
  assert.deepEqual(s.loadCache().doc, docEmptyCat);
  assert.equal(s.getStateVersion().schedule, 4);
});

test('同库两实例不同 dataDir 版本与数据互见', async (t) => {
  const h = makeHarness(t);
  const dbFile = path.join(h.root, 'shared', 'data', 'hoso.sqlite');
  const a = h.makeStorage({ dataDir: path.join(h.root, 'dir-a'), dbPath: dbFile });
  const b = h.makeStorage({ dataDir: path.join(h.root, 'dir-b'), dbPath: dbFile });

  const docA = makeScheduleDoc({ name: 'ready' });
  await a.saveSchedule(docA);
  assert.deepEqual(b.getStateVersion(), { schedule: 1, status: 0 });
  assert.deepEqual(b.loadCache(), { state: 'ok', doc: docA });

  await b.saveStatus({ lastOk: true, attempts: 1, trigger: 'manual' });
  assert.deepEqual(a.getStateVersion(), { schedule: 1, status: 1 });
  assert.equal(a.loadStatus().trigger, 'manual');
});

test('loadCache 遇到损坏行返回 corrupt 不删行不记隔离文件，saveSchedule 可自愈', async (t) => {
  const h = makeHarness(t);
  const logger = makeMemoryLogger();
  const dataDir = path.join(h.root, 'corrupt');
  const s = h.makeStorage({ dataDir, logger });
  const doc = makeScheduleDoc();
  await s.saveSchedule(doc);

  const dbFile = s.paths.dbPath;
  const raw = h.openRawDb(dbFile);
  // 1. meta_json 不是合法 JSON
  raw.prepare("UPDATE schedule_snapshot SET meta_json = '{broken json' WHERE id = 1").run();
  const r1 = s.loadCache();
  assert.equal(r1.state, 'corrupt');
  assert.equal(typeof r1.reason, 'string');
  assert.equal(r1.quarantined, null);
  assert.equal(
    raw.prepare('SELECT COUNT(*) AS c FROM schedule_snapshot WHERE id = 1').get().c,
    1,
    '损坏行不得被 DELETE',
  );
  assert.ok(logger.entries.some((e) => e.event === 'cache_corrupt' && e.level === 'warn'));

  // 2. 合法 JSON 但通不过 schema/不变量校验
  raw.prepare('UPDATE schedule_snapshot SET meta_json = ? WHERE id = 1').run(
    JSON.stringify({ ...doc.meta, weekTotal: -5 }),
  );
  assert.equal(s.loadCache().state, 'corrupt');
  assert.equal(raw.prepare('SELECT COUNT(*) AS c FROM schedule_items').get().c, doc.items.length);

  // 3. 再次 saveSchedule 自愈
  await s.saveSchedule(doc);
  const healed = s.loadCache();
  assert.equal(healed.state, 'ok');
  assert.deepEqual(healed.doc, doc);
  assert.equal(s.getStateVersion().schedule, 2);

  // 目录内没有生成任何隔离改名文件
  assert.equal(fs.existsSync(s.paths.schedule), false, 'sqlite 模式不应创建/改动 data/schedule.json');
});

test('loadStatus / saveStatus：null、布尔转换、lastError、revision 与同步返回', async (t) => {
  const h = makeHarness(t);
  const s = h.makeStorage({ dataDir: path.join(h.root, 'status') });
  assert.equal(s.loadStatus(), null);

  const st1 = {
    schemaVersion: 1,
    lastAttemptAt: '2026-12-19T10:59:00.000Z',
    lastOk: true,
    lastError: null,
    lastSuccessAt: '2026-12-19T10:59:05.000Z',
    trigger: 'scheduled',
    runId: 'run-1',
    durationMs: 5123,
    attempts: 1,
    targetKey: '2026-12-19',
    nextAttemptAt: '2026-12-19T19:00:00.000Z',
  };
  await s.saveStatus(st1);
  const loaded1 = s.loadStatus();
  assert.ok(!(loaded1 instanceof Promise), 'loadStatus 必须同步返回非 Promise');
  assert.deepEqual(loaded1, st1);
  assert.equal(s.getStateVersion().status, 1);

  await s.saveStatus({
    lastAttemptAt: '2026-12-19T11:00:00.000Z',
    lastOk: false,
    lastError: { code: 'timeout', message: '请求超时' },
    attempts: 3,
  });
  const loaded2 = s.loadStatus();
  assert.equal(loaded2.lastOk, false);
  assert.deepEqual(loaded2.lastError, { code: 'timeout', message: '请求超时' });
  assert.equal(loaded2.attempts, 3);
  assert.equal(loaded2.durationMs, null);
  assert.equal(s.getStateVersion().status, 2);

  await s.saveStatus({ lastOk: null });
  assert.equal(s.loadStatus().lastOk, null);
  assert.equal(s.loadStatus().lastError, null);
});

test('acquireLock：互斥/lock_busy、release 幂等且不删他人锁、跨实例可见', async (t) => {
  const h = makeHarness(t);
  const dbFile = path.join(h.root, 'lock', 'data', 'hoso.sqlite');
  const a = h.makeStorage({ dataDir: path.join(h.root, 'l-a'), dbPath: dbFile });
  const b = h.makeStorage({ dataDir: path.join(h.root, 'l-b'), dbPath: dbFile });

  await assert.rejects(a.acquireLock(), (e) => e instanceof TypeError);
  await assert.rejects(a.acquireLock({ runId: '' }), (e) => e instanceof TypeError);

  const handleA = await a.acquireLock({ runId: 'run-a' });
  const observed = b.readLock();
  assert.equal(observed.runId, 'run-a');
  assert.equal(observed.pid, process.pid);
  assert.ok(Number.isFinite(Date.parse(observed.createdAt)));

  const sleeps = [];
  const bWithSleep = h.makeStorage({
    dataDir: path.join(h.root, 'l-b2'),
    dbPath: dbFile,
    sleepImpl: async (ms) => {
      sleeps.push(ms);
      await new Promise((r) => setTimeout(r, ms));
    },
  });

  await assert.rejects(
    bWithSleep.acquireLock({ runId: 'run-b', waitMs: 260 }),
    (err) => err instanceof RefreshError && err.code === 'lock_busy',
  );
  assert.ok(sleeps.length >= 2, '应按间隔多次 sleep 而非无间隔紧循环');
  assert.ok(sleeps.every((ms) => ms > 0 && ms <= 100));

  // release 两次幂等
  await handleA.release();
  await handleA.release();
  assert.equal(b.readLock(), null);

  // A 的旧句柄重复释放不会误删 B 新抢到的锁
  const handleB = await b.acquireLock({ runId: 'run-b' });
  await handleA.release();
  assert.equal(a.readLock().runId, 'run-b');
  await handleB.release();
  assert.equal(a.readLock(), null);
});

test('acquireLock：超龄/非法时间/死 pid 陈旧锁可被抢占，活 pid 新锁不可抢', async (t) => {
  const h = makeHarness(t);
  const dbFile = path.join(h.root, 'lock-stale', 'data', 'hoso.sqlite');
  const a = h.makeStorage({ dataDir: path.join(h.root, 's-a'), dbPath: dbFile });
  const b = h.makeStorage({ dataDir: path.join(h.root, 's-b'), dbPath: dbFile });

  // 1. 死 pid 锁（子进程退出后的真实 pid）→ 立即抢占
  const deadPid = deadChildPid();
  const handleDead = await a.acquireLock({ runId: 'dead-run', pid: deadPid });
  const handlePreempt = await b.acquireLock({ runId: 'preempt-run', waitMs: 200 });
  assert.ok(handlePreempt);
  assert.equal(b.readLock().runId, 'preempt-run');
  await handleDead.release();
  assert.equal(b.readLock().runId, 'preempt-run', '死锁持有者释放不应删掉抢占者锁');
  await handlePreempt.release();

  // 2. 超龄锁（created_at_ms 超过 120s 前）→ 抢占
  await a.acquireLock({ runId: 'old-run', nowMs: Date.now() - 200_000 });
  const hNew = await b.acquireLock({ runId: 'fresh-run', waitMs: 200 });
  assert.equal(b.readLock().runId, 'fresh-run');
  await hNew.release();

  // 3. created_at 不可解析 → 抢占
  const raw = h.openRawDb(dbFile);
  raw.prepare(
    "INSERT INTO refresh_lock (id, run_id, pid, created_at, created_at_ms) VALUES (1, 'bad-ts', ?, 'not-a-date', ?)",
  ).run(process.pid, Date.now());
  const hBad = await b.acquireLock({ runId: 'after-bad', waitMs: 200 });
  assert.equal(b.readLock().runId, 'after-bad');
  await hBad.release();

  // 4. 活 pid 且未超龄 → 不可抢
  const holdLive = await a.acquireLock({ runId: 'live-run', pid: process.pid });
  await assert.rejects(
    b.acquireLock({ runId: 'wannabe', waitMs: 120 }),
    (e) => e instanceof RefreshError && e.code === 'lock_busy',
  );
  await holdLive.release();
});

test('追番方法：setFollow/importFollows/applyFollowOps 校验、revision 语义与跨实例共享', async (t) => {
  const h = makeHarness(t);
  const dbFile = path.join(h.root, 'follows', 'data', 'hoso.sqlite');
  const a = h.makeStorage({ dataDir: path.join(h.root, 'f-a'), dbPath: dbFile });
  const b = h.makeStorage({ dataDir: path.join(h.root, 'f-b'), dbPath: dbFile });

  const init = a.listFollows();
  assert.deepEqual(init.mediaIds, []);
  assert.equal(init.revision, 0);
  assert.equal(new Date(init.serverNow).toISOString(), init.serverNow);

  assert.deepEqual(a.setFollow(10, true).mediaIds, [10]);
  assert.equal(a.listFollows().revision, 1);
  // 幂等 setFollow 不 bump revision
  assert.equal(a.setFollow(10, true).revision, 1);
  assert.equal(a.setFollow(10, false).revision, 2);
  assert.equal(a.setFollow(10, false).revision, 2);

  for (const badArgs of [
    [0, true],
    [-1, true],
    [1.5, true],
    ['10', true],
    [10, 'yes'],
    [10, 1],
  ]) {
    assert.throws(() => a.setFollow(badArgs[0], badArgs[1]), TypeError);
  }

  // importFollows：去重、排序，总 changes>0 只 bump 一次
  const imp1 = a.importFollows([5, 3, 3, 8]);
  assert.deepEqual(imp1.mediaIds, [3, 5, 8]);
  assert.equal(imp1.revision, 3);
  const imp2 = a.importFollows([3, 5]);
  assert.equal(imp2.revision, 3, '全部已存在时 changes=0，不 bump revision');
  assert.throws(() => a.importFollows('nope'), TypeError);
  assert.throws(() => a.importFollows([1, -2]), TypeError);
  assert.throws(() => a.importFollows([1, 1.2]), TypeError);
  assert.throws(() => a.importFollows(Array.from({ length: 501 }, (_, i) => i + 1)), TypeError);
  const bulk = a.importFollows(Array.from({ length: 500 }, (_, i) => i + 100)).mediaIds;
  assert.equal(bulk.length, 503); // 已有 [3,5,8] + 新增 500 个 100..599
  assert.ok(bulk.includes(100) && bulk.includes(599));

  // applyFollowOps：内部合并去重，一次事务只 bump 一次
  const beforeOps = a.listFollows().revision;
  const applied = a.applyFollowOps([
    { mediaId: 3, followed: false },
    { mediaId: 3, followed: true },
    { mediaId: 5, followed: false },
  ]);
  assert.equal(applied.mediaIds.includes(3), true);
  assert.equal(applied.mediaIds.includes(5), false);
  assert.equal(applied.revision, beforeOps + 1);

  // 全是无变化操作时 revision 不变
  const beforeNoop = a.listFollows().revision;
  assert.equal(a.applyFollowOps([{ mediaId: 3, followed: true }]).revision, beforeNoop);

  assert.throws(() => a.applyFollowOps([]), TypeError);
  assert.throws(() => a.applyFollowOps([{ mediaId: -1, followed: true }]), TypeError);
  assert.throws(() => a.applyFollowOps([{ mediaId: 1, followed: 'true' }]), TypeError);
  assert.throws(
    () => a.applyFollowOps(Array.from({ length: 101 }, (_, i) => ({ mediaId: i + 1, followed: true }))),
    TypeError,
  );

  // 跨实例共享同一 follows_state
  assert.deepEqual(b.listFollows().mediaIds, applied.mediaIds);
  assert.equal(b.listFollows().revision, a.listFollows().revision);
});
