/**
 * 在线心跳（配合服务端「关闭网页自动关闭服务」）。
 *
 * - 页面可见时每 5 秒 POST /api/presence {clientId, state:'alive'}；标签页隐藏时上报
 *   state:'hidden'（服务端给 10 分钟 TTL，覆盖浏览器对后台标签定时器 1 次/分钟的节流）。
 * - 页面关闭/跳转时用 navigator.sendBeacon 上报 state:'leave'；进入往返缓存（bfcache）的
 *   页面只上报 hidden，用户点后退回到页面时 pageshow 会重新上报 alive。
 * - 离线单文件（file:// 或内嵌 window.__HOSO_STANDALONE_DATA__）没有后端，直接跳过。
 * - 所有网络错误静默吞掉：心跳失败绝不能影响页面本身。
 */

const HEARTBEAT_MS = 5000;

type PresenceState = 'alive' | 'hidden' | 'leave';

interface PresenceWindow extends Window {
  __HOSO_STANDALONE_DATA__?: unknown;
}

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
  if (beacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    try {
      const blob = new Blob([body], { type: 'application/json' });
      if (navigator.sendBeacon('/api/presence', blob)) return;
    } catch {
      // 回退到 keepalive fetch
    }
  }
  try {
    const request = fetch('/api/presence', {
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

/** 启动心跳；返回停止函数（测试或卸载时使用）。离线单文件模式为空操作。 */
export function startPresence(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  const protocol = window.location?.protocol;
  if (protocol !== 'http:' && protocol !== 'https:') return () => {};
  if ((window as PresenceWindow).__HOSO_STANDALONE_DATA__) return () => {};

  const clientId = createClientId();
  let stopped = false;

  const beat = () => {
    if (stopped) return;
    postPresence(clientId, currentState(), false);
  };

  const onVisibilityChange = () => {
    beat();
  };

  const onPageShow = () => {
    // 首次加载与 bfcache 恢复都会触发：立即上报 alive/hidden，取消服务端的空闲计时
    beat();
  };

  const onPageHide = (event: PageTransitionEvent) => {
    if (stopped) return;
    // 进入 bfcache 的页面仍可能被后退恢复：只标记 hidden，不立即释放
    postPresence(clientId, event.persisted ? 'hidden' : 'leave', true);
  };

  beat();
  const timer = window.setInterval(beat, HEARTBEAT_MS);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pageshow', onPageShow);
  window.addEventListener('pagehide', onPageHide);

  return () => {
    if (stopped) return;
    stopped = true;
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pageshow', onPageShow);
    window.removeEventListener('pagehide', onPageHide);
  };
}
