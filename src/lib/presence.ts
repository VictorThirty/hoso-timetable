/**
 * 在线心跳（配合服务端「关闭网页自动关闭服务」）。
 *
 * - 先探测 GET /api/health 确认本机后端在线（每 30s 低频重探），在线时页面可见每 5 秒 POST
 *   /api/presence {clientId, state:'alive'}；标签页隐藏时上报 state:'hidden'（服务端给 10 分钟 TTL）。
 * - 页面关闭/跳转时用 navigator.sendBeacon 上报 state:'leave'；进入往返缓存（bfcache）的
 *   页面只上报 hidden，用户点后退回到页面时 pageshow 会重新上报 alive。
 * - file:// 或内嵌快照页面在本机后端在线时也维持心跳；后端不在线时暂停 5s 心跳避免网络报错。
 * - 跨源心跳使用 text/plain 简单请求，避免 CORS 预检。
 * - 所有网络错误静默吞掉：心跳失败绝不能影响页面本身。
 */

import { resolveApiBase, resolveApiUrl } from '../api-base';

const HEARTBEAT_MS = 5000;
const PROBE_INTERVAL_MS = 30000;
const PROBE_TIMEOUT_MS = 2000;

type PresenceState = 'alive' | 'hidden' | 'leave';

function createClientId(): string {
  const c = typeof crypto !== 'undefined' ? crypto : undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const random = Math.random().toString(36).slice(2, 12);
  return `c-${Date.now().toString(36)}-${random}`;
}

function currentState(): PresenceState {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden' ? 'hidden' : 'alive';
}

function postPresence(clientId: string, state: PresenceState, beacon: boolean): void {
  const body = JSON.stringify({ clientId, state });
  const presenceUrl = resolveApiUrl('/api/presence');
  const crossOrigin = resolveApiBase() !== '';

  if (crossOrigin) {
    if (beacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      try {
        const blob = new Blob([body], { type: 'text/plain' });
        if (navigator.sendBeacon(presenceUrl, blob)) return;
      } catch {
        // 回退到 keepalive fetch
      }
    }
    try {
      const request = fetch(presenceUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body,
        keepalive: true,
      });
      if (request && typeof request.catch === 'function') request.catch(() => {});
    } catch {
      // 忽略：心跳失败不得影响页面
    }
    return;
  }

  if (beacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    try {
      const blob = new Blob([body], { type: 'application/json' });
      if (navigator.sendBeacon(presenceUrl, blob)) return;
    } catch {
      // 回退到 keepalive fetch
    }
  }
  try {
    const request = fetch(presenceUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      cache: 'no-store',
      keepalive: true,
    });
    if (request && typeof request.catch === 'function') request.catch(() => {});
  } catch {
    // 忽略：心跳失败不得影响页面
  }
}

/** 启动心跳；返回停止函数（测试或卸载时使用）。先探测后端在线再开启 5s 心跳。 */
export function startPresence(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};

  const clientId = createClientId();
  let stopped = false;
  let unloading = false;
  let backendOnline = false;
  let timer = 0;
  let probeTimer = 0;
  let probeController: AbortController | null = null;

  const beat = () => {
    if (stopped || unloading || !backendOnline) return;
    postPresence(clientId, currentState(), false);
  };

  const startHeartbeat = () => {
    if (timer || stopped || unloading) return;
    timer = window.setInterval(beat, HEARTBEAT_MS);
  };

  const stopHeartbeat = () => {
    if (!timer) return;
    window.clearInterval(timer);
    timer = 0;
  };

  const probe = async () => {
    if (stopped || unloading) return;
    const controller = new AbortController();
    probeController = controller;
    const timeout = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
      const res = await fetch(resolveApiUrl('/api/health'), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (stopped || unloading) return;
      if (res.ok) {
        backendOnline = true;
        startHeartbeat();
        beat();
      } else {
        backendOnline = false;
        stopHeartbeat();
      }
    } catch {
      if (stopped) return;
      backendOnline = false;
      stopHeartbeat();
    } finally {
      clearTimeout(timeout);
      if (probeController === controller) probeController = null;
    }
  };

  const onVisibilityChange = () => {
    beat();
  };

  const onPageShow = () => {
    // 首次加载与 bfcache 恢复都会触发：解除卸载态并立即探测后端恢复心跳
    unloading = false;
    void probe();
  };

  const onPageHide = (event: PageTransitionEvent) => {
    if (stopped) return;
    if (event.persisted) {
      // 进入 bfcache 的页面仍可能被后退恢复：只标记 hidden，不立即释放
      if (backendOnline) postPresence(clientId, 'hidden', true);
      return;
    }
    // 真正卸载：先停掉定时心跳，避免在途心跳晚于 leave 到达服务端把客户端又登记回来
    unloading = true;
    window.clearInterval(timer);
    timer = 0;
    if (backendOnline || resolveApiBase() === '') postPresence(clientId, 'leave', true);
  };

  const onOnline = () => {
    void probe();
  };

  void probe();
  probeTimer = window.setInterval(() => {
    void probe();
  }, PROBE_INTERVAL_MS);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pageshow', onPageShow);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('online', onOnline);

  return () => {
    if (stopped) return;
    stopped = true;
    stopHeartbeat();
    window.clearInterval(probeTimer);
    probeController?.abort();
    probeController = null;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pageshow', onPageShow);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('online', onOnline);
  };
}
