import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  FOLLOWS_IMPORT_FLAG_KEY,
  FOLLOWS_QUEUE_STORAGE_KEY,
  FOLLOWS_STORAGE_KEY,
  applyFollowOverlay,
  isValidFollowMediaId,
  parseFollowIds,
  parseFollowQueue,
  serializeFollowIds,
  serializeFollowQueue,
  toggleFollowId,
  type FollowOp,
} from '../../shared/follows.js';
import {
  ApiError,
  getFollows,
  importFollowsRemote,
  syncFollowsRemote,
} from '../api';

export type FollowSyncState = 'loading' | 'online' | 'offline';

export interface UseFollowsResult {
  /** 已追作品 mediaId 只读集合（每次变更生成新集合，供列表渲染与成员判断）。 */
  followedIds: ReadonlySet<number>;
  /** 判断单个 mediaId 是否已追（与 followedIds 同源）。 */
  isFollowing(mediaId: number): boolean;
  /** 稳定回调：切换单个 mediaId 的追番状态并写回 localStorage（在线时后台同步）。 */
  toggleFollow(mediaId: number): void;
  syncState: FollowSyncState;
  pendingCount: number;
}

interface InitialSnapshot {
  mirror: number[];
  queue: FollowOp[];
  merged: number[];
}

function readInitialSnapshot(): InitialSnapshot {
  try {
    const mirror = parseFollowIds(window.localStorage.getItem(FOLLOWS_STORAGE_KEY));
    const queue = parseFollowQueue(window.localStorage.getItem(FOLLOWS_QUEUE_STORAGE_KEY));
    return { mirror, queue, merged: applyFollowOverlay(mirror, queue) };
  } catch {
    return { mirror: [], queue: [], merged: [] };
  }
}

function readImportFlag(): boolean {
  try {
    return window.localStorage.getItem(FOLLOWS_IMPORT_FLAG_KEY) !== null;
  } catch {
    return false;
  }
}

function persistLocal(ids: readonly number[], queueMap: Map<number, boolean>): void {
  try {
    window.localStorage.setItem(FOLLOWS_STORAGE_KEY, serializeFollowIds(ids));
    const ops: FollowOp[] = [];
    for (const [mediaId, followed] of queueMap) ops.push({ mediaId, followed });
    window.localStorage.setItem(FOLLOWS_QUEUE_STORAGE_KEY, serializeFollowQueue(ops));
  } catch {
    // 隐私模式/禁用存储/超配额时静默降级为内存状态
  }
}

function mapToOps(map: Map<number, boolean>): FollowOp[] {
  const ops: FollowOp[] = [];
  for (const [mediaId, followed] of map) ops.push({ mediaId, followed });
  return ops;
}

function sameIds(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

function isClientRejected(err: unknown): boolean {
  return err instanceof ApiError && err.status !== null && err.status >= 400 && err.status < 500;
}

const SYNC_REQUEST_TIMEOUT_MS = 3000;
const BATCH_CHUNK_SIZE = 100;

/**
 * 追番状态 hook：本地 localStorage 镜像 + 离线待同步队列 + 本机后端在线同步。
 * - 初始立即合并本地镜像与未同步队列，断网刷新也能显示追番；
 * - 服务端 404/405（旧版后端无追番接口）自动退化为纯本地模式，不再轮询请求；
 * - 网络/5xx 错误保留本地乐观状态与队列，按 15s 节流重试。
 */
export function useFollows(): UseFollowsResult {
  const [initial] = useState<InitialSnapshot>(readInitialSnapshot);
  const [ids, setIds] = useState<number[]>(initial.merged);
  const [syncState, setSyncState] = useState<FollowSyncState>('loading');
  const [pendingCount, setPendingCount] = useState<number>(initial.queue.length);

  const idsRef = useRef<number[]>(ids);
  const serverIdsRef = useRef<number[] | null>(null);
  const pendingRef = useRef<Map<number, boolean>>(
    new Map(initial.queue.map((op) => [op.mediaId, op.followed])),
  );
  const legacySnapshotRef = useRef<number[]>(initial.mirror);
  const importedRef = useRef<boolean>(readImportFlag());
  const lastRevisionRef = useRef<number>(0);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const mountedRef = useRef<boolean>(true);
  const legacyLocalRef = useRef<boolean>(false);
  const onlineRef = useRef<boolean>(true);
  const lastAttemptAtRef = useRef<number>(0);
  const pendingVersionRef = useRef<number>(0);
  const activeAbortRef = useRef<AbortController | null>(null);
  const bcRef = useRef<BroadcastChannel | null>(null);
  const sourceIdRef = useRef<string>('');
  const lastBcPullAtRef = useRef<number>(0);
  const pumpRef = useRef<() => Promise<void>>(() => Promise.resolve());

  const followedIds = useMemo<ReadonlySet<number>>(() => new Set(ids), [ids]);

  const postBroadcast = useCallback((): void => {
    try {
      bcRef.current?.postMessage({ sourceId: sourceIdRef.current, t: Date.now() });
    } catch {
      // BroadcastChannel 不可用时忽略
    }
  }, []);

  const runSyncCycle = useCallback(async (): Promise<void> => {
    if (inFlightRef.current) return inFlightRef.current;
    if (legacyLocalRef.current || !mountedRef.current) return;

    const cycleVersion = pendingVersionRef.current;
    lastAttemptAtRef.current = Date.now();
    const controller = new AbortController();
    activeAbortRef.current = controller;
    const timer = setTimeout(() => controller.abort(), SYNC_REQUEST_TIMEOUT_MS);

    const goOffline = () => {
      onlineRef.current = false;
      if (mountedRef.current) setSyncState('offline');
      if (serverIdsRef.current !== null) {
        const nextIds = applyFollowOverlay(serverIdsRef.current, mapToOps(pendingRef.current));
        if (!sameIds(nextIds, idsRef.current)) {
          idsRef.current = nextIds;
          if (mountedRef.current) setIds(nextIds);
        }
      }
      persistLocal(idsRef.current, pendingRef.current);
      if (mountedRef.current) setPendingCount(pendingRef.current.size);
    };

    const task = (async () => {
      try {
        // 1. 拉取服务端追番清单
        let envelope: { mediaIds: number[]; revision: number };
        try {
          envelope = await getFollows(controller.signal);
        } catch (err) {
          if (err instanceof ApiError && (err.status === 404 || err.status === 405)) {
            legacyLocalRef.current = true;
            onlineRef.current = false;
            if (mountedRef.current) setSyncState('offline');
            persistLocal(idsRef.current, pendingRef.current);
            return;
          }
          goOffline();
          return;
        }

        legacyLocalRef.current = false;
        serverIdsRef.current = envelope.mediaIds;
        lastRevisionRef.current = envelope.revision;

        // 2. 首次导入本地旧追番快照（成功后才写导入标记）
        if (!importedRef.current) {
          try {
            const imported = await importFollowsRemote(legacySnapshotRef.current, controller.signal);
            try {
              window.localStorage.setItem(FOLLOWS_IMPORT_FLAG_KEY, '1');
            } catch {
              // 存储写入失败不阻塞后续同步
            }
            importedRef.current = true;
            serverIdsRef.current = imported.mediaIds;
            lastRevisionRef.current = imported.revision;
          } catch {
            goOffline();
            return;
          }
        }

        // 3. 分片重放离线队列（≤100 条/片）
        let replayedAny = false;
        if (pendingRef.current.size > 0) {
          const snapshotEntries = [...pendingRef.current.entries()];
          for (let i = 0; i < snapshotEntries.length; i += BATCH_CHUNK_SIZE) {
            const chunkEntries = snapshotEntries.slice(i, i + BATCH_CHUNK_SIZE);
            const sentMap = new Map<number, boolean>(chunkEntries);
            const ops = chunkEntries.map(([mediaId, followed]) => ({ mediaId, followed }));
            try {
              const synced = await syncFollowsRemote(ops, controller.signal);
              for (const [mediaId, followed] of sentMap) {
                if (pendingRef.current.get(mediaId) === followed) {
                  pendingRef.current.delete(mediaId);
                }
              }
              serverIdsRef.current = synced.mediaIds;
              lastRevisionRef.current = synced.revision;
              replayedAny = true;
            } catch (err) {
              if (isClientRejected(err)) {
                // 4xx 拒绝：按服务端当前状态回滚该片条目并移出队列，避免死循环
                for (const [mediaId, followed] of sentMap) {
                  if (pendingRef.current.get(mediaId) === followed) {
                    pendingRef.current.delete(mediaId);
                  }
                }
                const rolledBack = applyFollowOverlay(
                  serverIdsRef.current ?? idsRef.current,
                  mapToOps(pendingRef.current),
                );
                idsRef.current = rolledBack;
                if (mountedRef.current) setIds(rolledBack);
                persistLocal(rolledBack, pendingRef.current);
                continue;
              }
              goOffline();
              return;
            }
          }
        }

        // 4. 全部完成：合并剩余在途点击并落盘
        const finalIds = applyFollowOverlay(
          serverIdsRef.current ?? [],
          mapToOps(pendingRef.current),
        );
        if (!sameIds(finalIds, idsRef.current)) {
          idsRef.current = finalIds;
          if (mountedRef.current) setIds(finalIds);
        }
        persistLocal(finalIds, pendingRef.current);
        onlineRef.current = true;
        if (mountedRef.current) {
          setSyncState('online');
          setPendingCount(pendingRef.current.size);
        }
        if (replayedAny) postBroadcast();
      } finally {
        clearTimeout(timer);
        if (activeAbortRef.current === controller) activeAbortRef.current = null;
        inFlightRef.current = null;
        // 本轮期间若新增了本地点击，立即补跑一轮（网络持续失败时不会自触发死循环）
        if (
          mountedRef.current &&
          !legacyLocalRef.current &&
          pendingVersionRef.current !== cycleVersion &&
          pendingRef.current.size > 0
        ) {
          setTimeout(() => {
            if (mountedRef.current && !inFlightRef.current) void pumpRef.current();
          }, 0);
        }
      }
    })();

    inFlightRef.current = task;
    return task;
  }, [postBroadcast]);

  pumpRef.current = () => runSyncCycle();

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    mountedRef.current = true;

    const sourceId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    sourceIdRef.current = sourceId;

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        const bc = new BroadcastChannel('hoso-follows-sync-v1');
        bc.onmessage = (event: MessageEvent) => {
          if (event.data?.sourceId === sourceId) return;
          const now = Date.now();
          if (now - lastBcPullAtRef.current < 800) return;
          lastBcPullAtRef.current = now;
          void pumpRef.current();
        };
        bcRef.current = bc;
      } catch {
        bcRef.current = null;
      }
    }

    void pumpRef.current();

    const interval = window.setInterval(() => {
      if (legacyLocalRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (onlineRef.current || now - lastAttemptAtRef.current >= 15000) {
        void pumpRef.current();
      }
    }, 5000);

    let debounceTimer = 0;
    const debouncedPull = () => {
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        if (!legacyLocalRef.current) void pumpRef.current();
      }, 300);
    };
    const onFocus = () => debouncedPull();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') debouncedPull();
    };
    const onOnline = () => {
      if (!legacyLocalRef.current) void pumpRef.current();
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.storageArea && event.storageArea !== window.localStorage) return;
      if (event.key === FOLLOWS_QUEUE_STORAGE_KEY) {
        const incoming = parseFollowQueue(
          event.newValue ?? window.localStorage.getItem(FOLLOWS_QUEUE_STORAGE_KEY),
        );
        let added = false;
        for (const op of incoming) {
          if (!pendingRef.current.has(op.mediaId)) {
            pendingRef.current.set(op.mediaId, op.followed);
            added = true;
          }
        }
        if (added) {
          const nextIds = applyFollowOverlay(idsRef.current, mapToOps(pendingRef.current));
          if (!sameIds(nextIds, idsRef.current)) {
            idsRef.current = nextIds;
            setIds(nextIds);
          }
          setPendingCount(pendingRef.current.size);
          if (!legacyLocalRef.current) void pumpRef.current();
        }
        return;
      }
      if (event.key === FOLLOWS_STORAGE_KEY || event.key === null) {
        if (!onlineRef.current) {
          let mirror: number[] = [];
          try {
            mirror = parseFollowIds(window.localStorage.getItem(FOLLOWS_STORAGE_KEY));
          } catch {
            mirror = [];
          }
          const nextIds = applyFollowOverlay(mirror, mapToOps(pendingRef.current));
          if (!sameIds(nextIds, idsRef.current)) {
            idsRef.current = nextIds;
            setIds(nextIds);
          }
        }
      }
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('online', onOnline);
    window.addEventListener('storage', handleStorage);

    return () => {
      mountedRef.current = false;
      window.clearInterval(interval);
      window.clearTimeout(debounceTimer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('storage', handleStorage);
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
      if (bcRef.current) {
        try {
          bcRef.current.close();
        } catch {
          // 忽略关闭异常
        }
        bcRef.current = null;
      }
    };
  }, []);

  const isFollowing = useCallback(
    (mediaId: number): boolean => {
      return followedIds.has(mediaId);
    },
    [followedIds],
  );

  const toggleFollow = useCallback(
    (mediaId: number): void => {
      if (!isValidFollowMediaId(mediaId)) return;
      const nextIds = toggleFollowId(idsRef.current, mediaId);
      idsRef.current = nextIds;
      setIds(nextIds);
      pendingRef.current.set(mediaId, nextIds.includes(mediaId));
      pendingVersionRef.current += 1;
      persistLocal(nextIds, pendingRef.current);
      setPendingCount(pendingRef.current.size);
      postBroadcast();
      if (!legacyLocalRef.current) void pumpRef.current();
    },
    [postBroadcast],
  );

  return { followedIds, isFollowing, toggleFollow, syncState, pendingCount };
}
