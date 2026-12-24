import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  FOLLOWS_STORAGE_KEY,
  parseFollowIds,
  serializeFollowIds,
  toggleFollowId,
} from '../../shared/follows.js';

export interface UseFollowsResult {
  /** 已追作品 mediaId 只读集合（每次变更生成新集合，供列表渲染与成员判断）。 */
  followedIds: ReadonlySet<number>;
  /** 判断单个 mediaId 是否已追（与 followedIds 同源）。 */
  isFollowing(mediaId: number): boolean;
  /** 稳定回调：切换单个 mediaId 的追番状态并写回 localStorage。 */
  toggleFollow(mediaId: number): void;
}

/** 惰性读取本地追番清单；隐私模式/禁用存储等异常静默降级为空清单。 */
function readFollowIds(): number[] {
  try {
    return parseFollowIds(window.localStorage.getItem(FOLLOWS_STORAGE_KEY));
  } catch {
    return [];
  }
}

/**
 * 追番状态 hook：
 * - 唯一数据源为 localStorage['hoso-follows']（正整数 mediaId 去重数组）；
 * - 读写失败时静默降级为内存状态，组件仍可正常切换；
 * - 监听 window 的 storage 事件同步其他标签页的变更。
 */
export function useFollows(): UseFollowsResult {
  const [ids, setIds] = useState<number[]>(readFollowIds);
  // 与 ids 同步的权威引用：保证连续切换与稳定回调都读到最新值，且不在渲染期写副作用。
  const idsRef = useRef<number[]>(ids);

  const followedIds = useMemo<ReadonlySet<number>>(() => new Set(ids), [ids]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleStorage = (event: StorageEvent) => {
      // 只响应当前页面同源 localStorage 的变更；key === null 表示 clear()，也需重新读取。
      if (event.storageArea && event.storageArea !== window.localStorage) return;
      if (event.key !== null && event.key !== FOLLOWS_STORAGE_KEY) return;
      const next = readFollowIds();
      const prev = idsRef.current;
      if (next.length === prev.length && next.every((id, i) => id === prev[i])) return;
      idsRef.current = next;
      setIds(next);
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const isFollowing = useCallback((mediaId: number): boolean => {
    return followedIds.has(mediaId);
  }, [followedIds]);

  const toggleFollow = useCallback((mediaId: number): void => {
    const next = toggleFollowId(idsRef.current, mediaId);
    idsRef.current = next;
    setIds(next);
    try {
      window.localStorage.setItem(FOLLOWS_STORAGE_KEY, serializeFollowIds(next));
    } catch {
      // 写入失败时保留内存状态，不抛错。
    }
  }, []);

  return { followedIds, isFollowing, toggleFollow };
}
