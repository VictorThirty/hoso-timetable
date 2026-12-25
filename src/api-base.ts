export const LOCAL_SYNC_API_ORIGIN = 'http://127.0.0.1:8787';

/**
 * 解析 API 基础地址（不带尾斜杠的 origin，或 '' 表示同源相对路径）：
 * 1. window.__HOSO_API_BASE__ 指向本机回环 http 地址时优先使用；
 * 2. file:// 静态页或 victorthirty.github.io 静态站点回退到本机 127.0.0.1:8787；
 * 3. 其余（本机 8787/8788/5173/4173 页面）走同源相对路径。
 */
export function resolveApiBase(): string {
  if (typeof window === 'undefined') return '';

  const raw = (window as Window & { __HOSO_API_BASE__?: unknown }).__HOSO_API_BASE__;
  if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      const url = new URL(raw.trim());
      if (
        url.protocol === 'http:' &&
        (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
      ) {
        return url.origin;
      }
    } catch {
      // 非法 URL 忽略，继续往下判断
    }
  }

  const location = window.location;
  if (location?.protocol === 'file:') return LOCAL_SYNC_API_ORIGIN;
  if (
    (location?.protocol === 'http:' || location?.protocol === 'https:') &&
    location.hostname === 'victorthirty.github.io'
  ) {
    return LOCAL_SYNC_API_ORIGIN;
  }
  return '';
}

export function resolveApiUrl(path: string): string {
  const base = resolveApiBase();
  return base ? base + path : path;
}

export function isCrossOriginApi(): boolean {
  return resolveApiBase() !== '';
}
