/**
 * server/refresh.js 离线单测：单飞刷新、手动 10 秒冷却、自动退避状态、缓存不覆盖原则、
 * 202/503/200 快照与 health 字段。
 *
 * 全部依赖注入：假时钟、临时 dataDir、队列化 fetchSchedule；不访问网络、不触碰真实用户数据目录。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createRefreshManager } from '../refresh.js';
import { createStorage } from '../lib/storage.js';
import { RefreshError } from '../lib/errors.js';
import { createRefreshBudget } from '../lib/fetch-json.js';
import { getAutoBackoffAt, getNextRefreshAt, getWeekStartDate } from '../../shared/time.js';
import { makeScheduleDoc } from '../../test/fixtures/schedule-fixtures.js';

const T0 = Date.parse('2026-12-19T19:00:00+08:00'); // 北京时间 2026-12-19 19:00:00（周六，周 2026-12-14）

function makeTempDataDir(t, prefix = 'hoso-refresh-') {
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

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitFor(predicate, { timeoutMs = 3000, label = '条件' } = {}) {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error(`waitFor 超时：${label}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** 可切换 rename 失败目标 + 记录 rename 目标的 fs.promises 包装（其余方法真实）。 */
function createToggleFs() {
  const real = fs.promises;
  const state = { failRenameFor: null, renamedTo: [] };
  const fsImpl = {
    ...real,
    async rename(from, to) {
      state.renamedTo.push(to);
      if (state.failRenameFor && to === state.failRenameFor) {
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      }
      return real.rename(from, to);
    },
  };
  return { fsImpl, state };
}

function makeManagerEnv(t, overrides = {}) {
  const dataDir = overrides.dataDir ?? makeTempDataDir(t);
  const clock = { now: overrides.startMs ?? T0 };
  const now = () => clock.now;
  const logger = overrides.logger ?? makeLogger();
  const baseStorage = createStorage({ dataDir, now, logger, ...(overrides.storageOptions ?? {}) });
  const storage = overrides.wrapStorage ? overrides.wrapStorage(baseStorage) : baseStorage;
  const startedAtMs = overrides.startedAtMs ?? clock.now - 5000;
  const serviceInfo = {
    version: '0.1.0',
    pid: process.pid,
    port: 8787,
    host: '127.0.0.1',
    dataDir,
    startedAtMs,
    ...(overrides.serviceInfo ?? {}),
  };
  const config = 'config' in overrides ? overrides.config : { authRequired: false };
  const calls = [];
  const fetchQueue = [];
  const fetchSchedule =
    overrides.fetchSchedule ??
    (async (args) => {
      calls.push(args);
      const handler = fetchQueue.shift();
      if (!handler) throw new Error('测试未提供 fetchSchedule 实现');
      return handler(args);
    });
  const runIds = [];
  const idFactory = () => {
    const id = `run-${runIds.length + 1}`;
    runIds.push(id);
    return id;
  };
  const budgetCalls = [];
  const newBudget =
    overrides.newBudget ??
    ((limitMs, nowFn) => {
      budgetCalls.push({ limitMs, nowFn });
      return createRefreshBudget(limitMs, nowFn);
    });
  const manager = createRefreshManager({
    storage,
    fetchSchedule,
    logger,
    config,
    serviceInfo,
    now,
    idFactory,
    newBudget,
    clockSkewWarnMs: overrides.clockSkewWarnMs,
  });
  return {
    manager,
    storage: baseStorage,
    logger,
    clock,
    calls,
    fetchQueue,
    serviceInfo,
    config,
    dataDir,
    runIds,
    budgetCalls,
  };
}

const successHandler = (doc) => async () => ({ doc: structuredClone(doc), clockSkewMs: 0 });
const failureHandler = (error) => async () => {
  throw error;
};

test('5 个并发 manual refresh 共享单飞，只调用一次 fetchSchedule，完成后开始 10s 冷却', async (t) => {
  const env = makeManagerEnv(t);
  await env.manager.init();
  // 无缓存、无刷新、无失败状态 → 503 no_cache
  assert.deepEqual(env.manager.getSnapshot(T0), {
    status: 503,
    body: { error: { code: 'no_cache', message: '数据尚未就绪，请稍后重试。', runId: null } },
  });

  const gate = deferred();
  const DONE = T0 + 700; // 抓取完成时刻晚于开始时刻，用于验证 generatedAt 用完成时刻重写
  const doc = makeScheduleDoc({ name: 'ready' });
  env.fetchQueue.push(async () => {
    await gate.promise;
    return { doc: structuredClone(doc), clockSkewMs: 0 };
  });

  const promises = [];
  for (let i = 0; i < 5; i += 1) {
    promises.push(env.manager.refresh({ trigger: 'manual', nowMs: T0 }));
  }
  // 新刷新在同步阶段就进入 in-flight，紧接着的 getSnapshot 立即看到 refreshing=true / 202 preparing
  assert.equal(env.manager.isRefreshing(), true);
  const mid = env.manager.getSnapshot(T0);
  assert.equal(mid.status, 202);
  assert.equal(mid.body.status, 'preparing');
  assert.equal(mid.body.runId, 'run-1');
  assert.equal(mid.body.serverNow, new Date(T0).toISOString());
  assert.equal(typeof mid.body.message, 'string');
  assert.ok(mid.body.message.length > 0);
  assert.deepEqual(Object.keys(mid.body).sort(), ['message', 'runId', 'serverNow', 'status']);

  await waitFor(() => env.calls.length === 1, { label: 'fetchSchedule 被调用' });
  assert.equal(env.calls.length, 1, '5 个并发请求只允许 1 次 fetchSchedule');
  assert.equal(env.runIds.length, 1, '并发的 5 个请求共享同一个 runId');

  env.clock.now = DONE;
  gate.resolve();

  const results = await Promise.all(promises);
  assert.equal(env.calls.length, 1);
  assert.equal(env.manager.isRefreshing(), false);

  // 5 个调用者拿到同一份成功响应体；手动冷却即为 10
  for (const body of results) {
    assert.deepEqual(body, results[0]);
    assert.equal(body.serverNow, new Date(DONE).toISOString());
    assert.equal(body.meta.manualCooldownSec, 10);
    assert.equal(body.meta.manualRefreshAvailableAt, new Date(DONE + 10_000).toISOString());
    assert.equal(body.meta.refreshing, false);
    assert.equal(body.meta.isStale, false);
    assert.equal(body.meta.authRequired, false);
    assert.equal(body.meta.lastError, null);
    assert.equal(body.meta.lastAttemptAt, new Date(T0).toISOString());
    assert.equal(body.meta.nextRefreshAt, new Date(getNextRefreshAt(DONE)).toISOString());
    assert.equal(body.meta.generatedAt, new Date(DONE).toISOString());
    assert.equal(body.meta.weekStartDate, '2026-12-14');
    assert.equal(body.items.length, doc.items.length);
    assert.equal(body.schemaVersion, undefined, '响应信封不含 schemaVersion');
  }

  // fetchSchedule 入参：week/nowMs/budget/runId
  const args = env.calls[0];
  assert.equal(args.week.weekStartDate, '2026-12-14');
  assert.equal(args.week.weekStartMs, Date.parse('2026-12-14T00:00:00+08:00'));
  assert.equal(args.nowMs, T0);
  assert.equal(args.runId, 'run-1');
  assert.equal(args.budget.limitMs, 55_000);
  assert.equal(args.budget.deadline, T0 + 55_000);
  assert.equal(env.budgetCalls.length, 1);
  assert.equal(env.budgetCalls[0].limitMs, 55_000);
  assert.equal(typeof env.budgetCalls[0].nowFn, 'function');

  // 落盘：generatedAt/nextRefreshAt 用完成时刻重写；存储文档不含运行期字段
  const saved = JSON.parse(fs.readFileSync(env.storage.paths.schedule, 'utf8'));
  assert.equal(saved.meta.generatedAt, new Date(DONE).toISOString());
  assert.equal(saved.meta.nextRefreshAt, new Date(getNextRefreshAt(DONE)).toISOString());
  assert.equal('isStale' in saved.meta, false);
  assert.equal('refreshing' in saved.meta, false);
  assert.equal('lastError' in saved.meta, false);
  const loaded = await env.storage.loadCache();
  assert.equal(loaded.state, 'ok');

  // 立即第 6 次 manual → cooldown + retryAfterSec=10，不再触发 fetchSchedule
  await assert.rejects(env.manager.refresh({ trigger: 'manual', nowMs: DONE }), (err) => {
    assert.ok(err instanceof RefreshError);
    assert.equal(err.code, 'cooldown');
    assert.equal(err.message, '操作太频繁，请稍后再试。');
    assert.equal(err.retryAfterSec, 10);
    return true;
  });
  assert.equal(env.calls.length, 1);

  // 冷却剩余按当前时刻重算：DONE+4s → 6 秒；manualRefreshAvailableAt 为精确可用时刻
  const cooling = env.manager.getSnapshot(DONE + 4000);
  assert.equal(cooling.status, 200);
  assert.equal(cooling.body.meta.manualCooldownSec, 6);
  assert.equal(cooling.body.meta.manualRefreshAvailableAt, new Date(DONE + 10_000).toISOString());
  assert.equal(cooling.body.meta.refreshing, false);
  await assert.rejects(env.manager.refresh({ trigger: 'manual', nowMs: DONE + 4000 }), (err) => {
    assert.equal(err.code, 'cooldown');
    assert.equal(err.retryAfterSec, 6);
    return true;
  });
  assert.equal(env.calls.length, 1);

  // 冷却结束后可再次手动刷新
  env.clock.now = DONE + 10_000;
  env.fetchQueue.push(successHandler(doc));
  const second = await env.manager.refresh({ trigger: 'manual', nowMs: DONE + 10_000 });
  assert.equal(env.calls.length, 2);
  assert.equal(second.meta.manualCooldownSec, 10);
  assert.equal(second.serverNow, new Date(DONE + 10_000).toISOString());
});

test('手动失败也冷却；自动触发绕过手动冷却但受单飞约束', async (t) => {
  const env = makeManagerEnv(t);
  await env.manager.init();

  // 第 1 次手动失败 → 照样开始 10s 冷却
  env.fetchQueue.push(failureHandler(new RefreshError('rate_limited')));
  const firstError = await env.manager.refresh({ trigger: 'manual', nowMs: T0 }).then(
    () => null,
    (err) => err,
  );
  assert.ok(firstError instanceof RefreshError);
  assert.equal(firstError.code, 'rate_limited');
  assert.equal(firstError.runId, 'run-1');
  assert.equal(firstError.attemptedAt, new Date(T0).toISOString());
  assert.equal(firstError.message, '数据源限流，请稍后再试。');
  // 失败后无缓存且最近失败 → 503
  assert.equal(env.manager.getSnapshot(T0).status, 503);

  // 立即 manual → 429 等价 cooldown，冷却 10 秒
  await assert.rejects(env.manager.refresh({ trigger: 'manual', nowMs: T0 }), (err) => {
    assert.equal(err.code, 'cooldown');
    assert.equal(err.retryAfterSec, 10);
    return true;
  });
  assert.equal(env.calls.length, 1);
  assert.deepEqual(env.runIds, ['run-1'], '被冷却拒绝的请求不产生新的 runId');

  // 自动触发绕过手动冷却：T0+10s 开始，抓取挂起
  const startAuto = T0 + 10_000;
  env.clock.now = startAuto;
  const gate = deferred();
  const docReady = makeScheduleDoc({ name: 'ready' });
  env.fetchQueue.push(async () => {
    await gate.promise;
    return { doc: structuredClone(docReady), clockSkewMs: 0 };
  });
  const autoPromise = env.manager.refresh({
    trigger: 'schedule',
    nowMs: startAuto,
    attempt: 1,
    targetKey: `${getWeekStartDate(startAuto)}|week-switch`,
  });
  await waitFor(() => env.calls.length === 2, { label: '自动刷新开始抓取' });

  // 自动进行中：再一个自动触发加入同一单飞，不新增抓取
  const auto2 = env.manager.refresh({
    trigger: 'watchdog',
    nowMs: startAuto,
    attempt: 2,
    targetKey: `${getWeekStartDate(startAuto)}|week-switch`,
  });
  // 自动进行中：手动手动冷却已过（10s）→ 加入同一单飞并成为 manual waiter，不新增抓取
  const manualJoin = env.manager.refresh({ trigger: 'manual', nowMs: startAuto });
  assert.equal(env.calls.length, 2, '单飞期间任何触发者都不得新增 fetchSchedule');

  env.clock.now = startAuto + 1500;
  gate.resolve();
  const [autoBody, auto2Body, manualBody] = await Promise.all([autoPromise, auto2, manualJoin]);
  assert.equal(env.calls.length, 2);
  assert.deepEqual(auto2Body, autoBody);
  assert.deepEqual(manualBody, autoBody);
  // 有 manual waiter 的飞行完成后开始手动冷却（手动冷却即为 10）
  assert.equal(autoBody.meta.manualCooldownSec, 10);
  assert.equal(autoBody.meta.manualRefreshAvailableAt, new Date(startAuto + 1500 + 10_000).toISOString());

  // 手动仍受上次手动完成时间约束：+2.5s → 剩 7.5s → 向上取整 8
  await assert.rejects(env.manager.refresh({ trigger: 'manual', nowMs: startAuto + 4000 }), (err) => {
    assert.equal(err.code, 'cooldown');
    assert.equal(err.retryAfterSec, 8);
    return true;
  });

  // 冷却过期后，纯自动刷新（无 manual waiter）不得写入手动冷却时间
  const startAutoOnly = startAuto + 1500 + 10_000;
  env.clock.now = startAutoOnly;
  env.fetchQueue.push(successHandler(docReady));
  const autoOnly = await env.manager.refresh({
    trigger: 'schedule',
    nowMs: startAutoOnly,
    attempt: 1,
    targetKey: `${getWeekStartDate(startAutoOnly)}|week-switch`,
  });
  assert.equal(env.calls.length, 3);
  assert.equal(autoOnly.meta.manualCooldownSec, 0, '纯自动刷新不写手动冷却');
  assert.equal(autoOnly.meta.manualRefreshAvailableAt, null);

  // 同一时刻 manual 立即可用（不被纯自动完成冷却），且完成后重新冷却 10s
  env.fetchQueue.push(successHandler(docReady));
  const manualAfter = await env.manager.refresh({ trigger: 'manual', nowMs: startAutoOnly });
  assert.equal(env.calls.length, 4);
  assert.equal(manualAfter.meta.manualCooldownSec, 10);
  await assert.rejects(env.manager.refresh({ trigger: 'manual', nowMs: startAutoOnly }), (err) => {
    assert.equal(err.code, 'cooldown');
    assert.equal(err.retryAfterSec, 10);
    return true;
  });
});

test('失败保留旧缓存，状态 lastError 仅在失败尝试不早于 generatedAt 时暴露', async (t) => {
  const env = makeManagerEnv(t);
  await env.manager.init();
  const docA = makeScheduleDoc({ name: 'ready' });

  // 先成功：doc A
  env.fetchQueue.push(successHandler(docA));
  const first = await env.manager.refresh({ trigger: 'manual', nowMs: T0 });
  assert.equal(first.meta.generatedAt, new Date(T0).toISOString());
  assert.equal(first.meta.lastError, null);
  assert.deepEqual(first.items, docA.items);
  const diskAfterFirst = fs.readFileSync(env.storage.paths.schedule, 'utf8');

  // 再失败（T0+15s，冷却已过）：200 仍返回 doc A，items 不变，lastError 非空
  env.clock.now = T0 + 15_000;
  env.fetchQueue.push(failureHandler(new RefreshError('upstream_5xx')));
  const failError = await env.manager.refresh({ trigger: 'manual', nowMs: env.clock.now }).then(
    () => null,
    (err) => err,
  );
  assert.ok(failError instanceof RefreshError);
  assert.equal(failError.code, 'upstream_5xx');
  assert.equal(failError.runId, 'run-2');
  assert.equal(failError.attemptedAt, new Date(T0 + 15_000).toISOString());
  assert.equal(failError.message, '数据源暂时不可用，请稍后再试。');

  const snap = env.manager.getSnapshot(env.clock.now);
  assert.equal(snap.status, 200);
  assert.deepEqual(snap.body.items, docA.items);
  assert.equal(snap.body.meta.generatedAt, new Date(T0).toISOString());
  assert.equal(snap.body.meta.isStale, false);
  assert.equal(snap.body.meta.refreshing, false);
  assert.equal(snap.body.meta.lastAttemptAt, new Date(T0 + 15_000).toISOString());
  assert.deepEqual(snap.body.meta.lastError, {
    code: 'upstream_5xx',
    message: '数据源暂时不可用，请稍后再试。',
  });
  // 缓存文件字节不变；status.json 记录失败
  assert.equal(fs.readFileSync(env.storage.paths.schedule, 'utf8'), diskAfterFirst, '失败不得覆盖缓存');
  const persistedStatus = JSON.parse(fs.readFileSync(env.storage.paths.status, 'utf8'));
  assert.equal(persistedStatus.lastOk, false);
  assert.deepEqual(persistedStatus.lastError, snap.body.meta.lastError);
  assert.equal(persistedStatus.lastSuccessAt, new Date(T0).toISOString());
  assert.equal(persistedStatus.attempts, 0, '手动失败不增加自动 attempts');
  assert.equal(persistedStatus.nextAttemptAt, null);
  assert.equal(persistedStatus.runId, 'run-2');

  // 失败尝试早于 generatedAt（时钟回拨 / 旧 status）：不暴露 lastError
  env.clock.now = T0 - 5000;
  env.fetchQueue.push(failureHandler(new RefreshError('timeout')));
  await assert.rejects(
    env.manager.refresh({
      trigger: 'schedule',
      nowMs: T0 - 5000,
      attempt: 1,
      targetKey: `${getWeekStartDate(T0 - 5000)}|week-switch`,
    }),
    (err) => err.code === 'timeout',
  );
  const earlierSnap = env.manager.getSnapshot(T0 - 5000);
  assert.equal(earlierSnap.status, 200);
  assert.equal(earlierSnap.body.meta.lastAttemptAt, new Date(T0 - 5000).toISOString());
  assert.equal(earlierSnap.body.meta.lastError, null, '失败尝试早于 generatedAt 时不得暴露 lastError');
  assert.deepEqual(earlierSnap.body.items, docA.items);
  // 即使以更晚的当前时刻看，旧失败仍早于 generatedAt → 仍不暴露
  assert.equal(env.manager.getSnapshot(T0).body.meta.lastError, null);

  // 再成功：lastError 归 null，缓存更新
  const laterNow = T0 + 30_000;
  env.clock.now = laterNow;
  const docB = makeScheduleDoc({ name: 'empty-today' });
  // empty-today 周同为 2026-12-14（周一 19:00 所在周），仅内容不同
  assert.equal(docB.meta.weekStartDate, '2026-12-14');
  env.fetchQueue.push(successHandler(docB));
  const ok = await env.manager.refresh({ trigger: 'manual', nowMs: laterNow });
  assert.equal(ok.meta.lastError, null);
  assert.equal(ok.meta.lastAttemptAt, new Date(laterNow).toISOString());
  assert.equal(ok.meta.generatedAt, new Date(laterNow).toISOString());
  assert.deepEqual(ok.items, docB.items);
  const afterOk = env.manager.getSnapshot(laterNow);
  assert.equal(afterOk.status, 200);
  assert.equal(afterOk.body.meta.lastError, null);
  assert.deepEqual(afterOk.body.items, docB.items);
  const statusOk = JSON.parse(fs.readFileSync(env.storage.paths.status, 'utf8'));
  assert.equal(statusOk.lastOk, true);
  assert.equal(statusOk.lastError, null);
  assert.equal(statusOk.attempts, 0);
  assert.equal(statusOk.nextAttemptAt, null);
  assert.equal(statusOk.lastSuccessAt, new Date(laterNow).toISOString());

  // 缓存存在时即使跨周 isStale=true 仍返回 200（旧数据可浏览）
  const nextWeekNow = Date.parse('2026-12-21T00:00:05+08:00'); // 周一 00:00:05，新的一周
  const staleSnap = env.manager.getSnapshot(nextWeekNow);
  assert.equal(staleSnap.status, 200);
  assert.equal(staleSnap.body.meta.isStale, true);
  assert.equal(staleSnap.body.meta.refreshing, false);
  assert.deepEqual(staleSnap.body.items, docB.items);
  assert.equal(staleSnap.body.meta.nextRefreshAt, new Date(getNextRefreshAt(nextWeekNow)).toISOString());
  assert.equal(staleSnap.body.meta.lastError, null);
});

test('无缓存：刷新中 202 preparing；失败 503 带 runId/attemptedAt；成功后 200', async (t) => {
  const env = makeManagerEnv(t);
  await env.manager.init();

  // 初始无可展示状态：no_cache 503
  assert.deepEqual(env.manager.getSnapshot(T0), {
    status: 503,
    body: { error: { code: 'no_cache', message: '数据尚未就绪，请稍后重试。', runId: null } },
  });

  const gate = deferred();
  env.fetchQueue.push(async () => {
    await gate.promise;
    return { doc: makeScheduleDoc({ name: 'ready' }), clockSkewMs: 0 };
  });
  const refreshPromise = env.manager.refresh({ trigger: 'manual', nowMs: T0 });

  // 刷新中（未完成）：202 preparing
  assert.equal(env.manager.isRefreshing(), true);
  const preparing = env.manager.getSnapshot(T0);
  assert.equal(preparing.status, 202);
  assert.equal(preparing.body.status, 'preparing');
  assert.equal(preparing.body.runId, 'run-1');
  assert.equal(preparing.body.serverNow, new Date(T0).toISOString());
  assert.equal(preparing.body.message, '正在准备第一份数据，请稍候。');
  // 显式传入 nowMs 时 serverNow 跟随该时刻
  assert.equal(env.manager.getSnapshot(T0 + 1234).body.serverNow, new Date(T0 + 1234).toISOString());

  await waitFor(() => env.calls.length === 1, { label: '抓取开始' });
  gate.reject(new RefreshError('timeout'));
  const failure = await refreshPromise.then(
    () => null,
    (err) => err,
  );
  assert.ok(failure instanceof RefreshError);
  assert.equal(failure.code, 'timeout');
  assert.equal(failure.runId, 'run-1');
  assert.equal(failure.attemptedAt, new Date(T0).toISOString());
  assert.equal(env.manager.isRefreshing(), false);

  const failedSnap = env.manager.getSnapshot(T0);
  assert.equal(failedSnap.status, 503);
  assert.deepEqual(failedSnap.body, {
    error: {
      code: 'timeout',
      message: '数据源响应超时，已保留上次缓存。',
      runId: 'run-1',
      attemptedAt: new Date(T0).toISOString(),
    },
  });
  // 仅允许 code/message/runId/attemptedAt 四个键
  assert.deepEqual(Object.keys(failedSnap.body.error).sort(), [
    'attemptedAt',
    'code',
    'message',
    'runId',
  ]);

  // 成功后 200
  env.clock.now = T0 + 12_000;
  env.fetchQueue.push(successHandler(makeScheduleDoc({ name: 'ready' })));
  const ok = await env.manager.refresh({ trigger: 'manual', nowMs: env.clock.now });
  const readySnap = env.manager.getSnapshot(env.clock.now);
  assert.equal(readySnap.status, 200);
  assert.deepEqual(readySnap.body.items, ok.items);
  assert.equal(readySnap.body.meta.isStale, false);
  assert.equal(readySnap.body.meta.lastError, null);
  assert.equal(readySnap.body.meta.lastAttemptAt, new Date(env.clock.now).toISOString());
  assert.deepEqual(Object.keys(readySnap.body).sort(), ['catalog', 'items', 'meta', 'serverNow']);
});

test('未知错误规范为 network_unreachable 且不泄漏原始消息；rate_limited 等保留 code 与默认中文提示', async (t) => {
  const env = makeManagerEnv(t);
  await env.manager.init();

  env.fetchQueue.push(async () => {
    throw new Error('secret upstream body: http://user:pass@proxy.example');
  });
  const unknown = await env.manager.refresh({ trigger: 'manual', nowMs: T0 }).then(
    () => null,
    (err) => err,
  );
  assert.ok(unknown instanceof RefreshError);
  assert.equal(unknown.code, 'network_unreachable');
  assert.equal(unknown.message, '无法连接数据源，请检查网络或代理。');
  assert.equal(unknown.message.includes('secret'), false);
  assert.equal(JSON.stringify(env.manager.getSnapshot(T0).body).includes('secret'), false);

  // 带已知 code 的普通错误对象保留其 code
  env.clock.now = T0 + 11_000;
  env.fetchQueue.push(async () => {
    throw Object.assign(new Error('raw ENOENT detail'), { code: 'bad_payload' });
  });
  const known = await env.manager.refresh({ trigger: 'manual', nowMs: env.clock.now }).then(
    () => null,
    (err) => err,
  );
  assert.ok(known instanceof RefreshError);
  assert.equal(known.code, 'bad_payload');
  assert.equal(known.message, '数据源返回了无法识别的数据，已保留上次缓存。');
  assert.equal(known.message.includes('raw ENOENT'), false);
});

test('成功校验失败/写盘失败均不替换内存缓存，状态落盘失败不影响已成功缓存', async (t) => {
  const { fsImpl, state } = createToggleFs();
  const env = makeManagerEnv(t, {
    storageOptions: { fsImpl, retryDelays: [], sleepImpl: async () => {} },
  });
  await env.manager.init();
  const docA = makeScheduleDoc({ name: 'ready' });
  const diskBytesOf = () => fs.readFileSync(env.storage.paths.schedule, 'utf8');

  // 初始成功：缓存 A，状态正常落盘
  env.fetchQueue.push(successHandler(docA));
  await env.manager.refresh({ trigger: 'manual', nowMs: T0 });
  const diskA = diskBytesOf();
  assert.equal(env.manager.getCacheMeta().generatedAt, new Date(T0).toISOString());

  // 1) 不变量校验失败 → bad_payload，不写盘、不替换内存缓存
  const tampered = makeScheduleDoc({ name: 'stale' });
  tampered.meta.weekTotal += 1;
  env.clock.now = T0 + 11_000;
  const renamesBefore = state.renamedTo.length;
  env.fetchQueue.push(successHandler(tampered));
  const invariantFail = await env.manager.refresh({ trigger: 'manual', nowMs: env.clock.now }).then(
    () => null,
    (err) => err,
  );
  assert.ok(invariantFail instanceof RefreshError);
  assert.equal(invariantFail.code, 'bad_payload');
  assert.equal(env.calls.length, 2, '抓取确实被调用');
  assert.equal(
    state.renamedTo.slice(renamesBefore).filter((p) => p === env.storage.paths.schedule).length,
    0,
    '校验失败不得写 schedule.json',
  );
  assert.ok(state.renamedTo.length > renamesBefore, '失败仍应写 status.json');
  assert.equal(diskBytesOf(), diskA);
  let snap = env.manager.getSnapshot(env.clock.now);
  assert.equal(snap.status, 200);
  assert.deepEqual(snap.body.items, docA.items);
  assert.equal(snap.body.meta.generatedAt, new Date(T0).toISOString());
  assert.equal(snap.body.meta.lastError.code, 'bad_payload');
  assert.equal(env.manager.getCacheMeta().generatedAt, new Date(T0).toISOString());

  // 2) schema 校验失败 → bad_payload，同样不写盘、不替换内存缓存
  const renamesBeforeSchema = state.renamedTo.length;
  env.clock.now = T0 + 22_000;
  env.fetchQueue.push(successHandler({ schemaVersion: 1, meta: {}, items: [] }));
  const schemaFail = await env.manager.refresh({ trigger: 'manual', nowMs: env.clock.now }).then(
    () => null,
    (err) => err,
  );
  assert.equal(schemaFail.code, 'bad_payload');
  assert.equal(
    state.renamedTo.slice(renamesBeforeSchema).filter((p) => p === env.storage.paths.schedule).length,
    0,
    'schema 失败不得写 schedule.json',
  );
  assert.equal(diskBytesOf(), diskA);

  // 3) 写盘失败（rename 全失败）→ cache_io，不替换内存缓存，旧文件保留
  const docB = makeScheduleDoc({ name: 'empty-today' });
  env.clock.now = T0 + 33_000;
  state.failRenameFor = env.storage.paths.schedule;
  env.fetchQueue.push(successHandler(docB));
  const ioFail = await env.manager.refresh({ trigger: 'manual', nowMs: env.clock.now }).then(
    () => null,
    (err) => err,
  );
  assert.ok(ioFail instanceof RefreshError);
  assert.equal(ioFail.code, 'cache_io');
  assert.equal(ioFail.runId, 'run-4');
  assert.equal(ioFail.attemptedAt, new Date(T0 + 33_000).toISOString());
  assert.equal(diskBytesOf(), diskA, '写盘失败保留旧缓存字节');
  assert.equal(env.manager.getCacheMeta().generatedAt, new Date(T0).toISOString(), '内存缓存不得被替换');
  snap = env.manager.getSnapshot(env.clock.now);
  assert.equal(snap.status, 200);
  assert.deepEqual(snap.body.items, docA.items);
  assert.deepEqual(snap.body.meta.lastError, {
    code: 'cache_io',
    message: '无法写入本机数据目录，请运行诊断。',
  });
  state.failRenameFor = null;

  // 4) status.json 落盘失败不影响已成功缓存：schedule 写入成功，内存与磁盘缓存都更新为 B
  env.clock.now = T0 + 44_000;
  state.failRenameFor = env.storage.paths.status;
  env.fetchQueue.push(successHandler(docB));
  const statusIoWarnBefore = env.logger.entries.length;
  const bodyB = await env.manager.refresh({ trigger: 'manual', nowMs: env.clock.now });
  assert.equal(bodyB.meta.generatedAt, new Date(T0 + 44_000).toISOString());
  assert.deepEqual(bodyB.items, docB.items);
  assert.equal(bodyB.meta.lastError, null);
  assert.equal(bodyB.meta.manualCooldownSec, 10);
  assert.equal(env.manager.getCacheMeta().generatedAt, new Date(T0 + 44_000).toISOString());
  assert.equal(JSON.parse(diskBytesOf()).meta.generatedAt, new Date(T0 + 44_000).toISOString());
  snap = env.manager.getSnapshot(env.clock.now);
  assert.equal(snap.status, 200);
  assert.deepEqual(snap.body.items, docB.items);
  assert.equal(snap.body.meta.lastError, null);
  assert.equal(env.manager.getHealth(env.clock.now).lastAttempt.ok, true);
  assert.ok(
    env.logger.entries
      .slice(statusIoWarnBefore)
      .some((entry) => entry.level === 'warn' && entry.event === 'refresh_status_write_failed'),
    '状态落盘失败应只记告警日志',
  );
  assert.equal(env.manager.isRefreshing(), false);
  state.failRenameFor = null;
});

test('fetchSchedule 返回 undefined 或不可克隆文档 → bad_payload，不崩溃不写盘', async (t) => {
  const env = makeManagerEnv(t);
  await env.manager.init();
  const docA = makeScheduleDoc({ name: 'ready' });
  env.fetchQueue.push(successHandler(docA));
  await env.manager.refresh({ trigger: 'manual', nowMs: T0 });
  const diskBefore = fs.readFileSync(env.storage.paths.schedule, 'utf8');

  env.clock.now = T0 + 11_000;
  env.fetchQueue.push(async () => undefined);
  const undefinedFail = await env.manager.refresh({ trigger: 'manual', nowMs: env.clock.now }).then(
    () => null,
    (err) => err,
  );
  assert.ok(undefinedFail instanceof RefreshError);
  assert.equal(undefinedFail.code, 'bad_payload');

  env.clock.now = T0 + 22_000;
  const nonCloneable = structuredClone(docA);
  env.fetchQueue.push(async () => ({ doc: { ...nonCloneable, debugHook: () => {} }, clockSkewMs: 0 }));
  const cloneFail = await env.manager.refresh({ trigger: 'manual', nowMs: env.clock.now }).then(
    () => null,
    (err) => err,
  );
  assert.ok(cloneFail instanceof RefreshError);
  assert.equal(cloneFail.code, 'bad_payload');

  assert.equal(fs.readFileSync(env.storage.paths.schedule, 'utf8'), diskBefore);
  assert.deepEqual(env.manager.getSnapshot(env.clock.now).body.items, docA.items);
  assert.equal(env.manager.isRefreshing(), false);
});

test('跨进程锁冲突抛 lock_busy；init 清陈旧临时文件并加载 corrupt 状态', async (t) => {
  // ---- Part A：预置他进程活锁 ----
  const envA = makeManagerEnv(t, {
    wrapStorage: (s) => ({
      ...s,
      acquireLock: (opts) => s.acquireLock({ ...opts, waitMs: 150 }),
    }),
  });
  await envA.manager.init();
  await envA.storage.ensureDirs();
  fs.writeFileSync(
    envA.storage.paths.lock,
    JSON.stringify({ pid: process.pid, createdAt: new Date(T0).toISOString(), runId: 'other-proc-run' }),
    'utf8',
  );
  envA.fetchQueue.push(successHandler(makeScheduleDoc({ name: 'ready' })));
  const lockError = await envA.manager.refresh({ trigger: 'manual', nowMs: T0 }).then(
    () => null,
    (err) => err,
  );
  assert.ok(lockError instanceof RefreshError, '应抛 RefreshError');
  assert.equal(lockError.code, 'lock_busy');
  assert.equal(lockError.message, '已有另一个更新正在进行。');
  assert.equal(lockError.runId, 'run-1');
  assert.equal(lockError.attemptedAt, new Date(T0).toISOString());
  assert.equal(envA.calls.length, 0, '未获得锁不得调用 fetchSchedule');
  assert.equal(envA.manager.isRefreshing(), false);
  assert.equal(
    JSON.parse(fs.readFileSync(envA.storage.paths.lock, 'utf8')).runId,
    'other-proc-run',
    '不得删除他进程的有效锁',
  );
  // 无缓存 + 失败状态 → 503 lock_busy（带 runId/attemptedAt）
  assert.deepEqual(envA.manager.getSnapshot(T0), {
    status: 503,
    body: {
      error: {
        code: 'lock_busy',
        message: '已有另一个更新正在进行。',
        runId: 'run-1',
        attemptedAt: new Date(T0).toISOString(),
      },
    },
  });
  // 他进程锁释放后，冷却已过可再次刷新并成功；成功后自己的锁已释放
  fs.rmSync(envA.storage.paths.lock, { force: true });
  envA.clock.now = T0 + 10_000;
  const okAfter = await envA.manager.refresh({ trigger: 'manual', nowMs: envA.clock.now });
  assert.equal(okAfter.meta.isStale, false);
  assert.equal(envA.calls.length, 1);
  assert.equal(fs.existsSync(envA.storage.paths.lock), false, '刷新结束必须释放锁');

  // ---- Part B：init 清陈旧 tmp + 损坏缓存隔离 ----
  const envB = makeManagerEnv(t);
  await envB.storage.ensureDirs();
  fs.writeFileSync(envB.storage.paths.schedule, '{"schemaVersion":1,"meta":', 'utf8');
  const oldTmp = path.join(envB.storage.paths.data, '.tmp-schedule.json-1-2-3');
  const freshTmp = path.join(envB.storage.paths.data, '.tmp-schedule.json-4-5-6');
  const oldCacheTmp = path.join(envB.storage.paths.cache, '.tmp-bangumi-data-0.3.241.json-7');
  const untouched = path.join(envB.storage.paths.data, 'schedule.json.bak');
  for (const file of [oldTmp, freshTmp, oldCacheTmp, untouched]) fs.writeFileSync(file, 'x', 'utf8');
  const oldDate = new Date(Date.now() - 11 * 60 * 1000);
  fs.utimesSync(oldTmp, oldDate, oldDate);
  fs.utimesSync(oldCacheTmp, oldDate, oldDate);
  fs.utimesSync(untouched, oldDate, oldDate);

  await envB.manager.init();

  assert.equal(envB.manager.getLastLoadState(), 'corrupt');
  assert.equal(fs.existsSync(oldTmp), false, 'init 清理超过 10 分钟的数据目录 tmp');
  assert.equal(fs.existsSync(oldCacheTmp), false, 'init 清理超过 10 分钟的 cache 目录 tmp');
  assert.equal(fs.existsSync(freshTmp), true, '新 tmp 保留');
  assert.equal(fs.existsSync(untouched), true, '非 tmp 文件不动');
  const corruptFiles = fs
    .readdirSync(envB.storage.paths.data)
    .filter((name) => name.startsWith('schedule.corrupt-'));
  assert.equal(corruptFiles.length, 1, '损坏缓存已改名隔离');
  assert.equal(fs.existsSync(envB.storage.paths.schedule), false);

  const health = envB.manager.getHealth(T0);
  assert.equal(health.cache.state, 'corrupt');
  assert.equal(health.cache.generatedAt, null);
  assert.equal(health.cache.weekStartDate, null);
  assert.equal(health.boundarySatisfied, false);
  assert.equal(health.refreshing, false);
  assert.equal(health.lastAttempt, null);
  assert.equal(envB.manager.getCacheMeta(), null);
  assert.equal(envB.manager.isRefreshing(), false);
  assert.equal(envB.manager.getStatus().lastOk, null, '无 status.json 时默认无失败状态');
  assert.deepEqual(envB.manager.getSnapshot(T0), {
    status: 503,
    body: { error: { code: 'no_cache', message: '数据尚未就绪，请稍后重试。', runId: null } },
  });

  // 损坏自愈：随后刷新成功 → 进入就绪，状态 ok
  envB.fetchQueue.push(successHandler(makeScheduleDoc({ name: 'ready' })));
  const healed = await envB.manager.refresh({ trigger: 'startup', nowMs: T0, attempt: 1, targetKey: 'k' });
  assert.equal(healed.meta.isStale, false);
  assert.equal(envB.manager.getLastLoadState(), 'ok');
  assert.equal(envB.manager.getHealth(T0).cache.state, 'ok');
  assert.equal(envB.manager.getSnapshot(T0).status, 200);
});

test('自动失败按 attempt 写 nextAttemptAt，success 清空 attempts/nextAttemptAt', async (t) => {
  const env = makeManagerEnv(t);
  await env.manager.init();
  const key = `${getWeekStartDate(T0)}|week-switch`;

  // attempt=2 → +15min
  env.fetchQueue.push(failureHandler(new RefreshError('network_unreachable')));
  await assert.rejects(
    env.manager.refresh({ trigger: 'startup', nowMs: T0, attempt: 2, targetKey: key }),
    (err) => err instanceof RefreshError && err.code === 'network_unreachable',
  );
  const backoff2 = getAutoBackoffAt(2, T0);
  assert.equal(backoff2, T0 + 15 * 60 * 1000);
  let status = env.manager.getStatus();
  assert.deepEqual(status, {
    schemaVersion: 1,
    lastAttemptAt: new Date(T0).toISOString(),
    lastOk: false,
    lastError: { code: 'network_unreachable', message: '无法连接数据源，请检查网络或代理。' },
    lastSuccessAt: null,
    trigger: 'startup',
    runId: 'run-1',
    durationMs: 0,
    attempts: 2,
    targetKey: key,
    nextAttemptAt: new Date(backoff2).toISOString(),
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(env.storage.paths.status, 'utf8')), status);

  // 手动失败保留既有 attempts/nextAttemptAt/targetKey，不增加
  env.clock.now = T0 + 10_000;
  env.fetchQueue.push(failureHandler(new RefreshError('upstream_5xx')));
  await assert.rejects(env.manager.refresh({ trigger: 'manual', nowMs: env.clock.now }), (err) => {
    assert.equal(err.code, 'upstream_5xx');
    return true;
  });
  status = env.manager.getStatus();
  assert.equal(status.attempts, 2, '手动失败不改变自动 attempts');
  assert.equal(status.nextAttemptAt, new Date(backoff2).toISOString());
  assert.equal(status.targetKey, key);
  assert.equal(status.trigger, 'manual');
  assert.equal(status.lastAttemptAt, new Date(T0 + 10_000).toISOString());
  assert.equal(status.lastError.code, 'upstream_5xx');

  // attempt=3 → +1h（以失败完成时刻为基准）
  const t3 = T0 + 30_000;
  env.clock.now = t3;
  env.fetchQueue.push(failureHandler(new RefreshError('upstream_5xx')));
  await assert.rejects(
    env.manager.refresh({ trigger: 'schedule', nowMs: t3, attempt: 3, targetKey: key }),
    (err) => err.code === 'upstream_5xx',
  );
  status = env.manager.getStatus();
  assert.equal(status.attempts, 3);
  assert.equal(status.nextAttemptAt, new Date(getAutoBackoffAt(3, t3)).toISOString());
  assert.equal(status.nextAttemptAt, new Date(t3 + 60 * 60 * 1000).toISOString());

  // attempt=5 → nextAttemptAt=null（本目标停手）
  const t4 = T0 + 40_000;
  env.clock.now = t4;
  env.fetchQueue.push(failureHandler(new RefreshError('upstream_5xx')));
  await assert.rejects(
    env.manager.refresh({ trigger: 'watchdog', nowMs: t4, attempt: 5, targetKey: key }),
    (err) => err.code === 'upstream_5xx',
  );
  status = env.manager.getStatus();
  assert.equal(status.attempts, 5);
  assert.equal(status.nextAttemptAt, null);
  assert.equal(getAutoBackoffAt(5, t4), null);

  // success → attempts 0 与 nextAttemptAt null；lastError 清空
  const t5 = T0 + 50_000;
  env.clock.now = t5;
  const doc = makeScheduleDoc({ name: 'ready' });
  env.fetchQueue.push(successHandler(doc));
  const body = await env.manager.refresh({ trigger: 'schedule', nowMs: t5, attempt: 1, targetKey: key });
  assert.equal(body.meta.lastError, null);
  status = env.manager.getStatus();
  assert.equal(status.lastOk, true);
  assert.equal(status.lastError, null);
  assert.equal(status.attempts, 0);
  assert.equal(status.nextAttemptAt, null);
  assert.equal(status.targetKey, key);
  assert.equal(status.lastAttemptAt, new Date(t5).toISOString());
  assert.equal(status.lastSuccessAt, new Date(t5).toISOString());
  assert.equal(status.runId, 'run-5');
  assert.equal(status.durationMs, 0);
  assert.equal(env.manager.getSnapshot(t5).body.meta.lastError, null);
});

test('health 字段完整：app/version/pid/port/host/startedAt/uptimeSec/dataDir/cache/boundarySatisfied/refreshing/refreshStartedAt/refreshRunId/nextRefreshAt/lastAttempt/sourceMode', async (t) => {
  const startedAtMs = T0 - 60_000;
  const env = makeManagerEnv(t, { startedAtMs });
  await env.manager.init();

  const idle = env.manager.getHealth(T0);
  assert.deepEqual(
    Object.keys(idle).sort(),
    [
      'app',
      'boundarySatisfied',
      'cache',
      'dataDir',
      'host',
      'lastAttempt',
      'nextRefreshAt',
      'pid',
      'port',
      'refreshRunId',
      'refreshStartedAt',
      'refreshing',
      'sourceMode',
      'startedAt',
      'uptimeSec',
      'version',
    ].sort(),
  );
  assert.equal(idle.app, 'hoso-timetable');
  assert.equal(idle.version, '0.1.0');
  assert.equal(idle.pid, process.pid);
  assert.equal(idle.port, 8787);
  assert.equal(idle.host, '127.0.0.1');
  assert.equal(idle.dataDir, env.dataDir);
  assert.equal(idle.startedAt, new Date(startedAtMs).toISOString());
  assert.equal(idle.uptimeSec, 60);
  assert.deepEqual(idle.cache, {
    state: 'missing',
    generatedAt: null,
    weekStartDate: null,
    isStale: true,
  });
  assert.equal(idle.boundarySatisfied, false);
  assert.equal(idle.refreshing, false);
  assert.equal(idle.refreshStartedAt, null);
  assert.equal(idle.refreshRunId, null);
  assert.equal(idle.nextRefreshAt, new Date(getNextRefreshAt(T0)).toISOString());
  assert.equal(idle.lastAttempt, null);
  assert.deepEqual(idle.sourceMode, { anilist: 'live', bangumiData: 'none' });
  // 默认（无 status.json）的 getStatus 形状固定
  assert.deepEqual(env.manager.getStatus(), {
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

  // 一次成功刷新后：cache ok、boundarySatisfied=true、sourceMode 来自缓存 meta
  const doc = makeScheduleDoc({ name: 'ready' });
  assert.equal(doc.meta.sources.bangumiData.mode, 'cache');
  env.fetchQueue.push(successHandler(doc));
  await env.manager.refresh({ trigger: 'manual', nowMs: T0 });
  const afterOk = env.manager.getHealth(T0 + 5000);
  assert.deepEqual(afterOk.cache, {
    state: 'ok',
    generatedAt: new Date(T0).toISOString(),
    weekStartDate: '2026-12-14',
    isStale: false,
  });
  assert.equal(afterOk.boundarySatisfied, true);
  assert.equal(afterOk.uptimeSec, 65);
  assert.equal(afterOk.nextRefreshAt, new Date(getNextRefreshAt(T0 + 5000)).toISOString());
  assert.deepEqual(afterOk.lastAttempt, {
    at: new Date(T0).toISOString(),
    ok: true,
    error: null,
  });
  assert.deepEqual(afterOk.sourceMode, { anilist: 'live', bangumiData: 'cache' });

  // 快照不得修改/共享内存缓存：重复取快照后 meta 不变，且改写响应 items 不影响缓存
  const metaJsonBefore = JSON.stringify(env.manager.getCacheMeta());
  const snapForMutation = env.manager.getSnapshot(T0 + 6000);
  assert.equal(JSON.stringify(env.manager.getCacheMeta()), metaJsonBefore);
  snapForMutation.body.items[0].title = '测试数据：被调用方改写';
  assert.notEqual(env.manager.getSnapshot(T0 + 6000).body.items[0].title, '测试数据：被调用方改写');

  // 进行中：refreshing=true，refreshStartedAt/refreshRunId 来自 in-flight；
  // 挂死判断只读 refreshStartedAt（本次飞行开始时刻），不读 lastAttempt.at（上次完成时刻）
  const flightStart = T0 + 20_000;
  env.clock.now = flightStart;
  const gate = deferred();
  env.fetchQueue.push(async () => {
    await gate.promise;
    return { doc: structuredClone(doc), clockSkewMs: 0 };
  });
  const pending = env.manager.refresh({
    trigger: 'schedule',
    nowMs: flightStart,
    attempt: 1,
    targetKey: `${getWeekStartDate(flightStart)}|boundary:x`,
  });
  await waitFor(() => env.calls.length === 2, { label: '第二次抓取开始' });

  const during = env.manager.getHealth(flightStart + 3000);
  assert.equal(during.refreshing, true);
  assert.equal(during.refreshStartedAt, new Date(flightStart).toISOString());
  assert.equal(during.refreshRunId, 'run-2');
  assert.equal(during.lastAttempt.at, new Date(T0).toISOString());
  assert.notEqual(during.refreshStartedAt, during.lastAttempt.at, 'refreshStartedAt 不得取 lastAttempt.at');
  assert.equal(during.uptimeSec, 83);
  assert.equal(during.boundarySatisfied, true);

  gate.resolve();
  await pending;
  const afterIdle = env.manager.getHealth(flightStart + 3000);
  assert.equal(afterIdle.refreshing, false);
  assert.equal(afterIdle.refreshStartedAt, null);
  assert.equal(afterIdle.refreshRunId, null);
  assert.equal(afterIdle.lastAttempt.at, new Date(flightStart).toISOString());
  assert.equal(afterIdle.lastAttempt.ok, true);
  assert.equal(afterIdle.cache.generatedAt, new Date(flightStart).toISOString());
});

test('cli 触发绕过手动冷却且不重写手动冷却时间', async (t) => {
  const env = makeManagerEnv(t);
  await env.manager.init();
  const doc = makeScheduleDoc({ name: 'ready' });
  env.fetchQueue.push(successHandler(doc));
  await env.manager.refresh({ trigger: 'manual', nowMs: T0 }); // 手动冷却至 T0+10s

  env.clock.now = T0 + 4000;
  env.fetchQueue.push(successHandler(doc));
  const cliBody = await env.manager.refresh({ trigger: 'cli', nowMs: T0 + 4000 });
  assert.equal(env.calls.length, 2, 'cli 不受手动冷却限制');
  // cli 不写入手动冷却时间：仍以 T0 的手动完成为准（剩 6000ms → 6 秒）
  assert.equal(cliBody.meta.manualCooldownSec, 6);
  assert.equal(cliBody.meta.manualRefreshAvailableAt, new Date(T0 + 10_000).toISOString());
  // 状态记录 trigger=cli，且不改变自动 attempts/nextAttemptAt
  const status = env.manager.getStatus();
  assert.equal(status.trigger, 'cli');
  assert.equal(status.lastOk, true);
  assert.equal(status.attempts, 0);
  assert.equal(status.nextAttemptAt, null);
  // manual 仍受上次手动完成时间约束
  await assert.rejects(env.manager.refresh({ trigger: 'manual', nowMs: T0 + 4000 }), (err) => {
    assert.equal(err.code, 'cooldown');
    assert.equal(err.retryAfterSec, 6);
    return true;
  });
  assert.equal(env.calls.length, 2);
});

test('init 载入已有失败 status：无缓存快照 503 沿用持久化的 code/message/runId/attemptedAt', async (t) => {
  const dataDir = makeTempDataDir(t);
  const seed = createStorage({ dataDir });
  await seed.ensureDirs();
  const failedAt = new Date(T0).toISOString();
  const nextAttemptAt = new Date(T0 + 3_600_000).toISOString();
  await seed.saveStatus({
    schemaVersion: 1,
    lastAttemptAt: failedAt,
    lastOk: false,
    lastError: { code: 'dns_error', message: '无法连接数据源，请检查网络或代理。' },
    lastSuccessAt: null,
    trigger: 'startup',
    runId: 'run-old',
    durationMs: 1200,
    attempts: 3,
    targetKey: '2026-12-14|week-switch',
    nextAttemptAt,
  });

  const env = makeManagerEnv(t, { dataDir });
  await env.manager.init();
  assert.equal(env.manager.getLastLoadState(), 'missing');
  assert.deepEqual(env.manager.getSnapshot(T0), {
    status: 503,
    body: {
      error: {
        code: 'dns_error',
        message: '无法连接数据源，请检查网络或代理。',
        runId: 'run-old',
        attemptedAt: failedAt,
      },
    },
  });
  const status = env.manager.getStatus();
  assert.equal(status.attempts, 3);
  assert.equal(status.nextAttemptAt, nextAttemptAt);
  assert.equal(status.targetKey, '2026-12-14|week-switch');
  assert.equal(status.durationMs, 1200);
  const health = env.manager.getHealth(T0 + 5000);
  assert.equal(health.cache.state, 'missing');
  assert.deepEqual(health.lastAttempt, {
    at: failedAt,
    ok: false,
    error: { code: 'dns_error', message: '无法连接数据源，请检查网络或代理。' },
  });

  // 随后成功刷新：lastError 清除，attempts/nextAttemptAt 归零
  env.fetchQueue.push(successHandler(makeScheduleDoc({ name: 'ready' })));
  const ok = await env.manager.refresh({ trigger: 'manual', nowMs: T0 + 20_000 });
  assert.equal(ok.meta.lastError, null);
  assert.equal(ok.meta.lastAttemptAt, new Date(T0 + 20_000).toISOString());
  assert.equal(ok.meta.isStale, false);
  assert.equal(env.manager.getStatus().attempts, 0);
  assert.equal(env.manager.getStatus().nextAttemptAt, null);
});

test('authRequired 来自 config；时钟偏差超过阈值记 clock.skew 告警且不影响刷新', async (t) => {
  const envAuth = makeManagerEnv(t, { config: { authRequired: true } });
  await envAuth.manager.init();
  envAuth.fetchQueue.push(successHandler(makeScheduleDoc({ name: 'ready' })));
  const authBody = await envAuth.manager.refresh({ trigger: 'manual', nowMs: T0 });
  assert.equal(authBody.meta.authRequired, true);
  assert.equal(envAuth.manager.getSnapshot(T0).body.meta.authRequired, true);

  const envNoConfig = makeManagerEnv(t, { config: null });
  await envNoConfig.manager.init();
  envNoConfig.fetchQueue.push(successHandler(makeScheduleDoc({ name: 'ready' })));
  const noCfgBody = await envNoConfig.manager.refresh({ trigger: 'manual', nowMs: T0 });
  assert.equal(noCfgBody.meta.authRequired, false, 'config 为 null 时 authRequired=false');

  // 时钟偏差：超过阈值告警，未超过不告警
  const envSkew = makeManagerEnv(t, { clockSkewWarnMs: 300_000 });
  await envSkew.manager.init();
  envSkew.fetchQueue.push(async () => ({
    doc: makeScheduleDoc({ name: 'ready' }),
    clockSkewMs: 300_001,
  }));
  const ok = await envSkew.manager.refresh({ trigger: 'manual', nowMs: T0 });
  assert.equal(ok.meta.isStale, false);
  assert.ok(
    envSkew.logger.entries.some((entry) => entry.level === 'warn' && entry.event === 'clock.skew'),
    '超过阈值应记录 clock.skew 告警',
  );

  envSkew.clock.now = T0 + 11_000;
  const skewCountBefore = envSkew.logger.entries.filter((e) => e.event === 'clock.skew').length;
  envSkew.fetchQueue.push(async () => ({
    doc: makeScheduleDoc({ name: 'ready' }),
    clockSkewMs: 299_999,
  }));
  await envSkew.manager.refresh({ trigger: 'manual', nowMs: envSkew.clock.now });
  const skewCountAfter = envSkew.logger.entries.filter((e) => e.event === 'clock.skew').length;
  assert.equal(skewCountAfter, skewCountBefore, '未超过阈值不告警');
});

function makeCatalogEntry(mediaId, title) {
  return {
    mediaId,
    idMal: null,
    title,
    titleNative: title,
    titleRomaji: title,
    titleEnglish: null,
    aliases: [],
    titleFromBangumi: false,
    cover: null,
    siteUrl: `https://anilist.co/anime/${mediaId}`,
    bangumiId: null,
    bangumiUrl: null,
    officialSite: null,
    genres: [],
    averageScore: null,
    episodes: null,
    duration: null,
    format: null,
    status: null,
    premiereSeason: 'FALL',
    premiereYear: 2026,
    startDate: null,
    studios: [],
    description: '',
  };
}

test('getSnapshot 200 转发 cache.catalog 的克隆；旧缓存无 catalog 时为 []', async (t) => {
  const catalog = [
    makeCatalogEntry(990001, '当季目录作品一'),
    makeCatalogEntry(990002, '当季目录作品二'),
  ];
  const doc = makeScheduleDoc({ name: 'ready' });
  doc.catalog = catalog;
  doc.meta.seasonTotal = catalog.length;

  const env = makeManagerEnv(t);
  await env.storage.ensureDirs();
  fs.writeFileSync(env.storage.paths.schedule, JSON.stringify(doc), 'utf8');
  await env.manager.init();

  const snap = env.manager.getSnapshot(T0);
  assert.equal(snap.status, 200);
  assert.deepEqual(snap.body.catalog, catalog);
  assert.deepEqual(Object.keys(snap.body).sort(), ['catalog', 'items', 'meta', 'serverNow']);
  const snap2 = env.manager.getSnapshot(T0);
  assert.notEqual(snap2.body.catalog, snap.body.catalog, 'catalog 必须是克隆，不得共享引用');
  snap.body.catalog[0].title = '测试数据：被调用方改写';
  assert.deepEqual(
    env.manager.getSnapshot(T0).body.catalog,
    catalog,
    '改写响应 catalog 不得影响内存缓存',
  );

  // 旧缓存无 catalog 字段：200 仍返回 catalog: []
  const legacy = makeScheduleDoc({ name: 'empty-today' });
  delete legacy.catalog;
  const envLegacy = makeManagerEnv(t);
  await envLegacy.storage.ensureDirs();
  fs.writeFileSync(envLegacy.storage.paths.schedule, JSON.stringify(legacy), 'utf8');
  await envLegacy.manager.init();
  const legacySnap = envLegacy.manager.getSnapshot(T0);
  assert.equal(legacySnap.status, 200);
  assert.deepEqual(legacySnap.body.catalog, []);
  assert.deepEqual(Object.keys(legacySnap.body).sort(), ['catalog', 'items', 'meta', 'serverNow']);
});

test('refresh 成功响应携带 catalog，与 GET 200 同形', async (t) => {
  const env = makeManagerEnv(t);
  await env.manager.init();
  const doc = makeScheduleDoc({ name: 'ready' });
  doc.catalog = [
    makeCatalogEntry(990001, '当季目录作品一'),
    makeCatalogEntry(990002, '当季目录作品二'),
  ];
  doc.meta.seasonTotal = doc.catalog.length;
  env.fetchQueue.push(successHandler(doc));

  const body = await env.manager.refresh({ trigger: 'manual', nowMs: T0 });
  assert.deepEqual(body.catalog, doc.catalog);
  assert.deepEqual(Object.keys(body).sort(), ['catalog', 'items', 'meta', 'serverNow']);
  const snap = env.manager.getSnapshot(T0);
  assert.equal(snap.status, 200);
  assert.deepEqual(snap.body, body);
});
