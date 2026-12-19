import { useEffect, useState } from 'react';

function readMatch(query: string): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(query).matches;
}

/**
 * 订阅媒体查询：返回当前是否匹配；查询变化或视口跨过断点时更新。
 * 首帧直接读取 matchMedia，避免先渲染错误档位再切换（例如类型筛选的直接档 5 / 7）。
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() => readMatch(query));

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia(query);
    setMatches(media.matches);
    const handleChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    media.addEventListener('change', handleChange);
    return () => media.removeEventListener('change', handleChange);
  }, [query]);

  return matches;
}
