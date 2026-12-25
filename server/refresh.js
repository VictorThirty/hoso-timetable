/**
 * 刷新单飞管理器（§4.3 / §4.4）：把存储、抓取与运行期状态合成 200/202/503 快照与 health。
 *
 * 规则摘要：
 * - 单飞：任何触发者（启动/定时/看门狗/手动/CLI）共享同一个 in-flight Promise；
 *   新刷新在同步阶段先写入 inFlight 再进入异步体，紧接着的 getSnapshot 立即看到 refreshing=true。
 * - 手动冷却：仅 trigger==='manual' 受限；上次手动（成功或失败）完成时刻起 10 秒内抛
 *   RefreshError('cooldown', {retryAfterSec})；自动/cli 触发绕过手动冷却且不写入手动冷却时间；
 *   有 manual waiter 加入的飞行完成后同样开始手动冷却。
 * - 缓存不覆盖：只有抓取、以完成时刻重写 generatedAt/nextRefreshAt、schema+不变量校验、
 *   原子写盘全部成功后才替换内存缓存；任何失败只更新 status.json。
 * - 自动退避：带 attempt 的自动调用失败时写 attempts=attempt、nextAttemptAt=getAutoBackoffAt(attempt, now)
 *   （null 保留 null）；手动失败保留既有 attempts/nextAttemptAt/targetKey，不增加；任何成功清空为 0/null。
 * - 快照：有缓存总是 200（即使 isStale/refreshing/lastError）；无缓存刷新中 202 preparing；
 *   无缓存且最近失败 503 带 runId/attemptedAt；其他无缓存 503 no_cache。
 */

import { randomUUID } from 'node:crypto';

import {
  computeIsStale,
  getAutoBackoffAt,
  getNextRefreshAt,
  getTargetKey,
  getWeekInfo,
  isBoundarySatisfied,
} from '../shared/time.js';
import { createRefreshBudget } from './lib/fetch-json.js';
import { ERROR_MESSAGES, RefreshError } from './lib/errors.js';
import { assertScheduleInvariants, validateScheduleDoc } from './lib/schema.js';

export const HEALTH_APP_ID = 'hoso-timetable';

const MANUAL_COOLDOWN_MS = 10_000;
const MANUAL_COOLDOWN_MAX_SEC = 10;
const REFRESH_BUDGET_MS = 55_000;
const DEFAULT_CLOCK_SKEW_WARN_MS = 300_000;
const PREPARING_MESSAGE = '正在准备第一份数据，请稍候。';
const FALLBACK_ERROR_MESSAGE = '更新失败，请稍后重试。';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cloneStatus(status) {
  return {
    ...status,
    lastError: status.lastError ? { code: status.lastError.code, message: status.lastError.message } : null,
  };
}

function createDefaultStatus() {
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

/**
 * 把任意抓取/持久化异常规范为 RefreshError：
 * - 已是 RefreshError：保留 code（消息按 code 的默认中文提示，不泄漏上游原文）；
 * - 普通对象/错误带已知 ERROR_MESSAGES code：保留该 code；
 * - 其余未知错误：network_unreachable。
 */
function normalizeRefreshError(error) {
  if (error instanceof RefreshError) {
    const message = ERROR_MESSAGES[error.code] ?? FALLBACK_ERROR_MESSAGE;
    return { code: error.code, message, status: error.status ?? null, cause: error };
  }
  if (
    error &&
    typeof error === 'object' &&
    typeof error.code === 'string' &&
    error.code !== '' &&
    Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, error.code)
  ) {
    return {
      code: error.code,
      message: ERROR_MESSAGES[error.code],
      status: typeof error.status === 'number' ? error.status : null,
      cause: error,
    };
  }
  return {
    code: 'network_unreachable',
    message: ERROR_MESSAGES.network_unreachable,
    status: null,
    cause: error ?? null,
  };
}

/**
 * 创建刷新单飞管理器。
 * getSnapshot/getHealth 每次按传入（或当前）时刻重算运行期字段；不修改缓存文档本身。
 */
export function createRefreshManager({
  storage,
  fetchSchedule,
  logger = null,
  config = null,
  serviceInfo = {},
  now = Date.now,
  idFactory = randomUUID,
  newBudget = createRefreshBudget,
  clockSkewWarnMs = DEFAULT_CLOCK_SKEW_WARN_MS,
  onSuccess = null,
} = {}) {
  if (!storage || typeof storage.acquireLock !== 'function') {
    throw new TypeError('createRefreshManager 需要 storage');
  }
  if (typeof fetchSchedule !== 'function') {
    throw new TypeError('createRefreshManager 需要 fetchSchedule 函数');
  }

  const nowFn = typeof now === 'function' ? now : () => Number(now);
  const nextRunId = typeof idFactory === 'function' ? idFactory : () => randomUUID();
  const makeBudget = typeof newBudget === 'function' ? newBudget : createRefreshBudget;
  const skewThresholdMs =
    Number.isFinite(clockSkewWarnMs) && clockSkewWarnMs >= 0
      ? clockSkewWarnMs
      : DEFAULT_CLOCK_SKEW_WARN_MS;
  const info = isPlainObject(serviceInfo) ? serviceInfo : {};
  const startedAtMs = Number.isFinite(info.startedAtMs) ? info.startedAtMs : nowFn();
  const authRequired = Boolean(config?.authRequired);

  /** @type {{schemaVersion:number, meta:object, items:object[]}|null} */
  let cache = null;
  /** @type {'ok'|'missing'|'corrupt'} */
  let lastLoadState = 'missing';
  let status = createDefaultStatus();
  /** @type {{runId:string, startedAtMs:number, startedAtIso:string, promise:Promise<any>|null, manualWaiter:boolean}|null} */
  let inFlight = null;
  let lastManualCompletedAt = null;
  const isSqliteStorage = Boolean(
    storage && storage.kind === 'sqlite' && typeof storage.getStateVersion === 'function',
  );
  let seenVersion = null;
  let initialized = false;

  function refreshSeenVersion() {
    if (!isSqliteStorage) return;
    try {
      seenVersion = storage.getStateVersion();
    } catch {
      seenVersion = null;
    }
  }

  function applyLoadedCache(loaded) {
    if (loaded && loaded.state === 'ok') {
      cache = loaded.doc;
      lastLoadState = 'ok';
    } else if (loaded && loaded.state === 'corrupt') {
      cache = null;
      lastLoadState = 'corrupt';
    } else {
      cache = null;
      lastLoadState = 'missing';
    }
  }

  function applyLoadedStatus(loadedStatus) {
    status = isPlainObject(loadedStatus)
      ? { ...createDefaultStatus(), ...cloneStatus(loadedStatus) }
      : createDefaultStatus();
  }

  function syncFromStorage() {
    if (!isSqliteStorage || !initialized) return;
    try {
      const current = storage.getStateVersion();
      if (
        seenVersion &&
        current &&
        current.schedule === seenVersion.schedule &&
        current.status === seenVersion.status
      ) {
        return;
      }
      const loaded = storage.loadCache();
      if (loaded && typeof loaded.then === 'function') return;
      applyLoadedCache(loaded);
      applyLoadedStatus(storage.loadStatus());
      seenVersion = current;
    } catch (error) {
      log('warn', 'storage_sync_failed', {
        message: '读取共享数据库最新状态失败，暂时沿用内存快照。',
      });
    }
  }

  function crossProcessRefreshing() {
    if (!isSqliteStorage || inFlight !== null) return false;
    try {
      return Boolean(storage.readLock());
    } catch {
      return false;
    }
  }

  function log(level, event, fields) {
    if (!logger) return;
    try {
      const fn = logger[level];
      if (typeof fn === 'function') fn.call(logger, event, fields);
    } catch {
      // 日志失败不得影响刷新流程
    }
  }

  function safeNow(fallbackMs) {
    const value = nowFn();
    return Number.isFinite(value) ? value : fallbackMs;
  }

  // ---------------------------------------------------------------------------
  // 生命周期
  // ---------------------------------------------------------------------------

  async function init() {
    try {
      await storage.ensureDirs();
    } catch (error) {
      log('warn', 'storage_init_failed', { message: '创建数据目录失败，稍后写入可能失败。' });
    }
    try {
      await storage.cleanStaleTemps(600_000);
    } catch (error) {
      log('warn', 'temp_cleanup_failed', { message: '清理陈旧临时文件失败。' });
    }
    const loaded = await storage.loadCache();
    applyLoadedCache(loaded);
    const loadedStatus = storage.loadStatus();
    applyLoadedStatus(loadedStatus);
    initialized = true;
    refreshSeenVersion();
    log('info', 'cache.loaded', {
      data: { mode: lastLoadState, items: cache ? cache.items.length : 0 },
    });
    return { loadState: lastLoadState, hasCache: cache !== null };
  }

  // ---------------------------------------------------------------------------
  // 运行期只读访问
  // ---------------------------------------------------------------------------

  function getCacheMeta() {
    syncFromStorage();
    return cache ? cache.meta : null;
  }

  function getStatus() {
    syncFromStorage();
    return cloneStatus(status);
  }

  function isRefreshing() {
    syncFromStorage();
    return inFlight !== null || crossProcessRefreshing();
  }

  function getLastLoadState() {
    return lastLoadState;
  }

  function computeCooldown(nowMs) {
    if (lastManualCompletedAt === null) return { seconds: 0, availableAtMs: null };
    const availableAtMs = lastManualCompletedAt + MANUAL_COOLDOWN_MS;
    const remainingMs = availableAtMs - nowMs;
    if (!(remainingMs > 0)) return { seconds: 0, availableAtMs: null };
    const seconds = Math.min(
      MANUAL_COOLDOWN_MAX_SEC,
      Math.max(1, Math.ceil(remainingMs / 1000)),
    );
    return { seconds, availableAtMs };
  }

  /** 仅当最近一次尝试失败且 attemptedAt >= 缓存 generatedAt 时暴露 lastError。 */
  function exposedLastError(doc) {
    if (!doc || status.lastOk !== false || !status.lastError || !status.lastAttemptAt) return null;
    const attemptedAtMs = Date.parse(status.lastAttemptAt);
    const generatedAtMs = Date.parse(doc.meta?.generatedAt ?? '');
    if (!Number.isFinite(attemptedAtMs) || !Number.isFinite(generatedAtMs)) return null;
    if (attemptedAtMs < generatedAtMs) return null;
    return { code: status.lastError.code, message: status.lastError.message };
  }

  function buildRuntimeMeta(doc, nowMs) {
    const cooldown = computeCooldown(nowMs);
    return {
      ...doc.meta,
      nextRefreshAt: new Date(getNextRefreshAt(nowMs)).toISOString(),
      isStale: computeIsStale(doc.meta, nowMs),
      lastAttemptAt: status.lastAttemptAt ?? null,
      lastError: exposedLastError(doc),
      refreshing: inFlight !== null || crossProcessRefreshing(),
      manualCooldownSec: cooldown.seconds,
      manualRefreshAvailableAt:
        cooldown.availableAtMs === null ? null : new Date(cooldown.availableAtMs).toISOString(),
      authRequired,
    };
  }

  // ---------------------------------------------------------------------------
  // GET /api/schedule 快照
  // ---------------------------------------------------------------------------

  function getSnapshot(nowMs) {
    syncFromStorage();
    const t = nowMs === undefined || nowMs === null ? nowFn() : nowMs;
    const serverNow = new Date(t).toISOString();

    if (cache) {
      const meta = buildRuntimeMeta(cache, t);
      return {
        status: 200,
        body: {
          meta,
          items: structuredClone(cache.items),
          catalog: structuredClone(cache.catalog ?? []),
          serverNow,
        },
      };
    }

    if (inFlight) {
      return {
        status: 202,
        body: {
          status: 'preparing',
          message: PREPARING_MESSAGE,
          runId: inFlight.runId,
          serverNow,
        },
      };
    }

    if (status.lastOk === false && status.lastError && status.lastAttemptAt) {
      const code = status.lastError.code;
      const message =
        typeof status.lastError.message === 'string' && status.lastError.message !== ''
          ? status.lastError.message
          : ERROR_MESSAGES[code] ?? FALLBACK_ERROR_MESSAGE;
      return {
        status: 503,
        body: {
          error: {
            code,
            message,
            runId: status.runId ?? null,
            attemptedAt: status.lastAttemptAt,
          },
        },
      };
    }

    return {
      status: 503,
      body: { error: { code: 'no_cache', message: ERROR_MESSAGES.no_cache, runId: null } },
    };
  }

  // ---------------------------------------------------------------------------
  // GET /api/health
  // ---------------------------------------------------------------------------

  function getHealth(nowMs) {
    syncFromStorage();
    const t = nowMs === undefined || nowMs === null ? nowFn() : nowMs;
    const meta = cache ? cache.meta : null;
    const generatedAt = meta?.generatedAt ?? null;
    const generatedAtMs = typeof generatedAt === 'string' ? Date.parse(generatedAt) : Number.NaN;
    const flight = inFlight;

    let lastAttempt = null;
    if (status.lastAttemptAt) {
      lastAttempt = {
        at: status.lastAttemptAt,
        ok: status.lastOk === true,
        error: status.lastError
          ? { code: status.lastError.code, message: status.lastError.message }
          : null,
      };
    }

    return {
      app: HEALTH_APP_ID,
      version: info.version ?? '0.0.0',
      pid: info.pid ?? process.pid,
      port: info.port ?? null,
      host: info.host ?? '127.0.0.1',
      startedAt: new Date(startedAtMs).toISOString(),
      uptimeSec: Math.max(0, Math.floor((t - startedAtMs) / 1000)),
      dataDir: info.dataDir ?? storage.paths?.dataDir ?? null,
      cache: {
        state: cache ? 'ok' : lastLoadState === 'corrupt' ? 'corrupt' : 'missing',
        generatedAt,
        weekStartDate: meta?.weekStartDate ?? null,
        isStale: computeIsStale(meta, t),
      },
      boundarySatisfied:
        cache !== null && Number.isFinite(generatedAtMs) && isBoundarySatisfied(generatedAtMs, t),
      refreshing: flight !== null || crossProcessRefreshing(),
      // 挂死判断只读 refreshStartedAt（本次 in-flight 的开始时刻），绝不取 lastAttempt.at
      refreshStartedAt: flight
        ? flight.startedAtIso ?? new Date(flight.startedAtMs).toISOString()
        : null,
      refreshRunId: flight ? flight.runId : null,
      nextRefreshAt: new Date(getNextRefreshAt(t)).toISOString(),
      lastAttempt,
      sourceMode: {
        anilist: 'live',
        bangumiData: meta?.sources?.bangumiData?.mode ?? 'none',
      },
    };
  }

  // ---------------------------------------------------------------------------
  // 刷新单飞
  // ---------------------------------------------------------------------------

  async function executeFlight(flight, { trigger, attempt, targetKey }) {
    const runId = flight.runId;
    const startedAtMsFlight = flight.startedAtMs;
    const attemptedIso = flight.startedAtIso;
    let lock = null;

    try {
      lock = await storage.acquireLock({ runId, nowMs: startedAtMsFlight });
      const budget = makeBudget(REFRESH_BUDGET_MS, nowFn);
      const week = getWeekInfo(startedAtMsFlight);
      const result = await fetchSchedule({
        week,
        nowMs: startedAtMsFlight,
        budget,
        runId,
      });
      const fetched = isPlainObject(result) ? result : {};

      // 时钟偏差：只告警（日志），不改系统时间、不影响刷新结果
      const skewMs = fetched.clockSkewMs;
      if (typeof skewMs === 'number' && Number.isFinite(skewMs) && Math.abs(skewMs) > skewThresholdMs) {
        log('warn', 'clock.skew', {
          runId,
          message: `本机时钟与数据源相差约 ${Math.round(Math.abs(skewMs) / 1000)} 秒，建议校准系统时间。`,
          data: { reason: skewMs > 0 ? 'local_clock_behind' : 'local_clock_ahead' },
        });
      }

      let doc;
      try {
        doc = structuredClone(fetched.doc);
      } catch {
        throw new RefreshError('bad_payload');
      }
      if (!isPlainObject(doc) || !isPlainObject(doc.meta)) {
        throw new RefreshError('bad_payload');
      }

      // 以完成时刻重写 generatedAt / nextRefreshAt，不信任抓取期间写入的旧值
      const finishedAt = safeNow(startedAtMsFlight);
      doc.meta.generatedAt = new Date(finishedAt).toISOString();
      doc.meta.nextRefreshAt = new Date(getNextRefreshAt(finishedAt)).toISOString();

      const validation = validateScheduleDoc(doc);
      if (!validation.ok) throw new RefreshError('bad_payload');
      const invariantErrors = assertScheduleInvariants(doc);
      if (invariantErrors.length > 0) throw new RefreshError('bad_payload');

      // 写盘成功后才替换内存缓存（缓存不覆盖原则）
      await storage.saveSchedule(doc);
      cache = doc;
      lastLoadState = 'ok';
      refreshSeenVersion();

      const durationMs = Math.max(0, finishedAt - startedAtMsFlight);
      const nextStatus = {
        schemaVersion: 1,
        lastAttemptAt: attemptedIso,
        lastOk: true,
        lastError: null,
        lastSuccessAt: new Date(finishedAt).toISOString(),
        trigger,
        runId,
        durationMs,
        attempts: 0,
        targetKey: targetKey ?? getTargetKey(doc.meta, finishedAt),
        nextAttemptAt: null,
      };
      status = nextStatus;
      try {
        await storage.saveStatus(nextStatus);
        refreshSeenVersion();
      } catch (statusError) {
        log('warn', 'refresh_status_write_failed', {
          runId,
          trigger,
          durationMs,
          code: statusError?.code ?? 'cache_io',
          message: '刷新成功但状态文件写入失败。',
        });
      }
      // 刷新成功后同步离线快照；失败只记日志，不影响本次刷新的成功判定。
      if (typeof onSuccess === 'function') {
        try {
          await onSuccess(doc, { trigger, runId });
        } catch (hookError) {
          log('warn', 'refresh_success_hook_failed', {
            runId,
            trigger,
            code: hookError?.code ?? 'unknown',
            message: '刷新成功后的附加处理失败。',
          });
        }
      }
      log('info', 'refresh.success', {
        runId,
        trigger,
        durationMs,
        data: { items: doc.items.length, weekTotal: doc.meta.weekTotal },
      });
      return finishedAt;
    } catch (error) {
      const normalized = normalizeRefreshError(error);
      const failedAt = safeNow(startedAtMsFlight);
      const durationMs = Math.max(0, failedAt - startedAtMsFlight);
      const prev = status;
      const isAuto = Number.isInteger(attempt) && attempt > 0;
      const lastSuccessAt = prev.lastSuccessAt ?? cache?.meta?.generatedAt ?? null;

      let nextStatus;
      if (isAuto) {
        // 自动单目标退避：attempt 1→+2m、2→+15m、3→+1h、4→+4h、5→null（停手）
        const backoffAt = getAutoBackoffAt(attempt, failedAt);
        nextStatus = {
          schemaVersion: 1,
          lastAttemptAt: attemptedIso,
          lastOk: false,
          lastError: { code: normalized.code, message: normalized.message },
          lastSuccessAt,
          trigger,
          runId,
          durationMs,
          attempts: attempt,
          targetKey: targetKey ?? prev.targetKey ?? null,
          nextAttemptAt: backoffAt === null ? null : new Date(backoffAt).toISOString(),
        };
      } else {
        // 手动/cli 失败：保留既有自动退避状态，不增加 attempts
        nextStatus = {
          schemaVersion: 1,
          lastAttemptAt: attemptedIso,
          lastOk: false,
          lastError: { code: normalized.code, message: normalized.message },
          lastSuccessAt,
          trigger,
          runId,
          durationMs,
          attempts: Number.isInteger(prev.attempts) ? prev.attempts : 0,
          targetKey: prev.targetKey ?? null,
          nextAttemptAt: prev.nextAttemptAt ?? null,
        };
      }
      status = nextStatus;
      try {
        await storage.saveStatus(nextStatus);
        refreshSeenVersion();
      } catch (statusError) {
        log('warn', 'refresh_status_write_failed', {
          runId,
          trigger,
          durationMs,
          code: statusError?.code ?? 'cache_io',
          message: '刷新失败且状态文件写入失败。',
        });
      }
      log('warn', 'refresh.failure', {
        runId,
        trigger,
        durationMs,
        code: normalized.code,
        message: normalized.message,
        ...(isAuto ? { attempt } : {}),
      });
      // 对外错误统一带 runId/attemptedAt；不带上游 retryAfterSec（仅 429 手动冷却使用）
      throw new RefreshError(normalized.code, normalized.message, {
        runId,
        attemptedAt: attemptedIso,
        status: normalized.status,
        cause: normalized.cause,
      });
    } finally {
      if (lock) {
        try {
          await lock.release();
        } catch (releaseError) {
          log('warn', 'lock_release_failed', { runId, message: '释放刷新锁失败。' });
        }
      }
      if (flight.manualWaiter) {
        lastManualCompletedAt = safeNow(startedAtMsFlight);
      }
      if (inFlight === flight) inFlight = null;
    }
  }

  /**
   * 发起或加入刷新。成功 resolve 为与 GET 200 同形的 `{meta, items, serverNow}`；
   * 失败 reject 为带 runId/attemptedAt 的 RefreshError；冷却中 reject `cooldown`（带 retryAfterSec）。
   */
  async function refresh({ trigger = 'manual', nowMs, attempt = null, targetKey = null } = {}) {
    const t = nowMs === undefined || nowMs === null ? nowFn() : nowMs;
    const trig = typeof trigger === 'string' && trigger !== '' ? trigger : 'manual';
    const isManualTrigger = trig === 'manual';
    const attemptNumber = Number.isInteger(attempt) && attempt > 0 ? attempt : null;
    const key = typeof targetKey === 'string' && targetKey !== '' ? targetKey : null;

    if (isManualTrigger) {
      const cooldown = computeCooldown(t);
      if (cooldown.seconds > 0) {
        throw new RefreshError('cooldown', ERROR_MESSAGES.cooldown, {
          retryAfterSec: cooldown.seconds,
        });
      }
    }

    if (inFlight) {
      // 加入同一单飞，不新增外部请求；手动加入者让本次飞行完成后进入手动冷却
      if (isManualTrigger) inFlight.manualWaiter = true;
      return inFlight.promise;
    }

    const runId = String(nextRunId());
    const flight = {
      runId,
      startedAtMs: t,
      startedAtIso: new Date(t).toISOString(),
      promise: null,
      manualWaiter: isManualTrigger,
    };
    // 同步登记 in-flight：紧接着调用 getSnapshot 会看到 refreshing=true / 202 preparing
    inFlight = flight;
    flight.promise = executeFlight(flight, {
      trigger: trig,
      attempt: attemptNumber,
      targetKey: key,
    }).then((completedAtMs) => getSnapshot(completedAtMs).body);
    return flight.promise;
  }

  return {
    init,
    getSnapshot,
    refresh,
    getHealth,
    getCacheMeta,
    getStatus,
    isRefreshing,
    getLastLoadState,
  };
}
