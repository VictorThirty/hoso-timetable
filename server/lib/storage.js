/**
 * 缓存/状态/锁的文件持久化（§4.4）。
 *
 * - paths：dataDir/data/cache/logs 与 schedule.json、status.json、refresh.lock、corruptPath(ts)。
 * - loadCache：读文件（ENOENT→missing）→ JSON.parse → validateScheduleDoc → assertScheduleInvariants；
 *   任何失败把 schedule.json 改名为 schedule.corrupt-<北京时间 yyyyMMdd-HHmmss>.json 并返回
 *   {state:'corrupt', reason, quarantined}；不改名失败也仍返回 corrupt（quarantined:null，原文件保留）。
 * - saveSchedule/saveStatus：经 atomicWriteFile 原子写（临时文件 → fsync → rename），失败抛 cache_io 且保留旧文件。
 * - 跨进程锁：refresh.lock 以 `wx` 互斥创建，内容 {pid, createdAt, runId}；超过 120 秒、pid 不存活可抢占；
 *   空/半写/不可解析的锁（open('wx') 与 writeFile 之间存在空文件窗口）只有 mtime 超过 2 秒宽限期才可抢占；
 *   等待者每 100ms 轮询，超时（默认 2s）抛 RefreshError('lock_busy')；所有重试分支（含陈旧锁抢占失败）
 *   都必须经过统一的等待预算与 sleep 门禁，不得出现无间隔的异步紧循环；
 *   释放前重读锁，仅当 runId 相同才删除；抢占前重读确认锁未被替换。
 * - cleanStaleTemps：清理 data/ 与 cache/ 下名称含 `.tmp-` 且 mtime 超过 maxAgeMs（默认 10 分钟）的残留临时文件。
 *
 * 可选依赖 fsImpl / retryDelays / sleepImpl 仅用于离线单测注入（默认真实文件系统）。
 */

import fs from 'node:fs';
import path from 'node:path';

import { getBeijingParts } from '../../shared/time.js';
import { RefreshError } from './errors.js';
import { atomicWriteFile } from './atomic-file.js';
import { assertScheduleInvariants, validateScheduleDoc } from './schema.js';

const LOCK_STALE_MS = 120_000;
const LOCK_POLL_MS = 100;
const LOCK_DEFAULT_WAIT_MS = 2_000;
// 空/半写/不可解析的锁文件宽限期：tryCreateLock 先 open('wx') 再 writeFile，该窗口内锁文件为空，
// 其他进程不得据此立即抢占；仅当锁文件 mtime（真实墙钟）超过该宽限期才视为崩溃残留。
const INVALID_LOCK_GRACE_MS = 2_000;
const CLEAN_MAX_AGE_MS = 600_000;
const TMP_MARKER = '.tmp-';

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 北京时间 yyyyMMdd-HHmmss（隔离文件名用）。 */
function beijingStamp(ms) {
  const p = getBeijingParts(ms);
  return `${p.year}${pad2(p.month)}${pad2(p.day)}-${pad2(p.hour)}${pad2(p.minute)}${pad2(p.second)}`;
}

function stripBom(text) {
  return typeof text === 'string' && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function safeLog(logger, level, event, fields) {
  if (!logger) return;
  try {
    const fn = logger[level];
    if (typeof fn === 'function') fn.call(logger, event, fields);
  } catch {
    // 日志失败不得影响持久化路径
  }
}

const defaultSleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** pid 是否存活：ESRCH=死，EPERM=活（存在但无权限）。 */
function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function parseLockText(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (typeof parsed.runId !== 'string' || parsed.runId === '') return null;
  if (!Number.isInteger(parsed.pid) || parsed.pid <= 0) return null;
  if (typeof parsed.createdAt !== 'string') return null;
  return { pid: parsed.pid, createdAt: parsed.createdAt, runId: parsed.runId };
}

function normalizeStatus(raw) {
  const lastErrorRaw = raw.lastError;
  const lastError =
    lastErrorRaw &&
    typeof lastErrorRaw === 'object' &&
    !Array.isArray(lastErrorRaw) &&
    typeof lastErrorRaw.code === 'string' &&
    lastErrorRaw.code !== ''
      ? {
          code: lastErrorRaw.code,
          message: typeof lastErrorRaw.message === 'string' ? lastErrorRaw.message : '',
        }
      : null;
  return {
    schemaVersion: 1,
    lastAttemptAt: typeof raw.lastAttemptAt === 'string' ? raw.lastAttemptAt : null,
    lastOk: typeof raw.lastOk === 'boolean' ? raw.lastOk : null,
    lastError,
    lastSuccessAt: typeof raw.lastSuccessAt === 'string' ? raw.lastSuccessAt : null,
    trigger: typeof raw.trigger === 'string' ? raw.trigger : null,
    runId: typeof raw.runId === 'string' ? raw.runId : null,
    durationMs: Number.isFinite(raw.durationMs) ? raw.durationMs : null,
    attempts: Number.isInteger(raw.attempts) && raw.attempts >= 0 ? raw.attempts : 0,
    targetKey: typeof raw.targetKey === 'string' ? raw.targetKey : null,
    nextAttemptAt: typeof raw.nextAttemptAt === 'string' ? raw.nextAttemptAt : null,
  };
}

/**
 * 创建存储访问器。所有路径都在 dataDir 之下；不触碰目录外的文件。
 */
export function createStorage({
  dataDir,
  now = Date.now,
  logger = null,
  fsImpl = fs.promises,
  retryDelays = undefined,
  sleepImpl = undefined,
} = {}) {
  if (typeof dataDir !== 'string' || dataDir.trim() === '') {
    throw new TypeError('createStorage 需要非空的 dataDir');
  }
  const nowFn = typeof now === 'function' ? now : () => Number(now);
  const fsApi = fsImpl ?? fs.promises;
  const sleep = typeof sleepImpl === 'function' ? sleepImpl : defaultSleep;

  const dirs = {
    data: path.join(dataDir, 'data'),
    cache: path.join(dataDir, 'cache'),
    logs: path.join(dataDir, 'logs'),
  };
  const schedulePath = path.join(dirs.data, 'schedule.json');
  const statusPath = path.join(dirs.data, 'status.json');
  const lockPath = path.join(dirs.data, 'refresh.lock');

  const paths = Object.freeze({
    dataDir,
    data: dirs.data,
    cache: dirs.cache,
    logs: dirs.logs,
    schedule: schedulePath,
    status: statusPath,
    lock: lockPath,
    /** 损坏缓存隔离路径：<data>/schedule.corrupt-<北京时间 yyyyMMdd-HHmmss>.json */
    corruptPath(ts) {
      const candidate = ts === undefined || ts === null ? nowFn() : ts;
      let ms;
      if (candidate instanceof Date) ms = candidate.getTime();
      else if (typeof candidate === 'number') ms = candidate;
      else ms = Date.parse(candidate);
      const usable = Number.isFinite(ms) ? ms : nowFn();
      return path.join(dirs.data, `schedule.corrupt-${beijingStamp(usable)}.json`);
    },
  });

  const atomicOptions = { fsImpl: fsApi };
  if (retryDelays !== undefined) atomicOptions.retryDelays = retryDelays;
  if (sleepImpl !== undefined) atomicOptions.sleepImpl = sleepImpl;

  const atomicWrite = (filePath, text) => atomicWriteFile(filePath, text, atomicOptions);

  // ---------------------------------------------------------------------------
  // 目录与临时文件清理
  // ---------------------------------------------------------------------------

  async function ensureDirs() {
    for (const dir of [dirs.data, dirs.cache, dirs.logs]) {
      await fsApi.mkdir(dir, { recursive: true });
    }
  }

  async function cleanStaleTemps(maxAgeMs = CLEAN_MAX_AGE_MS) {
    const limit = Number.isFinite(maxAgeMs) && maxAgeMs >= 0 ? maxAgeMs : CLEAN_MAX_AGE_MS;
    const removed = [];
    for (const dir of [dirs.data, dirs.cache]) {
      let entries;
      try {
        entries = await fsApi.readdir(dir, { withFileTypes: true });
      } catch (error) {
        if (error?.code === 'ENOENT') continue;
        safeLog(logger, 'warn', 'temp_cleanup_failed', {
          message: '清理临时文件时无法读取目录。',
          data: { path: dir },
        });
        continue;
      }
      for (const entry of entries) {
        const name = typeof entry === 'string' ? entry : entry?.name;
        if (typeof name !== 'string' || !name.includes(TMP_MARKER)) continue;
        if (entry && typeof entry.isFile === 'function' && !entry.isFile()) continue;
        const fullPath = path.join(dir, name);
        try {
          const stat = await fsApi.stat(fullPath);
          if (!stat.isFile()) continue;
          // 文件 mtime 与真实墙钟比较（不依赖可能被测试固定的 now 函数）
          if (Date.now() - stat.mtimeMs > limit) {
            await fsApi.unlink(fullPath);
            removed.push(fullPath);
          }
        } catch (error) {
          if (error?.code === 'ENOENT') continue;
          safeLog(logger, 'warn', 'temp_cleanup_failed', {
            message: '清理临时文件失败。',
            data: { path: fullPath },
          });
        }
      }
    }
    return removed;
  }

  // ---------------------------------------------------------------------------
  // 缓存加载与隔离
  // ---------------------------------------------------------------------------

  async function quarantineCache(reason) {
    const target = paths.corruptPath(nowFn());
    let quarantined = null;
    try {
      await fsApi.rename(schedulePath, target);
      quarantined = target;
    } catch (error) {
      safeLog(logger, 'warn', 'cache_quarantine_failed', {
        message: '缓存隔离改名失败，原文件保留。',
        data: { path: target },
      });
    }
    safeLog(logger, 'warn', 'cache_corrupt', {
      message: reason,
      data: { reason, path: quarantined ?? schedulePath },
    });
    return { state: 'corrupt', reason, quarantined };
  }

  async function loadCache() {
    let raw;
    try {
      raw = await fsApi.readFile(schedulePath, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return { state: 'missing' };
      return quarantineCache(`读取缓存失败：${error?.code ?? 'UNKNOWN'}`);
    }

    let parsed;
    try {
      parsed = JSON.parse(stripBom(raw));
    } catch (error) {
      return quarantineCache(`缓存 JSON 解析失败：${error?.message ?? '未知错误'}`);
    }

    const validation = validateScheduleDoc(parsed);
    if (!validation.ok) {
      return quarantineCache(`缓存不符合数据契约：${validation.errors.slice(0, 3).join('；')}`);
    }
    const invariantErrors = assertScheduleInvariants(parsed);
    if (invariantErrors.length > 0) {
      return quarantineCache(`缓存不满足不变量：${invariantErrors.slice(0, 3).join('；')}`);
    }
    return { state: 'ok', doc: parsed };
  }

  async function saveSchedule(doc) {
    await atomicWrite(schedulePath, JSON.stringify(doc));
  }

  // ---------------------------------------------------------------------------
  // 状态文件
  // ---------------------------------------------------------------------------

  function loadStatus() {
    let raw;
    try {
      raw = fs.readFileSync(statusPath, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      safeLog(logger, 'warn', 'status_corrupt', {
        message: '读取状态文件失败，按无状态处理。',
        data: { path: statusPath },
      });
      return null;
    }
    let parsed;
    try {
      parsed = JSON.parse(stripBom(raw));
    } catch {
      safeLog(logger, 'warn', 'status_corrupt', {
        message: '状态文件不是合法 JSON，按无状态处理。',
        data: { path: statusPath },
      });
      return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      safeLog(logger, 'warn', 'status_corrupt', {
        message: '状态文件结构非法，按无状态处理。',
        data: { path: statusPath },
      });
      return null;
    }
    if (parsed.schemaVersion !== undefined && parsed.schemaVersion !== 1) {
      safeLog(logger, 'warn', 'status_corrupt', {
        message: '状态文件版本不受支持，按无状态处理。',
        data: { path: statusPath },
      });
      return null;
    }
    return normalizeStatus(parsed);
  }

  async function saveStatus(status) {
    await atomicWrite(statusPath, JSON.stringify(status));
  }

  // ---------------------------------------------------------------------------
  // 跨进程锁
  // ---------------------------------------------------------------------------

  /**
   * 同步读取锁。
   * - {state:'missing'}：锁文件不存在；
   * - {state:'invalid', mtimeMs, raw}：内容为空/半写/不可解析（保留 mtime 与原文，供宽限期判定与抢占前比对）；
   * - {state:'ok', lock}：完整合法的锁记录。
   */
  function readLockState() {
    let stat;
    try {
      stat = fs.statSync(lockPath);
    } catch (error) {
      return error?.code === 'ENOENT'
        ? { state: 'missing' }
        : { state: 'invalid', mtimeMs: Number.NaN, raw: null };
    }
    let raw;
    try {
      raw = fs.readFileSync(lockPath, 'utf8');
    } catch (error) {
      return error?.code === 'ENOENT'
        ? { state: 'missing' }
        : { state: 'invalid', mtimeMs: stat.mtimeMs, raw: null };
    }
    const lock = parseLockText(raw);
    if (lock) return { state: 'ok', lock };
    return { state: 'invalid', mtimeMs: stat.mtimeMs, raw };
  }

  /** 读取当前锁（缺失或不可解析返回 null）。同步调用。 */
  function readLock() {
    const state = readLockState();
    return state.state === 'ok' ? state.lock : null;
  }

  /**
   * 陈旧判定：
   * - 合法锁：createdAt 不可解析、超过 120 秒、或 pid 不存活（ESRCH）→ 陈旧（行为不变）；
   * - 空/半写/不可解析的锁：不得立即抢占（tryCreateLock 先 open('wx') 再 writeFile，期间文件为空）。
   *   仅当锁文件 mtime 超过宽限期 INVALID_LOCK_GRACE_MS（用真实墙钟比较）才视为创建者崩溃的残留锁；
   *   mtime 不可得时保守地不抢占。
   */
  function isLockStale(state, currentNowMs) {
    if (state.state === 'invalid') {
      if (!Number.isFinite(state.mtimeMs)) return false;
      return Date.now() - state.mtimeMs > INVALID_LOCK_GRACE_MS;
    }
    if (state.state !== 'ok') return false;
    const { lock } = state;
    const createdAtMs = Date.parse(lock.createdAt);
    if (!Number.isFinite(createdAtMs)) return true;
    if (currentNowMs - createdAtMs > LOCK_STALE_MS) return true;
    if (!isPidAlive(lock.pid)) return true;
    return false;
  }

  function makeRecord(pid, runId, currentNowMs) {
    return { pid, createdAt: new Date(currentNowMs).toISOString(), runId };
  }

  async function tryCreateLock(record) {
    let handle = null;
    try {
      handle = await fsApi.open(lockPath, 'wx');
    } catch (error) {
      if (error?.code === 'EEXIST') return false;
      throw new RefreshError('cache_io', undefined, { cause: error });
    }
    try {
      await handle.writeFile(JSON.stringify(record));
      await handle.close();
    } catch (error) {
      try {
        await handle.close();
      } catch {
        // 忽略关闭失败
      }
      try {
        await fsApi.unlink(lockPath);
      } catch {
        // 忽略清理失败
      }
      throw new RefreshError('cache_io', undefined, { cause: error });
    }
    return true;
  }

  async function acquireLock({ runId, pid = process.pid, nowMs, waitMs = LOCK_DEFAULT_WAIT_MS } = {}) {
    if (typeof runId !== 'string' || runId === '') {
      throw new TypeError('acquireLock 需要非空的 runId');
    }
    const waitLimit = Number.isFinite(waitMs) && waitMs >= 0 ? waitMs : LOCK_DEFAULT_WAIT_MS;
    const currentNow = () => (nowMs === undefined || nowMs === null ? nowFn() : nowMs);
    try {
      await fsApi.mkdir(dirs.data, { recursive: true });
    } catch {
      // 目录创建失败时交给 open 报错并归类为 cache_io
    }
    const waitStartedAt = Date.now();

    const makeHandle = () => {
      let released = false;
      return {
        async release() {
          if (released) return;
          released = true;
          const state = readLockState();
          if (state.state !== 'ok' || state.lock.runId !== runId) return;
          try {
            await fsApi.unlink(lockPath);
          } catch (error) {
            if (error?.code !== 'ENOENT') {
              safeLog(logger, 'warn', 'lock_release_failed', {
                message: '释放刷新锁失败。',
                data: { path: lockPath },
              });
            }
          }
        },
      };
    };

    /**
     * 所有重试路径统一门禁：进入下一轮前先检查等待预算（真实墙钟，避免固定 now 注入干扰），
     * 再按 LOCK_POLL_MS 间隔 sleep。任何 continue 都必须先经过这里，避免 EPERM/EBUSY
     * 等抢占失败时形成无间隔的异步紧循环；waitLimit 用尽一律抛 RefreshError('lock_busy')。
     */
    const waitForRetry = async () => {
      const elapsed = Date.now() - waitStartedAt;
      if (elapsed >= waitLimit) throw new RefreshError('lock_busy');
      await sleep(Math.min(LOCK_POLL_MS, Math.max(0, waitLimit - elapsed)));
    };

    let attempts = 0;
    for (;;) {
      // 循环顶部再兜一次预算检查：即使将来新增 continue 分支也计入门禁。
      const elapsed = Date.now() - waitStartedAt;
      if (attempts > 0 && elapsed >= waitLimit) throw new RefreshError('lock_busy');
      attempts += 1;

      const record = makeRecord(pid, runId, currentNow());
      if (await tryCreateLock(record)) return makeHandle();

      const observed = readLockState();
      if (observed.state === 'missing') {
        await waitForRetry();
        continue; // 锁刚被释放，稍后重试
      }

      if (isLockStale(observed, currentNow())) {
        // 抢占前再读一次：确认判定期间锁未被其他进程替换，且复查结果仍为陈旧
        const recheck = readLockState();
        if (recheck.state === 'missing') {
          await waitForRetry();
          continue;
        }
        const sameLock =
          observed.state === 'ok' && recheck.state === 'ok'
            ? recheck.lock.runId === observed.lock.runId &&
              recheck.lock.createdAt === observed.lock.createdAt &&
              recheck.lock.pid === observed.lock.pid
            : observed.state === 'invalid' &&
              recheck.state === 'invalid' &&
              recheck.mtimeMs === observed.mtimeMs &&
              recheck.raw === observed.raw;
        if (!sameLock || !isLockStale(recheck, currentNow())) {
          await waitForRetry();
          continue;
        }
        try {
          await fsApi.unlink(lockPath);
        } catch (error) {
          if (error?.code !== 'ENOENT') {
            safeLog(logger, 'warn', 'lock_preempt_failed', {
              message: '清理陈旧刷新锁失败。',
              data: { path: lockPath },
            });
          }
        }
        // 无论 unlink 成败都要计入等待预算并间隔轮询（失败时通常由 EPERM/EBUSY 锁文件占用引起）。
        await waitForRetry();
        continue;
      }

      await waitForRetry();
    }
  }

  return {
    paths,
    ensureDirs,
    cleanStaleTemps,
    loadCache,
    saveSchedule,
    loadStatus,
    saveStatus,
    acquireLock,
    readLock,
  };
}
