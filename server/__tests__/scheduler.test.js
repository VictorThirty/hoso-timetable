/**
 * server/scheduler.js 离线单测：04:00 setTimeout 自续与睡眠后晚触发补刷一次、
 * 轻量 check 的 needs/refreshing/退避判定、同 targetKey 5 次退避与 targetKey 重置、
 * check 同步进入 refreshing + whenIdle、stop 清理 timeout 与 10 分钟 watchdog interval。
 *
 * 全部依赖注入：假时钟、假 timers、假 manager/logger；不访问网络、不使用真实计时器。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createScheduler } from '../scheduler.js';
import { RefreshError } from '../lib/errors.js';
import {
  MAX_AUTO_ATTEMPTS,
  getAutoBackoffAt,
  getNextRefreshAt,
  getTargetKey,
  getWeekStartDate,
} from '../../shared/time.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** 北京时间字符串（YYYY-MM-DDTHH:mm:ss）→ UTC 毫秒。 */
function bj(text) {
  return Date.parse(`${text}+08:00`);
}

// 2026-12-19 23:00 北京时间（周六，周 2026-12-14）
const T_SAT_23 = bj('2026-12-19T23:00:00');
const BOUNDARY_SUN_04 = bj('2026-12-20T04:00:00');

function defaultStatus() {
  return {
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
  };
}

function createFakeLogger() {
  const entries = [];
  const push = (level) => (event, fields) => {
    entries.push({ level, event, fields });
  };
  return { entries, info: push('info'), warn: push('warn'), error: push('error') };
}

function createFakeTimers() {
  let nextId = 1;
  const timeouts = new Map();
  const intervals = new Map();
  const cleared = [];
  const api = {
    setTimeout(fn, delay = 0) {
      const id = nextId++;
      timeouts.set(id, { fn, delay: Number(delay) || 0 });
      return id;
    },
    clearTimeout(id) {
      cleared.push({ type: 'timeout', id });
      timeouts.delete(id);
    },
    setInterval(fn, delay = 0) {
      const id = nextId++;
      intervals.set(id, { fn, delay: Number(delay) || 0 });
      return id;
    },
    clearInterval(id) {
      cleared.push({ type: 'interval', id });
      intervals.delete(id);
    },
  };
  return { api, timeouts, intervals, cleared };
}

function fireOnlyTimeout(timers) {
  assert.equal(timers.timeouts.size, 1, '应恰好有一个待触发 timeout');
  const [id, entry] = [...timers.timeouts.entries()][0];
  timers.timeouts.delete(id);
  entry.fn();
  return entry;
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

function satisfyingMeta(nowMs) {
  return {
    weekStartDate: getWeekStartDate(nowMs),
    generatedAt: new Date(bj('2026-12-19T04:00:01')).toISOString(),
  };
}

function createMockManager(options = {}) {
  const calls = [];
  let meta = options.cacheMeta ?? null;
  let status = options.status ?? defaultStatus();
  let refreshing = Boolean(options.refreshing);
  const manager = {
    calls,
    getCacheMeta: () => meta,
    getStatus: () => structuredClone(status),
    isRefreshing: () => refreshing,
    setMeta(next) {
      meta = next;
    },
    setStatus(next) {
      status = next;
    },
    setRefreshing(value) {
      refreshing = Boolean(value);
    },
    refresh(args) {
      calls.push(args);
      if (typeof options.refresh === 'function') return options.refresh(args, manager);
      refreshing = true;
      return Promise.resolve().then(() => {
        refreshing = false;
        meta = {
          ...(meta ?? {}),
          weekStartDate: getWeekStartDate(args.nowMs),
          generatedAt: new Date(args.nowMs).toISOString(),
        };
        status = {
          ...defaultStatus(),
          lastAttemptAt: new Date(args.nowMs).toISOString(),
          lastOk: true,
          lastSuccessAt: new Date(args.nowMs).toISOString(),
          trigger: args.trigger,
          attempts: 0,
          targetKey: args.targetKey ?? null,
          nextAttemptAt: null,
        };
        return { ok: true };
      });
    },
  };
  return manager;
}

/** 模拟真实 refresh manager 的状态/退避语义（自动失败写 attempts/nextAttemptAt/targetKey）。 */
function createBackoffManager(clock) {
  const calls = [];
  let refreshing = false;
  let outcome = 'fail';
  let status = defaultStatus();
  let meta = {
    weekStartDate: getWeekStartDate(clock.now),
    // 当天 04:00 之前生成 → 边界未满足
    generatedAt: new Date(clock.now - 6 * HOUR).toISOString(),
  };

  function refresh({ trigger, nowMs, attempt = null, targetKey = null }) {
    calls.push({ trigger, nowMs, attempt, targetKey });
    refreshing = true;
    const planned = outcome;
    return Promise.resolve().then(() => {
      refreshing = false;
      const isAuto = Number.isInteger(attempt) && attempt > 0;
      if (planned === 'success') {
        meta = {
          weekStartDate: getWeekStartDate(nowMs),
          generatedAt: new Date(nowMs).toISOString(),
        };
        status = {
          ...defaultStatus(),
          lastAttemptAt: new Date(nowMs).toISOString(),
          lastOk: true,
          lastSuccessAt: new Date(nowMs).toISOString(),
          trigger,
          attempts: 0,
          targetKey: targetKey ?? status.targetKey,
          nextAttemptAt: null,
        };
        return { ok: true };
      }
      if (isAuto) {
        const backoffAt = getAutoBackoffAt(attempt, nowMs);
        status = {
          ...defaultStatus(),
          lastAttemptAt: new Date(nowMs).toISOString(),
          lastOk: false,
          lastError: { code: 'timeout', message: '数据源响应超时，已保留上次缓存。' },
          lastSuccessAt: status.lastSuccessAt,
          trigger,
          attempts: attempt,
          targetKey: targetKey ?? status.targetKey,
          nextAttemptAt: backoffAt === null ? null : new Date(backoffAt).toISOString(),
        };
      } else {
        status = {
          ...status,
          lastAttemptAt: new Date(nowMs).toISOString(),
          lastOk: false,
          lastError: { code: 'timeout', message: '数据源响应超时，已保留上次缓存。' },
          trigger,
        };
      }
      throw new RefreshError('timeout', undefined, {
        runId: 'run-backoff',
        attemptedAt: new Date(nowMs).toISOString(),
      });
    });
  }

  return {
    calls,
    getCacheMeta: () => meta,
    getStatus: () => structuredClone(status),
    isRefreshing: () => refreshing,
    refresh,
    setOutcome(value) {
      outcome = value;
    },
  };
}

test('04:00 setTimeout 自续；睡眠后事件循环晚触发只补刷一次并重算下一个边界', async () => {
  const clock = { now: T_SAT_23 };
  const timers = createFakeTimers();
  const logger = createFakeLogger();
  const manager = createMockManager({ cacheMeta: satisfyingMeta(T_SAT_23) });
  const scheduler = createScheduler({
    manager,
    logger,
    now: () => clock.now,
    timers: timers.api,
  });

  scheduler.start();
  // 启动检查：缓存已覆盖当天 04:00 边界 → 不刷新
  assert.equal(manager.calls.length, 0);
  // 初始定时器指向次日 04:00
  assert.equal(scheduler.getNextTimerAt(), BOUNDARY_SUN_04);
  assert.equal(timers.timeouts.size, 1);
  const initialEntry = [...timers.timeouts.values()][0];
  assert.equal(initialEntry.delay, BOUNDARY_SUN_04 - T_SAT_23);

  // 睡眠跨过 04:00 并再跨两天：周日晚/周一 04:00 都错过，直到周一 09:00 才唤醒触发
  const wakeMs = bj('2026-12-21T09:00:00'); // 周一（新周 2026-12-21）
  clock.now = wakeMs;
  const oldMeta = manager.getCacheMeta();
  const expectedKey = getTargetKey(oldMeta, wakeMs);
  assert.equal(expectedKey, '2026-12-21|week-switch');
  fireOnlyTimeout(timers); // 晚触发：回调看到的 now() 已是唤醒时刻

  // 只补刷一次，不按错过的边界次数重复补跑
  assert.equal(manager.calls.length, 1);
  assert.deepEqual(manager.calls[0], {
    trigger: 'schedule',
    nowMs: wakeMs,
    attempt: 1,
    targetKey: expectedKey,
  });
  // 回调后无条件重算下一个 04:00：周二 04:00
  const nextAfterWake = bj('2026-12-22T04:00:00');
  assert.equal(scheduler.getNextTimerAt(), nextAfterWake);
  assert.equal(timers.timeouts.size, 1);
  assert.equal([...timers.timeouts.values()][0].delay, nextAfterWake - wakeMs);
  await scheduler.whenIdle();
  assert.equal(manager.isRefreshing(), false);

  // 到达下一个 04:00 时正常触发并继续自续到再下一天
  clock.now = nextAfterWake;
  const beforeTickMeta = manager.getCacheMeta();
  const tickKey = getTargetKey(beforeTickMeta, nextAfterWake);
  assert.equal(tickKey, '2026-12-21|boundary:2026-12-21T20:00:00.000Z');
  fireOnlyTimeout(timers);
  assert.equal(manager.calls.length, 2);
  assert.deepEqual(manager.calls[1], {
    trigger: 'schedule',
    nowMs: nextAfterWake,
    attempt: 1,
    targetKey: tickKey,
  });
  await scheduler.whenIdle();
  const following = bj('2026-12-23T04:00:00');
  assert.equal(scheduler.getNextTimerAt(), following);
  assert.equal(timers.timeouts.size, 1);
  assert.equal([...timers.timeouts.values()][0].delay, 24 * HOUR);
  scheduler.stop();
});

test('每次 GET/轻量 check 只在 needs（无缓存、周不一致、或 04:00 边界未满足）+ 未刷新 + 退避允许时触发', async () => {
  const nowMs = bj('2026-12-19T09:00:00'); // 周六，周 2026-12-14，最近边界 12-19 04:00
  const now = () => nowMs;
  const boundaryIso = new Date(bj('2026-12-19T04:00:00')).toISOString();

  // 无缓存 → 必须触发，targetKey 为 week-switch
  {
    const manager = createMockManager({ cacheMeta: null });
    const scheduler = createScheduler({ manager, logger: createFakeLogger(), now, timers: createFakeTimers().api });
    assert.equal(scheduler.check('request'), 'started');
    assert.deepEqual(manager.calls[0], {
      trigger: 'request',
      nowMs,
      attempt: 1,
      targetKey: '2026-12-14|week-switch',
    });
    await scheduler.whenIdle();
  }

  // 周不一致（旧周缓存）→ 必须触发
  {
    const manager = createMockManager({
      cacheMeta: { weekStartDate: '2026-12-07', generatedAt: new Date(nowMs - HOUR).toISOString() },
    });
    const scheduler = createScheduler({ manager, logger: createFakeLogger(), now, timers: createFakeTimers().api });
    assert.equal(scheduler.check('watchdog'), 'started');
    assert.equal(manager.calls[0].trigger, 'watchdog');
    assert.equal(manager.calls[0].attempt, 1);
    assert.equal(manager.calls[0].targetKey, '2026-12-14|week-switch');
    await scheduler.whenIdle();
  }

  // cache ok 且边界满足（generatedAt === 当天 04:00）→ skipped-not-needed
  {
    const manager = createMockManager({
      cacheMeta: { weekStartDate: '2026-12-14', generatedAt: boundaryIso },
    });
    const scheduler = createScheduler({ manager, logger: createFakeLogger(), now, timers: createFakeTimers().api });
    assert.equal(scheduler.check('request'), 'skipped-not-needed');
    assert.equal(scheduler.check('watchdog'), 'skipped-not-needed');
    assert.equal(scheduler.check('startup'), 'skipped-not-needed');
    assert.equal(manager.calls.length, 0);
  }

  // 当天 04:00 之前生成（boundary 未满足）→ 必须触发而非 skipped
  {
    const manager = createMockManager({
      cacheMeta: {
        weekStartDate: '2026-12-14',
        generatedAt: new Date(bj('2026-12-19T03:59:59.999')).toISOString(),
      },
    });
    const scheduler = createScheduler({ manager, logger: createFakeLogger(), now, timers: createFakeTimers().api });
    assert.equal(scheduler.check('schedule'), 'started');
    assert.deepEqual(manager.calls[0], {
      trigger: 'schedule',
      nowMs,
      attempt: 1,
      targetKey: `2026-12-14|boundary:${boundaryIso}`,
    });
    await scheduler.whenIdle();
  }

  // 正在刷新 → skipped-refreshing（无论是否 needed）
  {
    const neededManager = createMockManager({
      cacheMeta: { weekStartDate: '2026-12-14', generatedAt: new Date(bj('2026-12-19T03:00:00')).toISOString() },
      refreshing: true,
    });
    const neededScheduler = createScheduler({
      manager: neededManager,
      logger: createFakeLogger(),
      now,
      timers: createFakeTimers().api,
    });
    assert.equal(neededScheduler.check('request'), 'skipped-refreshing');
    assert.equal(neededManager.calls.length, 0);

    const satisfiedManager = createMockManager({
      cacheMeta: { weekStartDate: '2026-12-14', generatedAt: boundaryIso },
      refreshing: true,
    });
    const satisfiedScheduler = createScheduler({
      manager: satisfiedManager,
      logger: createFakeLogger(),
      now,
      timers: createFakeTimers().api,
    });
    assert.equal(satisfiedScheduler.check('watchdog'), 'skipped-refreshing');
    assert.equal(satisfiedManager.calls.length, 0);
  }

  // startup 触发映射
  {
    const manager = createMockManager({ cacheMeta: null });
    const scheduler = createScheduler({ manager, logger: createFakeLogger(), now, timers: createFakeTimers().api });
    assert.equal(scheduler.check('startup'), 'started');
    assert.equal(manager.calls[0].trigger, 'startup');
    await scheduler.whenIdle();
  }
});

test('同 targetKey 自动退避 5 次后停止；targetKey 变化重置；手动不受 nextAttemptAt 约束', async () => {
  const clock = { now: bj('2026-12-19T09:00:00') };
  const timers = createFakeTimers();
  const logger = createFakeLogger();
  const manager = createBackoffManager(clock);
  const scheduler = createScheduler({
    manager,
    logger,
    now: () => clock.now,
    timers: timers.api,
  });

  const K = getTargetKey(manager.getCacheMeta(), clock.now);
  assert.equal(K, '2026-12-14|boundary:2026-12-18T20:00:00.000Z');
  const delays = [2 * MINUTE, 15 * MINUTE, HOUR, 4 * HOUR]; // 第 5 次后为 null

  for (let attempt = 1; attempt <= MAX_AUTO_ATTEMPTS; attempt += 1) {
    if (attempt > 1) {
      const due = Date.parse(manager.getStatus().nextAttemptAt);
      clock.now = due - 1;
      assert.equal(scheduler.check('watchdog'), 'skipped-backoff', `第 ${attempt} 次前 1ms 应退避`);
      assert.equal(manager.calls.length, attempt - 1, '退避中不得触发刷新');
      clock.now = due;
    }
    const triggerReason = attempt === 1 ? 'watchdog' : 'request';
    assert.equal(scheduler.check(triggerReason), 'started', `第 ${attempt} 次应触发`);
    await scheduler.whenIdle();
    assert.equal(manager.calls.length, attempt);
    const call = manager.calls[attempt - 1];
    assert.equal(call.attempt, attempt);
    assert.equal(call.trigger, triggerReason);
    assert.equal(call.nowMs, clock.now);
    assert.equal(call.targetKey, K);

    const status = manager.getStatus();
    assert.equal(status.lastOk, false);
    assert.equal(status.attempts, attempt);
    assert.equal(status.targetKey, K);
    if (attempt <= 4) {
      assert.equal(status.nextAttemptAt, new Date(clock.now + delays[attempt - 1]).toISOString());
      assert.equal(getAutoBackoffAt(attempt, clock.now), clock.now + delays[attempt - 1]);
    } else {
      assert.equal(status.nextAttemptAt, null);
      assert.equal(getAutoBackoffAt(attempt, clock.now), null);
    }
  }

  // 第 6 次：同 targetKey 已耗尽 → skipped-exhausted，不再调用 refresh
  assert.equal(scheduler.check('watchdog'), 'skipped-exhausted');
  clock.now += 30 * MINUTE;
  assert.equal(scheduler.check('request'), 'skipped-exhausted');
  assert.equal(manager.calls.length, MAX_AUTO_ATTEMPTS);
  // 每次自动失败都由调度器记录 refresh.failure
  const failures = logger.entries.filter((entry) => entry.event === 'refresh.failure');
  assert.equal(failures.length, MAX_AUTO_ATTEMPTS);
  assert.ok(failures.every((entry) => entry.level === 'warn' && entry.fields.code === 'timeout'));
  assert.ok(failures.every((entry) => entry.fields.attempt >= 1 && entry.fields.attempt <= MAX_AUTO_ATTEMPTS));

  // targetKey 变化（跨到次日 04:00 新边界）→ 退避计数重置为 attempt 1
  clock.now = bj('2026-12-20T09:00:00');
  const K2 = getTargetKey(manager.getCacheMeta(), clock.now);
  assert.equal(K2, '2026-12-14|boundary:2026-12-19T20:00:00.000Z');
  assert.notEqual(K2, K);
  assert.equal(scheduler.check('schedule'), 'started');
  await scheduler.whenIdle();
  assert.equal(manager.calls.length, 6);
  const resetCall = manager.calls[5];
  assert.equal(resetCall.attempt, 1);
  assert.equal(resetCall.trigger, 'schedule');
  assert.equal(resetCall.targetKey, K2);
  assert.equal(manager.getStatus().attempts, 1);
  assert.equal(manager.getStatus().targetKey, K2);
  assert.equal(manager.getStatus().nextAttemptAt, new Date(clock.now + 2 * MINUTE).toISOString());

  // 手动刷新不受 nextAttemptAt 约束：还在退避窗口内直接手动成功，清空退避
  assert.ok(Date.parse(manager.getStatus().nextAttemptAt) > clock.now);
  manager.setOutcome('success');
  const manualResult = await manager.refresh({ trigger: 'manual', nowMs: clock.now + 1000 });
  assert.deepEqual(manualResult, { ok: true });
  assert.equal(manager.calls.length, 7);
  assert.equal(manager.calls[6].trigger, 'manual');
  assert.equal(manager.getStatus().lastOk, true);
  assert.equal(manager.getStatus().attempts, 0);
  assert.equal(manager.getStatus().nextAttemptAt, null);

  // 手动成功后缓存满足边界 → 调度器轻量检查不再触发
  assert.equal(scheduler.check('watchdog'), 'skipped-not-needed');
  assert.equal(manager.calls.length, 7);
});

test('check 同步进入 refreshing，不等待网络；whenIdle 可等待完成', async () => {
  const nowMs = bj('2026-12-19T09:00:00');
  const timers = createFakeTimers();
  const logger = createFakeLogger();
  const gate = deferred();
  const manager = createMockManager({
    cacheMeta: null,
    refresh(args, m) {
      // 真实 manager.refresh 在同步阶段登记 in-flight
      m.setRefreshing(true);
      return gate.promise.then(
        (value) => {
          m.setRefreshing(false);
          return value;
        },
        (error) => {
          m.setRefreshing(false);
          throw error;
        },
      );
    },
  });
  const scheduler = createScheduler({ manager, logger, now: () => nowMs, timers: timers.api });

  // 不 await：check 立即返回 'started'，且 manager 已处于 refreshing
  const result = scheduler.check('request');
  assert.equal(result, 'started');
  assert.equal(manager.isRefreshing(), true);
  assert.equal(manager.calls.length, 1);
  // 刷新中再次 check → skipped-refreshing，不重复启动
  assert.equal(scheduler.check('watchdog'), 'skipped-refreshing');
  assert.equal(manager.calls.length, 1);

  let idleResolved = false;
  const idle = scheduler.whenIdle().then(() => {
    idleResolved = true;
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(idleResolved, false, 'whenIdle 应等待刷新完成');
  gate.resolve({ ok: true });
  await idle;
  assert.equal(idleResolved, true);
  assert.equal(manager.isRefreshing(), false);

  // 失败时 whenIdle 仍 resolve（不 reject），并记录 refresh.failure
  const gate2 = deferred();
  const manager2 = createMockManager({
    cacheMeta: null,
    refresh(args, m) {
      m.setRefreshing(true);
      return gate2.promise.then(
        (value) => {
          m.setRefreshing(false);
          return value;
        },
        (error) => {
          m.setRefreshing(false);
          throw error;
        },
      );
    },
  });
  const logger2 = createFakeLogger();
  const scheduler2 = createScheduler({
    manager: manager2,
    logger: logger2,
    now: () => nowMs,
    timers: createFakeTimers().api,
  });
  assert.equal(scheduler2.check('request'), 'started');
  const idle2 = scheduler2.whenIdle();
  gate2.reject(new RefreshError('upstream_5xx', undefined, { runId: 'run-err' }));
  await idle2; // 不应抛出
  assert.equal(manager2.isRefreshing(), false);
  const failure = logger2.entries.find((entry) => entry.event === 'refresh.failure');
  assert.ok(failure, '失败应记录 refresh.failure');
  assert.equal(failure.fields.code, 'upstream_5xx');
  assert.equal(failure.fields.trigger, 'request');
  assert.equal(failure.fields.attempt, 1);

  // 没有进行中的刷新时 whenIdle 立即 resolve
  await scheduler2.whenIdle();
});

test('stop 清除 timeout 与 10 分钟 interval，不再触发', async () => {
  const clock = { now: T_SAT_23 };
  const timers = createFakeTimers();
  const logger = createFakeLogger();
  const manager = createMockManager({ cacheMeta: satisfyingMeta(T_SAT_23) });
  const scheduler = createScheduler({
    manager,
    logger,
    now: () => clock.now,
    timers: timers.api,
  });

  scheduler.start();
  // startup 检查被跳过（缓存满足），但仍注册了 04:00 timeout 与 10 分钟 watchdog interval
  assert.equal(manager.calls.length, 0);
  assert.equal(timers.timeouts.size, 1);
  assert.equal(timers.intervals.size, 1);
  const timeoutId = [...timers.timeouts.keys()][0];
  const [intervalId, intervalEntry] = [...timers.intervals.entries()][0];
  assert.equal(intervalEntry.delay, 600000);
  assert.equal(scheduler.getNextTimerAt(), BOUNDARY_SUN_04);
  const capturedTimeoutFn = [...timers.timeouts.values()][0].fn;
  const capturedIntervalFn = intervalEntry.fn;

  scheduler.stop();
  assert.equal(timers.timeouts.size, 0);
  assert.equal(timers.intervals.size, 0);
  assert.ok(timers.cleared.some((item) => item.type === 'timeout' && item.id === timeoutId));
  assert.ok(timers.cleared.some((item) => item.type === 'interval' && item.id === intervalId));
  assert.equal(scheduler.getNextTimerAt(), null);

  // 停止后即使遗留回调被误触发，也不得再调用 check/refresh 或重新挂计时器
  clock.now = bj('2026-12-21T09:00:00');
  capturedTimeoutFn();
  capturedIntervalFn();
  await Promise.resolve();
  assert.equal(manager.calls.length, 0);
  assert.equal(timers.timeouts.size, 0);
  assert.equal(timers.intervals.size, 0);
  await scheduler.whenIdle();
});

test('watchdog interval 触发 check(watchdog)；定时器回调异常记日志并继续自续；start 幂等', async () => {
  // 1) watchdog interval：缓存变为未满足后，interval 回调触发 watchdog 刷新
  {
    const clock = { now: T_SAT_23 };
    const timers = createFakeTimers();
    const logger = createFakeLogger();
    const manager = createMockManager({ cacheMeta: satisfyingMeta(T_SAT_23) });
    const scheduler = createScheduler({
      manager,
      logger,
      now: () => clock.now,
      timers: timers.api,
    });
    scheduler.start();
    assert.equal(manager.calls.length, 0);
    const intervalEntry = [...timers.intervals.values()][0];
    assert.equal(intervalEntry.delay, 600000);

    // 模拟缓存失去 04:00 边界覆盖（周一致但 generatedAt 早于当天 04:00）
    manager.setMeta({
      weekStartDate: '2026-12-14',
      generatedAt: new Date(bj('2026-12-19T03:00:00')).toISOString(),
    });
    intervalEntry.fn();
    assert.equal(manager.calls.length, 1);
    assert.equal(manager.calls[0].trigger, 'watchdog');
    assert.equal(manager.calls[0].attempt, 1);
    await scheduler.whenIdle();
    scheduler.stop();
  }

  // 2) 定时器回调异常：logger 记录错误，且仍无条件重排下一次 04:00
  {
    const clock = { now: T_SAT_23 };
    const timers = createFakeTimers();
    const logger = createFakeLogger();
    const manager = createMockManager({ cacheMeta: satisfyingMeta(T_SAT_23) });
    const scheduler = createScheduler({
      manager,
      logger,
      now: () => clock.now,
      timers: timers.api,
    });
    scheduler.start();
    scheduler.start(); // 幂等：不重复注册
    assert.equal(timers.timeouts.size, 1);
    assert.equal(timers.intervals.size, 1);
    assert.equal(manager.calls.length, 0);

    let throwOnce = true;
    manager.getCacheMeta = () => {
      if (throwOnce) {
        throwOnce = false;
        throw new Error('boom');
      }
      return null;
    };
    clock.now = BOUNDARY_SUN_04;
    fireOnlyTimeout(timers);
    const errorEntry = logger.entries.find((entry) => entry.level === 'error');
    assert.ok(errorEntry, '定时器回调异常应记日志');
    assert.equal(errorEntry.event, 'scheduler.timer_error');
    assert.equal(manager.calls.length, 0);
    // 异常后仍重排到下一个 04:00
    assert.equal(timers.timeouts.size, 1);
    assert.equal(scheduler.getNextTimerAt(), bj('2026-12-21T04:00:00'));
    scheduler.stop();
  }
});
