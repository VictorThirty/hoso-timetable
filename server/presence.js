/**
 * 在线客户端登记与空闲自动停机（「关闭网页后自动关闭服务」）。
 *
 * - 前端每 5 秒 POST /api/presence 上报 {clientId, state}：可见时 state='alive'（TTL 30s），
 *   标签页隐藏时 state='hidden'（TTL 10min，覆盖浏览器对后台标签定时器 1 次/分钟的节流），关闭时
 *   state='leave'（sendBeacon，立即移除）。
 * - 只有在至少一个客户端连上过（armed=true）之后才会进入空闲判断：服务刚启动、页面尚未
 *   打开时绝不会自己退出。
 * - 所有客户端都离开/过期后进入宽限期（默认 15s，覆盖刷新页面造成的瞬时断开）；宽限期内
 *   有新心跳则取消。宽限期满触发 onIdle（由 server/index.js 接管为优雅停机）。
 * - 停机前同步写入 <dataDir>/idle-stop.flag，看门狗（scripts/health-repair.ps1）据此跳过
 *   拉起；下次显式启动（presence.start() / service-control.ps1 start）时清除该标记。
 * - enabled=false（开发模式、公网部署默认）时所有方法都是安全空操作。
 */

import fs from 'node:fs';
import path from 'node:path';

export const IDLE_MARKER_FILENAME = 'idle-stop.flag';
export const DEFAULT_GRACE_MS = 15_000;
export const DEFAULT_VISIBLE_TTL_MS = 30_000;
export const DEFAULT_HIDDEN_TTL_MS = 10 * 60_000;
export const DEFAULT_SWEEP_MS = 1_000;
export const MAX_CLIENT_ID_LENGTH = 64;
export const CLIENT_STATES = Object.freeze(['alive', 'hidden', 'leave']);

const CLIENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** 客户端标识：1–64 位字母/数字/下划线/连字符。 */
export function isValidClientId(value) {
  return typeof value === 'string' && CLIENT_ID_RE.test(value);
}

/** 空闲停机标记文件路径；dataDir 为空时返回空串（不写标记）。 */
export function idleMarkerPath(dataDir) {
  return typeof dataDir === 'string' && dataDir !== '' ? path.join(dataDir, IDLE_MARKER_FILENAME) : '';
}

/** 删除空闲停机标记（不存在或失败都不抛错）。 */
export function clearIdleMarker(dataDir) {
  const file = idleMarkerPath(dataDir);
  if (!file) return false;
  try {
    fs.rmSync(file, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** 空闲停机标记是否存在（供测试与诊断使用）。 */
export function hasIdleMarker(dataDir) {
  const file = idleMarkerPath(dataDir);
  if (!file) return false;
  try {
    return fs.existsSync(file);
  } catch {
    return false;
  }
}

function positiveOr(value, fallback) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * 创建在线登记/空闲停机控制器（不启动定时器，由 start() 启动）。
 * @returns {{ start: () => boolean, stop: () => void, touch: (clientId: string, state?: string) => boolean, sweep: () => string, setOnIdle: (fn: Function|null) => void, snapshot: () => object, enabled: boolean }}
 */
export function createPresence({
  enabled = true,
  dataDir = '',
  logger = null,
  now = Date.now,
  timers = { setInterval, clearInterval },
  onIdle = null,
  graceMs = DEFAULT_GRACE_MS,
  visibleTtlMs = DEFAULT_VISIBLE_TTL_MS,
  hiddenTtlMs = DEFAULT_HIDDEN_TTL_MS,
  sweepMs = DEFAULT_SWEEP_MS,
} = {}) {
  const nowFn = typeof now === 'function' ? now : () => Number(now);
  const grace = positiveOr(graceMs, DEFAULT_GRACE_MS);
  const visibleTtl = positiveOr(visibleTtlMs, DEFAULT_VISIBLE_TTL_MS);
  const hiddenTtl = positiveOr(hiddenTtlMs, DEFAULT_HIDDEN_TTL_MS);
  const sweepInterval = positiveOr(sweepMs, DEFAULT_SWEEP_MS);
  const timerApi = timers ?? {};

  const clients = new Map();
  let armed = false;
  let idleSince = null;
  let stopping = false;
  let started = false;
  let timerId = null;
  let idleHandler = typeof onIdle === 'function' ? onIdle : null;

  function log(level, event, fields) {
    if (!logger) return;
    try {
      const fn = logger[level];
      if (typeof fn === 'function') fn.call(logger, event, fields);
    } catch {
      // 日志失败不得影响停机流程
    }
  }

  function writeIdleMarker(t) {
    const file = idleMarkerPath(dataDir);
    if (!file) return;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(
        file,
        JSON.stringify({ at: new Date(t).toISOString(), pid: process.pid, reason: 'idle' }),
        'utf8',
      );
    } catch (error) {
      log('warn', 'presence.marker_failed', {
        code: 'marker_failed',
        message: '无法写入空闲停机标记，看门狗可能会重新拉起服务。',
        data: { error: error && error.message ? error.message : String(error) },
      });
    }
  }

  function touch(clientId, state = 'alive') {
    if (!enabled || stopping) return false;
    if (!isValidClientId(clientId)) return false;
    const normalized = typeof state === 'string' ? state.trim().toLowerCase() : 'alive';
    if (!CLIENT_STATES.includes(normalized)) return false;
    if (normalized === 'leave') {
      clients.delete(clientId);
      if (armed && clients.size === 0 && idleSince === null) idleSince = nowFn();
      return true;
    }
    clients.set(clientId, { lastSeen: nowFn(), state: normalized });
    armed = true;
    idleSince = null;
    return true;
  }

  /**
   * 清理过期客户端并推进空闲计时。
   * @returns {'disabled'|'disarmed'|'active'|'idle'|'stopped'}
   */
  function sweep() {
    if (!enabled || stopping) return 'disabled';
    const t = nowFn();
    for (const [id, entry] of clients) {
      const ttl = entry.state === 'hidden' ? hiddenTtl : visibleTtl;
      if (t - entry.lastSeen > ttl) clients.delete(id);
    }
    if (!armed) return 'disarmed';
    if (clients.size > 0) {
      idleSince = null;
      return 'active';
    }
    if (idleSince === null) idleSince = t;
    if (t - idleSince < grace) return 'idle';

    stopping = true;
    writeIdleMarker(t);
    log('info', 'server.idle_stop', { data: { reason: 'idle' } });
    const handler = idleHandler;
    idleHandler = null;
    if (typeof handler === 'function') {
      try {
        handler('idle');
      } catch (error) {
        log('error', 'server.idle_stop_failed', {
          code: 'idle_stop_failed',
          message: '空闲停机回调执行失败。',
          data: { error: error && error.message ? error.message : String(error) },
        });
      }
    }
    return 'stopped';
  }

  function start() {
    if (!enabled || started) return false;
    started = true;
    clearIdleMarker(dataDir);
    timerId = timerApi.setInterval(() => {
      try {
        sweep();
      } catch {
        // 单次巡检异常不得中断定时器
      }
    }, sweepInterval);
    if (timerId && typeof timerId.unref === 'function') timerId.unref();
    return true;
  }

  function stop() {
    started = false;
    if (timerId !== null) {
      timerApi.clearInterval(timerId);
      timerId = null;
    }
  }

  function setOnIdle(fn) {
    idleHandler = typeof fn === 'function' ? fn : null;
  }

  function snapshot() {
    return {
      enabled,
      armed,
      clients: clients.size,
      graceMs: grace,
      idle: idleSince !== null,
      stopping,
    };
  }

  return { enabled: Boolean(enabled), start, stop, touch, sweep, setOnIdle, snapshot };
}
