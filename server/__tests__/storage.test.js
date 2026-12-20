/**
 * server/lib/storage.js 离线单测：原子持久化、损坏隔离、跨进程锁与临时文件清理。
 * 全部在系统临时目录创建独立 dataDir，并在测试结束清理；不接触真实用户数据目录。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { createStorage } from '../lib/storage.js';
import { RefreshError } from '../lib/errors.js';
import { makeScheduleDoc } from '../../test/fixtures/schedule-fixtures.js';

const T0 = Date.parse('2026-12-19T19:00:00+08:00'); // 北京时间 2026-12-19 19:00:00

function makeTempDataDir(t, prefix = 'hoso-storage-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeLogger() {
  const entries = [];
  const push = (level) => (event, fields) => {
    entries.push({ level, event, fields });
  };
  return { entries, info: push('info'), warn: push('warn'), error: push('error') };
}

function listTmpFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => name.includes('.tmp-'));
}

const CORRUPT_NAME_RE = /^schedule\.corrupt-\d{8}-\d{6}\.json$/;

test('paths 完整且 corruptPath 用北京时间 yyyyMMdd-HHmmss；ensureDirs 创建 data/cache/logs', async (t) => {
  const dataDir = makeTempDataDir(t);
  const storage = createStorage({ dataDir, now: () => T0 });

  assert.equal(storage.paths.dataDir, dataDir);
  assert.equal(storage.paths.data, path.join(dataDir, 'data'));
  assert.equal(storage.paths.cache, path.join(dataDir, 'cache'));
  assert.equal(storage.paths.logs, path.join(dataDir, 'logs'));
  assert.equal(storage.paths.schedule, path.join(dataDir, 'data', 'schedule.json'));
  assert.equal(storage.paths.status, path.join(dataDir, 'data', 'status.json'));
  assert.equal(storage.paths.lock, path.join(dataDir, 'data', 'refresh.lock'));

  // UTC 11:00 = 北京时间 19:00；文件名使用北京时间
  assert.equal(
    storage.paths.corruptPath(Date.parse('2026-12-19T11:00:00Z')),
    path.join(dataDir, 'data', 'schedule.corrupt-20261219-190000.json'),
  );
  assert.match(path.basename(storage.paths.corruptPath(T0)), CORRUPT_NAME_RE);
  // 跨日：UTC 2026-12-20T16:30:05Z = 北京时间 2026-12-21 00:30:05
  assert.equal(
    path.basename(storage.paths.corruptPath(Date.parse('2026-12-20T16:30:05Z'))),
    'schedule.corrupt-20261221-003005.json',
  );

  assert.equal(fs.existsSync(storage.paths.data), false);
  await storage.ensureDirs();
  for (const dir of [storage.paths.data, storage.paths.cache, storage.paths.logs]) {
    assert.equal(fs.statSync(dir).isDirectory(), true, `${dir} 应为目录`);
  }
  // 幂等
  await storage.ensureDirs();
});

test('损坏 JSON/schema 不符/不变量失败都改名隔离并返回 corrupt，不把部分数据交给调用方', async (t) => {
  const cases = [
    {
      label: '损坏 JSON',
      makeContent: () => '{"schemaVersion":1,"meta":',
      reasonPattern: /JSON/,
    },
    {
      label: 'schema 不符',
      makeContent: () => {
        const doc = makeScheduleDoc();
        delete doc.meta.weekDays;
        return JSON.stringify(doc);
      },
      reasonPattern: /契约/,
    },
    {
      label: '不变量失败',
      makeContent: () => {
        const doc = makeScheduleDoc();
        doc.meta.weekTotal += 1;
        return JSON.stringify(doc);
      },
      reasonPattern: /不变量/,
    },
  ];

  for (const { label, makeContent, reasonPattern } of cases) {
    const dataDir = makeTempDataDir(t, 'hoso-corrupt-');
    const logger = makeLogger();
    const storage = createStorage({ dataDir, now: () => T0, logger });
    await storage.ensureDirs();

    const content = makeContent();
    fs.writeFileSync(storage.paths.schedule, content, 'utf8');
    const original = fs.readFileSync(storage.paths.schedule);

    const result = await storage.loadCache();

    assert.equal(result.state, 'corrupt', `${label}: state 应为 corrupt`);
    assert.equal(typeof result.reason, 'string', `${label}: 应带 reason`);
    assert.match(result.reason, reasonPattern, `${label}: reason 应说明失败环节`);
    assert.equal(result.doc, undefined, `${label}: 不得把部分数据交给调用方`);
    assert.deepEqual(Object.keys(result).sort(), ['quarantined', 'reason', 'state']);

    // 原文件改名为 schedule.corrupt-<yyyyMMdd-HHmmss>.json，内容逐字节保留，原路径不留文件
    assert.equal(fs.existsSync(storage.paths.schedule), false, `${label}: 原文件应已移走`);
    assert.equal(typeof result.quarantined, 'string', `${label}: 应返回隔离路径`);
    assert.match(path.basename(result.quarantined), CORRUPT_NAME_RE, `${label}: 隔离文件名`);
    assert.equal(result.quarantined, storage.paths.corruptPath(T0));
    assert.equal(path.dirname(result.quarantined), storage.paths.data);
    assert.equal(Buffer.compare(fs.readFileSync(result.quarantined), original), 0, `${label}: 隔离文件字节不变`);

    // 记录 cache_corrupt 日志
    assert.ok(
      logger.entries.some((entry) => entry.event === 'cache_corrupt' && entry.level === 'warn'),
      `${label}: 应记录 cache_corrupt 告警`,
    );

    // 再次 load：隔离后视为无缓存
    const second = await storage.loadCache();
    assert.deepEqual(second, { state: 'missing' }, `${label}: 二次 load 应为 missing`);
  }
});

test('loadCache：文件不存在为 missing；合法文档为 ok 且内容一致', async (t) => {
  const dataDir = makeTempDataDir(t);
  const storage = createStorage({ dataDir, now: () => T0 });
  await storage.ensureDirs();

  assert.deepEqual(await storage.loadCache(), { state: 'missing' });

  const doc = makeScheduleDoc();
  fs.writeFileSync(storage.paths.schedule, JSON.stringify(doc), 'utf8');
  const loaded = await storage.loadCache();
  assert.equal(loaded.state, 'ok');
  assert.deepEqual(loaded.doc, doc);
});

test('隔离改名失败只记日志并仍返回 corrupt, quarantined=null，原文件保留', async (t) => {
  const dataDir = makeTempDataDir(t);
  const logger = makeLogger();
  const real = fs.promises;
  const failingRenameFs = {
    ...real,
    async rename() {
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    },
  };
  const storage = createStorage({
    dataDir,
    now: () => T0,
    logger,
    fsImpl: failingRenameFs,
    retryDelays: [],
    sleepImpl: async () => {},
  });
  await storage.ensureDirs();
  fs.writeFileSync(storage.paths.schedule, '{oops', 'utf8');

  const result = await storage.loadCache();
  assert.equal(result.state, 'corrupt');
  assert.equal(result.quarantined, null);
  assert.equal(typeof result.reason, 'string');
  assert.equal(result.doc, undefined);
  // 不删除原文件
  assert.equal(fs.readFileSync(storage.paths.schedule, 'utf8'), '{oops');
});

test('saveSchedule 原子写且旧文件在 rename 全失败时保留；无残留 tmp', async (t) => {
  const dataDir = makeTempDataDir(t);
  const storage = createStorage({ dataDir, now: () => T0 });
  await storage.ensureDirs();

  const docA = makeScheduleDoc({ name: 'ready' });
  const docB = makeScheduleDoc({ name: 'stale' });
  await storage.saveSchedule(docA);

  const originalBytes = fs.readFileSync(storage.paths.schedule);
  assert.deepEqual(JSON.parse(originalBytes.toString('utf8')), docA);
  assert.deepEqual(listTmpFiles(storage.paths.data), []);

  // 注入 rename 全失败（模拟 Windows 上文件被占用）：重试耗尽后抛 cache_io，旧字节不变
  const real = fs.promises;
  let renameCalls = 0;
  const failingRenameFs = {
    ...real,
    async rename() {
      renameCalls += 1;
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    },
  };
  const failingStorage = createStorage({
    dataDir,
    now: () => T0,
    fsImpl: failingRenameFs,
    retryDelays: [5, 5, 5],
    sleepImpl: async () => {},
  });

  await assert.rejects(failingStorage.saveSchedule(docB), (err) => {
    assert.ok(err instanceof RefreshError);
    assert.equal(err.code, 'cache_io');
    return true;
  });

  assert.equal(renameCalls, 4, '默认 3 次重试 + 首次共 4 次 rename');
  assert.equal(Buffer.compare(fs.readFileSync(storage.paths.schedule), originalBytes), 0, '旧文件字节必须保留');
  assert.deepEqual(listTmpFiles(storage.paths.data), [], '失败后不得残留临时文件');

  // 旧缓存仍可正常加载
  const loaded = await storage.loadCache();
  assert.equal(loaded.state, 'ok');
  assert.deepEqual(loaded.doc, docA);

  // 正常 saveSchedule 覆盖为 docB
  await storage.saveSchedule(docB);
  assert.deepEqual(JSON.parse(fs.readFileSync(storage.paths.schedule, 'utf8')), docB);
  assert.deepEqual(listTmpFiles(storage.paths.data), []);
});

test('saveStatus/loadStatus：原子写、缺失为 null、损坏为 null 并记日志', async (t) => {
  const dataDir = makeTempDataDir(t);
  const logger = makeLogger();
  const storage = createStorage({ dataDir, now: () => T0, logger });
  await storage.ensureDirs();

  assert.equal(storage.loadStatus(), null);

  const status = {
    schemaVersion: 1,
    lastAttemptAt: new Date(T0).toISOString(),
    lastOk: false,
    lastError: { code: 'timeout', message: '数据源响应超时，已保留上次缓存。' },
    lastSuccessAt: null,
    trigger: 'manual',
    runId: 'run-1',
    durationMs: 1234,
    attempts: 0,
    targetKey: null,
    nextAttemptAt: null,
  };
  await storage.saveStatus(status);
  assert.deepEqual(JSON.parse(fs.readFileSync(storage.paths.status, 'utf8')), status);
  assert.deepEqual(storage.loadStatus(), status);
  assert.deepEqual(listTmpFiles(storage.paths.data), []);

  // 损坏的 status 不致命：返回 null 并记日志，不删除也不隔离
  fs.writeFileSync(storage.paths.status, 'not-json', 'utf8');
  assert.equal(storage.loadStatus(), null);
  assert.ok(logger.entries.some((entry) => entry.event === 'status_corrupt'));
  assert.equal(fs.readFileSync(storage.paths.status, 'utf8'), 'not-json');

  // 不支持的 schemaVersion 同样按无状态处理（返回 null）
  fs.writeFileSync(storage.paths.status, JSON.stringify({ ...status, schemaVersion: 2 }), 'utf8');
  assert.equal(storage.loadStatus(), null);

  // 字段缺失/类型错误的 status 被规范为安全默认值（不让脏数据进入运行期）
  fs.writeFileSync(
    storage.paths.status,
    JSON.stringify({ schemaVersion: 1, attempts: -3, lastOk: 'yes', lastError: 'oops' }),
    'utf8',
  );
  assert.deepEqual(storage.loadStatus(), {
    schemaVersion: 1,
    lastAttemptAt: null,
    lastOk: null,
    lastError: null,
    lastSuccessAt: null,
    trigger: null,
    runId: null,
    durationMs: null,
    attempts: 0,
    targetKey: null,
    nextAttemptAt: null,
  });
});

test('跨进程锁：wx 互斥；同 runId 才可释放；>120s 或死 pid 可抢占；2s 超时 lock_busy', async (t) => {
  const dataDir = makeTempDataDir(t, 'hoso-lock-');
  const storage = createStorage({ dataDir, now: () => T0 });
  await storage.ensureDirs();
  assert.equal(storage.readLock(), null);

  // 1) 首次获取成功；锁文件内容固定 {pid, createdAt, runId}
  const lockA = await storage.acquireLock({ runId: 'run-a', nowMs: T0 });
  assert.equal(typeof lockA.release, 'function');
  const raw = JSON.parse(fs.readFileSync(storage.paths.lock, 'utf8'));
  assert.deepEqual(raw, {
    pid: process.pid,
    createdAt: new Date(T0).toISOString(),
    runId: 'run-a',
  });
  assert.deepEqual(storage.readLock(), raw);

  // 2) 另一个 runId：等待约 2s 后抛 RefreshError('lock_busy')，原锁不被破坏
  const startedAt = Date.now();
  await assert.rejects(storage.acquireLock({ runId: 'run-b', nowMs: T0 }), (err) => {
    assert.ok(err instanceof RefreshError);
    assert.equal(err.code, 'lock_busy');
    return true;
  });
  const waitedMs = Date.now() - startedAt;
  assert.ok(waitedMs >= 1900, `默认 waitMs=2000 应等待约 2s，实际 ${waitedMs}ms`);
  assert.ok(waitedMs < 4000, `等待不应远超 2s，实际 ${waitedMs}ms`);
  assert.equal(storage.readLock().runId, 'run-a', '等待者不得删除他人的有效锁');

  // 3) 只有 runId 相同的释放者才能删除锁：若锁已被他人改写成别的 runId，旧 release 不得误删
  fs.writeFileSync(
    storage.paths.lock,
    JSON.stringify({ pid: process.pid, createdAt: new Date(T0).toISOString(), runId: 'run-x' }),
    'utf8',
  );
  await lockA.release();
  assert.equal(storage.readLock()?.runId, 'run-x', 'runId 不同的 release 不得删除锁');

  // 4) 超过 120 秒的陈旧锁可立即抢占（而不是等 2s）
  const staleNow = T0 + 120_001;
  const preemptStart = Date.now();
  const lockB = await storage.acquireLock({ runId: 'run-b', nowMs: staleNow });
  const preemptMs = Date.now() - preemptStart;
  assert.ok(preemptMs < 1000, `陈旧锁应立即抢占，实际耗时 ${preemptMs}ms`);
  assert.deepEqual(storage.readLock(), {
    pid: process.pid,
    createdAt: new Date(staleNow).toISOString(),
    runId: 'run-b',
  });

  // 同 runId 正常释放；重复释放幂等
  await lockB.release();
  assert.equal(fs.existsSync(storage.paths.lock), false);
  assert.equal(storage.readLock(), null);
  await lockB.release();
  assert.equal(fs.existsSync(storage.paths.lock), false);

  // 5) 死 pid 的锁（即使创建时间很近）可立即抢占
  const dead = spawnSync(process.execPath, ['-e', '']);
  assert.equal(dead.status, 0);
  fs.writeFileSync(
    storage.paths.lock,
    JSON.stringify({ pid: dead.pid, createdAt: new Date(T0).toISOString(), runId: 'run-dead' }),
    'utf8',
  );
  const deadStart = Date.now();
  const lockC = await storage.acquireLock({ runId: 'run-c', nowMs: T0 });
  assert.ok(Date.now() - deadStart < 1000, '死 pid 的锁应立即抢占');
  assert.equal(storage.readLock().runId, 'run-c');
  await lockC.release();
  assert.equal(fs.existsSync(storage.paths.lock), false);
});

test('锁文件损坏/不可解析且 mtime 超过宽限期时视为陈旧锁并抢占', async (t) => {
  const dataDir = makeTempDataDir(t, 'hoso-lock-');
  const storage = createStorage({ dataDir, now: () => T0 });
  await storage.ensureDirs();
  fs.writeFileSync(storage.paths.lock, 'garbage', 'utf8');
  // 宽限期（2s）之前不得抢占；把 mtime 推到宽限期之外模拟崩溃残留
  const expired = new Date(Date.now() - 5000);
  fs.utimesSync(storage.paths.lock, expired, expired);
  assert.equal(storage.readLock(), null);

  const startedAt = Date.now();
  const lock = await storage.acquireLock({ runId: 'run-g', nowMs: T0 });
  assert.ok(Date.now() - startedAt < 1000, '超过宽限期的损坏锁应被立即抢占');
  assert.equal(storage.readLock().runId, 'run-g');
  await lock.release();
  assert.equal(storage.readLock(), null);
});

test('空/半写锁在 2s 宽限期内不得抢占（open→write 窗口防误删活锁）；mtime 过期后才可抢占', async (t) => {
  const dataDir = makeTempDataDir(t, 'hoso-lock-');
  const storage = createStorage({ dataDir, now: () => T0 });
  await storage.ensureDirs();

  // 1) 模拟另一进程刚 open('wx') 尚未 write：空文件、mtime 新鲜 → 不得抢占，等待至超时 lock_busy
  fs.writeFileSync(storage.paths.lock, '', 'utf8');
  const freshStart = Date.now();
  await assert.rejects(storage.acquireLock({ runId: 'run-wait', nowMs: T0, waitMs: 320 }), (err) => {
    assert.ok(err instanceof RefreshError);
    assert.equal(err.code, 'lock_busy');
    return true;
  });
  const waitedMs = Date.now() - freshStart;
  assert.ok(waitedMs >= 280, `应等待到 waitMs 超时而不是立即抢占，实际 ${waitedMs}ms`);
  assert.equal(fs.existsSync(storage.paths.lock), true, '不得删除宽限期内的空锁');
  assert.equal(fs.readFileSync(storage.paths.lock, 'utf8'), '', '活锁内容保持原样（未被误删/改写）');

  // 2) 半写 JSON（mtime 新鲜）同样不得抢占
  fs.writeFileSync(storage.paths.lock, '{"pid":12', 'utf8');
  await assert.rejects(
    storage.acquireLock({ runId: 'run-wait-2', nowMs: T0, waitMs: 160 }),
    (err) => err instanceof RefreshError && err.code === 'lock_busy',
  );
  assert.equal(fs.readFileSync(storage.paths.lock, 'utf8'), '{"pid":12', '半写锁不得被误删');

  // 3) 空锁 mtime 超过宽限期（2s）→ 视为崩溃残留，可立即抢占
  const expired = new Date(Date.now() - 3000);
  fs.writeFileSync(storage.paths.lock, '', 'utf8');
  fs.utimesSync(storage.paths.lock, expired, expired);
  const preemptStart = Date.now();
  const lock = await storage.acquireLock({ runId: 'run-take', nowMs: T0 });
  assert.ok(Date.now() - preemptStart < 1000, '宽限期外的空锁应立即抢占');
  assert.equal(storage.readLock().runId, 'run-take');
  await lock.release();
  assert.equal(fs.existsSync(storage.paths.lock), false);

  // 4) 半写 JSON 且 mtime 过期 → 同样可抢占
  fs.writeFileSync(storage.paths.lock, '{"pid":12', 'utf8');
  fs.utimesSync(storage.paths.lock, expired, expired);
  const lock2 = await storage.acquireLock({ runId: 'run-take-2', nowMs: T0, waitMs: 160 });
  assert.equal(storage.readLock().runId, 'run-take-2');
  await lock2.release();
  assert.equal(fs.existsSync(storage.paths.lock), false);
});

test('陈旧锁抢占 unlink 持续 EPERM 时循环有界、按 waitLimit 抛 lock_busy', async (t) => {
  const dataDir = makeTempDataDir(t, 'hoso-lock-eperm-');
  await fs.promises.mkdir(path.join(dataDir, 'data'), { recursive: true });
  // 真实文件：合法但已超过 120s 的陈旧锁，readLockState/isLockStale 走真实路径
  const lockPath = path.join(dataDir, 'data', 'refresh.lock');
  fs.writeFileSync(
    lockPath,
    JSON.stringify({ pid: process.pid, createdAt: new Date(T0 - 200_000).toISOString(), runId: 'run-held' }),
    'utf8',
  );

  let unlinkCalls = 0;
  let openCalls = 0;
  let sleepCalls = 0;
  const fsImpl = {
    ...fs.promises,
    open: async (...args) => {
      openCalls += 1;
      return fs.promises.open(...args);
    },
    unlink: async () => {
      unlinkCalls += 1;
      const error = new Error('EPERM: 锁文件被另一个进程占用');
      error.code = 'EPERM';
      throw error;
    },
  };
  const logger = makeLogger();
  const storage = createStorage({
    dataDir,
    now: () => T0,
    fsImpl,
    logger,
    sleepImpl: (ms) => {
      sleepCalls += 1;
      return new Promise((resolve) => setTimeout(resolve, ms));
    },
  });

  const waitMs = 400;
  const startedAt = Date.now();
  await assert.rejects(storage.acquireLock({ runId: 'run-eperm', nowMs: T0, waitMs }), (err) => {
    assert.ok(err instanceof RefreshError);
    assert.equal(err.code, 'lock_busy');
    return true;
  });
  const elapsedMs = Date.now() - startedAt;

  // 错误必须在 waitLimit 附近抛出，而不是无限循环或依赖 watchdog 重启
  assert.ok(elapsedMs >= waitMs - 40, `应等待到 waitMs 才抛 lock_busy，实际 ${elapsedMs}ms`);
  assert.ok(elapsedMs < waitMs + 1000, `不得超过等待预算太多，实际 ${elapsedMs}ms`);
  // 每轮最多一次 open/unlink/sleep：循环次数受 LOCK_POLL_MS(100ms) 与 waitLimit 约束
  const maxLoops = Math.ceil(waitMs / 100) + 2;
  assert.ok(unlinkCalls > 0, '必须真的尝试抢占过陈旧锁');
  assert.ok(unlinkCalls <= maxLoops, `抢占循环必须有界（≤${maxLoops}），实际 ${unlinkCalls}`);
  assert.ok(openCalls <= maxLoops, `wx 尝试必须有界（≤${maxLoops}），实际 ${openCalls}`);
  assert.ok(sleepCalls <= maxLoops, `每轮必须有 sleep 且有界（≤${maxLoops}），实际 ${sleepCalls}`);
  assert.equal(sleepCalls, unlinkCalls, '每次抢占失败后都必须 sleep 而不是紧循环');
  assert.equal(logger.entries.filter((entry) => entry.event === 'lock_preempt_failed').length, unlinkCalls);
  // 被占用且无法删除的锁文件必须原样保留
  assert.equal(fs.readFileSync(lockPath, 'utf8'), JSON.stringify({ pid: process.pid, createdAt: new Date(T0 - 200_000).toISOString(), runId: 'run-held' }));
});

test('cleanStaleTemps 只清理 data/cache 中超过 10 分钟的 *.tmp-*，新 tmp 与非 tmp 保留', async (t) => {
  const dataDir = makeTempDataDir(t, 'hoso-temps-');
  const storage = createStorage({ dataDir, now: () => T0 });
  await storage.ensureDirs();

  const oldDate = new Date(Date.now() - 11 * 60 * 1000);
  // “新”文件设为 2 秒前：远小于 10 分钟阈值，又明确老于 maxAgeMs=0，避免同毫秒竞态
  const freshDate = new Date(Date.now() - 2000);

  const files = {
    // 应删除：data 与 cache 中名称含 .tmp- 且超过 10 分钟
    oldDataTmp: { path: path.join(storage.paths.data, '.tmp-schedule.json-111-222-abc'), old: true },
    oldDataTmpMid: { path: path.join(storage.paths.data, 'refresh.lock.tmp-333'), old: true },
    oldCacheTmp: {
      path: path.join(storage.paths.cache, '.tmp-bangumi-data-0.3.241.json-444'),
      old: true,
    },
    // 应保留：新的 tmp
    freshDataTmp: { path: path.join(storage.paths.data, '.tmp-schedule.json-555'), old: false },
    freshCacheTmp: { path: path.join(storage.paths.cache, '.tmp-bangumi.meta-666'), old: false },
    // 应保留：旧的普通文件（不含 .tmp-）
    oldSchedule: { path: storage.paths.schedule, old: true },
    oldCacheMeta: { path: path.join(storage.paths.cache, 'bangumi-data.meta.json'), old: true },
    // 应保留：logs 不在清理范围
    oldLogTmp: { path: path.join(storage.paths.logs, '.tmp-server.log-old'), old: true },
  };

  for (const { path: filePath, old } of Object.values(files)) {
    fs.writeFileSync(filePath, 'x', 'utf8');
    const when = old ? oldDate : freshDate;
    fs.utimesSync(filePath, when, when);
  }

  // 锁文件不含 .tmp-，永远不清理
  fs.writeFileSync(path.join(storage.paths.data, 'refresh.lock'), '{}', 'utf8');
  fs.utimesSync(path.join(storage.paths.data, 'refresh.lock'), oldDate, oldDate);

  const removed = await storage.cleanStaleTemps();

  assert.equal(fs.existsSync(files.oldDataTmp.path), false);
  assert.equal(fs.existsSync(files.oldDataTmpMid.path), false);
  assert.equal(fs.existsSync(files.oldCacheTmp.path), false);
  assert.equal(fs.existsSync(files.freshDataTmp.path), true, '新 tmp 保留');
  assert.equal(fs.existsSync(files.freshCacheTmp.path), true, '新 tmp 保留');
  assert.equal(fs.existsSync(files.oldSchedule.path), true, '非 tmp 文件不得清理');
  assert.equal(fs.existsSync(files.oldCacheMeta.path), true, '非 tmp 文件不得清理');
  assert.equal(fs.existsSync(files.oldLogTmp.path), true, 'logs 目录不在清理范围');
  assert.equal(fs.existsSync(path.join(storage.paths.data, 'refresh.lock')), true, '锁文件不得清理');

  assert.ok(Array.isArray(removed), '返回被清理的文件路径数组');
  assert.equal(removed.length, 3);
  assert.deepEqual(
    removed.map((p) => path.basename(p)).sort(),
    ['.tmp-bangumi-data-0.3.241.json-444', '.tmp-schedule.json-111-222-abc', 'refresh.lock.tmp-333'].sort(),
  );

  // 自定义 maxAgeMs：刚写入的 tmp 在 maxAgeMs=0 时也被清理（age > 0 或 >= 0 均可）
  const removedCustom = await storage.cleanStaleTemps(0);
  assert.equal(removedCustom.includes(files.freshDataTmp.path), true);
  assert.equal(removedCustom.includes(files.freshCacheTmp.path), true);
  assert.equal(fs.existsSync(files.freshDataTmp.path), false);
  assert.equal(fs.existsSync(files.freshCacheTmp.path), false);
});

test('cleanStaleTemps 在目录不存在时不抛错', async (t) => {
  const dataDir = makeTempDataDir(t, 'hoso-temps-');
  const storage = createStorage({ dataDir, now: () => T0 });
  const removed = await storage.cleanStaleTemps();
  assert.deepEqual(removed, []);
});
