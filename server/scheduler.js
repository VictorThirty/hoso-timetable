/**
 * 刷新调度器：04:00 北京时间定时（setTimeout 自续）、10 分钟看门狗检查、
 * 以及由 GET /api/schedule 调用的轻量 check。只做同步判断，不等待网络。
 *
 * - check(reason) 同步读取 manager.getCacheMeta()/getStatus()/isRefreshing()，
 *   需要刷新时同步调用 manager.refresh({trigger,nowMs,attempt,targetKey}) 并立即返回；
 *   返回 'started' | 'skipped-refreshing' | 'skipped-not-needed' | 'skipped-backoff' | 'skipped-exhausted'。
 * - needed = 无缓存 或 周不一致（computeIsStale）或最近 04:00 边界未满足（isBoundarySatisfied）。
 * - 同 targetKey 自动退避：沿用 status.json 的 attempts/nextAttemptAt/targetKey；
 *   最多 MAX_AUTO_ATTEMPTS(5) 次；nextAttemptAt 严格晚于当前时刻时退避；targetKey 变化重置为 1。
 * - start()：挂 04:00 setTimeout（回调只 check('schedule') 一次，随后无条件重排下一次）、
 *   挂 watchdogIntervalMs（默认 600000ms）setInterval 调 check('watchdog')，再 check('startup')。
 * - stop()：清除两个计时器并清空 current；whenIdle() 等待当前 refresh Promise 结束（不 reject）。
 */

import {
  MAX_AUTO_ATTEMPTS,
  computeIsStale,
  getNextRefreshAt,
  getTargetKey,
  isBoundarySatisfied,
} from '../shared/time.js';

const REASON_TRIGGERS = Object.freeze({
  startup: 'startup',
  schedule: 'schedule',
  watchdog: 'watchdog',
  request: 'request',
});
const DEFAULT_WATCHDOG_INTERVAL_MS = 600000;

function mapReason(reason) {
  return Object.prototype.hasOwnProperty.call(REASON_TRIGGERS, reason) ? REASON_TRIGGERS[reason] : 'request';
}

export function createScheduler({
  manager,
  logger = null,
  now = Date.now,
  timers = { setTimeout, clearTimeout, setInterval, clearInterval },
  watchdogIntervalMs = DEFAULT_WATCHDOG_INTERVAL_MS,
} = {}) {
  if (!manager || typeof manager.refresh !== 'function') {
    throw new TypeError('createScheduler 需要 manager');
  }
  const nowFn = typeof now === 'function' ? now : () => Number(now);
  const timerApi = timers ?? {};
  const intervalMs =
    Number.isFinite(watchdogIntervalMs) && watchdogIntervalMs > 0
      ? watchdogIntervalMs
      : DEFAULT_WATCHDOG_INTERVAL_MS;

  let started = false;
  let timerId = null;
  let watchdogId = null;
  let nextTimerAt = null;
  let current = null;

  function log(level, event, fields) {
    if (!logger) return;
    try {
      const fn = logger[level];
      if (typeof fn === 'function') fn.call(logger, event, fields);
    } catch {
      // 日志失败不得影响调度
    }
  }

  function logRefreshFailure(trigger, attempt, error) {
    const code =
      error && typeof error.code === 'string' && error.code !== '' ? error.code : 'internal_error';
    const message =
      error && typeof error.message === 'string' && error.message !== ''
        ? error.message
        : '自动刷新失败。';
    const fields = { trigger, attempt, code, message };
    if (error && typeof error.runId === 'string' && error.runId !== '') fields.runId = error.runId;
    log('warn', 'refresh.failure', fields);
  }

  function logCheckError(event, reason, error) {
    const code =
      error && typeof error.code === 'string' && error.code !== '' ? error.code : 'internal_error';
    log('error', event, {
      code,
      message: '调度检查失败，稍后继续重试。',
      data: { reason },
    });
  }

  function scheduleNext() {
    const currentMs = nowFn();
    const t = Number.isFinite(currentMs) ? currentMs : Date.now();
    const target = getNextRefreshAt(t);
    nextTimerAt = target;
    const delay = Math.max(0, target - t);
    timerId = timerApi.setTimeout(onScheduleTick, delay);
  }

  function onScheduleTick() {
    timerId = null;
    if (!started) return;
    nextTimerAt = null;
    try {
      check('schedule');
    } catch (error) {
      logCheckError('scheduler.timer_error', 'schedule', error);
    } finally {
      // 无条件自续：即使 check 抛错或跳过，也重算下一个 04:00
      if (started) scheduleNext();
    }
  }

  function onWatchdogTick() {
    if (!started) return;
    try {
      check('watchdog');
    } catch (error) {
      logCheckError('scheduler.timer_error', 'watchdog', error);
    }
  }

  function start() {
    if (started) return;
    started = true;
    scheduleNext();
    watchdogId = timerApi.setInterval(onWatchdogTick, intervalMs);
    try {
      check('startup');
    } catch (error) {
      logCheckError('scheduler.timer_error', 'startup', error);
    }
  }

  function stop() {
    started = false;
    if (timerId !== null) {
      timerApi.clearTimeout(timerId);
      timerId = null;
    }
    if (watchdogId !== null) {
      timerApi.clearInterval(watchdogId);
      watchdogId = null;
    }
    nextTimerAt = null;
    current = null;
  }

  /**
   * 轻量检查：纯同步计算，不 await；需要刷新时同步调用 manager.refresh 并立即返回 'started'。
   * @param {'startup'|'schedule'|'watchdog'|'request'} reason
   * @returns {'started'|'skipped-refreshing'|'skipped-not-needed'|'skipped-backoff'|'skipped-exhausted'}
   */
  function check(reason) {
    const trigger = mapReason(reason);
    if (manager.isRefreshing()) return 'skipped-refreshing';

    const nowMs = nowFn();
    const meta = manager.getCacheMeta();
    const generatedAtMs = meta ? Date.parse(meta.generatedAt ?? '') : Number.NaN;
    const needed =
      !meta || computeIsStale(meta, nowMs) || !isBoundarySatisfied(generatedAtMs, nowMs);
    if (!needed) return 'skipped-not-needed';

    const targetKey = getTargetKey(meta, nowMs);
    const status = manager.getStatus() ?? {};
    const sameTargetFail = status.lastOk === false && status.targetKey === targetKey;

    let attempt = 1;
    if (sameTargetFail) {
      const attempts = Number.isInteger(status.attempts) && status.attempts > 0 ? status.attempts : 0;
      if (attempts >= MAX_AUTO_ATTEMPTS) {
        log('info', 'refresh.backoff', {
          trigger,
          attempt: attempts,
          data: { reason: 'exhausted' },
        });
        return 'skipped-exhausted';
      }
      if (status.nextAttemptAt && Date.parse(status.nextAttemptAt) > nowMs) {
        log('info', 'refresh.backoff', {
          trigger,
          attempt: attempts,
          data: { reason: 'backoff' },
        });
        return 'skipped-backoff';
      }
      attempt = attempts + 1;
    }

    let refreshResult;
    try {
      refreshResult = manager.refresh({ trigger, nowMs, attempt, targetKey });
    } catch (error) {
      // 理论上 refresh 为 async，不会同步抛错；仍兜底记录，避免拖垮定时器
      logRefreshFailure(trigger, attempt, error);
      return 'started';
    }

    log('info', 'schedule.due', {
      trigger,
      attempt,
      data: { reason: typeof reason === 'string' ? reason : 'request' },
    });

    const tracked = Promise.resolve(refreshResult).then(
      () => undefined,
      (error) => {
        logRefreshFailure(trigger, attempt, error);
      },
    );
    current = tracked;
    tracked.then(() => {
      if (current === tracked) current = null;
    });
    return 'started';
  }

  function whenIdle() {
    const pending = current;
    if (!pending) return Promise.resolve();
    return pending.then(
      () => undefined,
      () => undefined,
    );
  }

  function getNextTimerAt() {
    return nextTimerAt;
  }

  return { start, stop, check, whenIdle, getNextTimerAt };
}
