import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ApiError, getSchedule, postRefresh } from '../api';
import { buildNextUpView } from '../lib/airing';
import type {
  CatalogItem,
  GlobalNotice,
  ScheduleItem,
  ScheduleMeta,
  ScheduleResponse,
  UiError,
  Weekday,
} from '../types';
import { getBeijingWeekday, getWeekStartDate, secondsToBeijingSlot } from '../../shared/time.js';
import {
  ALL_GENRES,
  cleanErrorMessage,
  applyMidnight,
  applyNewData,
  changeQueryInput,
  clearSearch,
  clearSearchAndGenre,
  createUiState,
  deriveScope,
  getEmptyState,
  getGlobalNotice,
  selectDay,
  selectGenre,
  submitQuery,
  toggleExpanded,
  type EmptyStateActionType,
  type EmptyStateDescriptor,
  type UiScope,
  type UiState,
} from '../../shared/ui-state.js';
import { useNow } from './useNow';

export type SchedulePhase = 'loading' | 'skeleton' | 'preparing' | 'failed' | 'ready';

export interface RolloverState {
  waiting: boolean;
  timedOut: boolean;
  expectedWeekStartDate: string | null;
}

export interface ToastState {
  id: number;
  text: string;
}

export interface RefreshSessionState {
  state: 'idle' | 'working' | 'error';
  error: UiError | null;
}

export interface DetailState {
  item: ScheduleItem | CatalogItem;
  trigger: HTMLButtonElement | null;
}

export interface ScheduleControllerActions {
  selectDay(day: Weekday): void;
  queryInput(raw: string): void;
  submitQuery(raw: string): void;
  clearSearch(): void;
  selectGenre(label: string): void;
  toggleExpanded(): void;
  clearSearchAndGenre(): void;
  handleEmptyAction(type: EmptyStateActionType): void;
  openDetail(item: ScheduleItem | CatalogItem, trigger?: HTMLButtonElement | null): void;
  closeDetail(): void;
  openRefresh(): void;
  closeRefresh(): void;
  startRefresh(token?: string): void;
  retryRefresh(): void;
  /** 首载失败面板的唯一重试：先重读本地 GET，仍失败再触发一次上游刷新 POST。 */
  retryInitial(): void;
}

export interface ScheduleController {
  phase: SchedulePhase;
  loadError: UiError | null;
  data: ScheduleResponse | null;
  nowMs: number;
  todayWeekday: Weekday;
  ui: UiState;
  scope: UiScope<ScheduleItem, CatalogItem>;
  empty: EmptyStateDescriptor | null;
  notice: GlobalNotice | null;
  effectiveMeta: ScheduleMeta | null;
  rollover: RolloverState;
  cooldownSec: number;
  toast: ToastState | null;
  doneNonce: number;
  refreshOpen: boolean;
  refresh: RefreshSessionState;
  initialRetrying: boolean;
  detail: DetailState | null;
  /** 当前是否有客户端手动更新在进行（working）；驱动命令栏忙碌态与失败面板重试忙碌态。 */
  refreshing: boolean;
  /** 隐藏 role="status" 区域的播报文本（切日/搜索/筛选/清除/下一部开播）。 */
  liveMessage: string;
  actions: ScheduleControllerActions;
}

const NO_ITEMS: ScheduleItem[] = [];
const NO_CATALOG: CatalogItem[] = [];
const WEEKDAY_FALLBACK = '一二三四五六日';
const POLL_INTERVAL_MS = 2000;
const ROLLOVER_TIMEOUT_MS = 15000;
const REFRESH_COOLDOWN_MS = 10000;
const TOAST_DURATION_MS = 2000;

function isAbortError(error: unknown): boolean {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError') {
    return true;
  }
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}

function toUiError(error: unknown): UiError {
  if (error instanceof ApiError) {
    return {
      code: error.code,
      message: error.message,
      runId: error.runId,
      attemptedAt: error.attemptedAt,
      retryAfterSec: error.retryAfterSec,
    };
  }
  return {
    code: 'unknown_error',
    message: '更新失败，请稍后重试。',
    runId: null,
    attemptedAt: null,
    retryAfterSec: null,
  };
}

function weekdayZhOf(weekDays: readonly { weekday: number; zh: string }[], day: Weekday): string {
  return weekDays.find((entry) => entry.weekday === day)?.zh ?? `周${WEEKDAY_FALLBACK[day - 1] ?? ''}`;
}

/** 从 UTC ISO 的 serverNow 求本机偏移；无效时回退 0（不产生 NaN）。 */
function offsetFromServerNow(serverNow: string, now: number): number {
  const parsed = Date.parse(serverNow);
  return Number.isFinite(parsed) ? parsed - now : 0;
}

/**
 * 唯一数据 / 弹窗 / 轮询控制器（设计 §5.5 / §5.6）。职责：
 * - 首载：GET /api/schedule；>200ms 未完成且无数据才显示骨架；202 → preparing（可见时 2s 轮询）；
 *   503/网络错 → failed 面板；200 → ready，`offsetMs = Date.parse(serverNow) - Date.now()`。
 * - 跨午夜：同一数据周内北京时间日期变化时按 followToday 调 applyMidnight。
 * - 跨周：nowMs 越过 weekEnd 且当前周 ≠ data.meta.weekStartDate → rollover.waiting，2s 可见轮询；
 *   只有 200 且 body.meta.weekStartDate === expected 才替换数据并重置今天；旧周 200/202 忽略；
 *   503/网络错或 15s 无匹配 → 停止轮询并 timedOut（保留旧标题/日期/列表）；
 *   等待/超时期间当前周又变化时刷新 expectedWeekStartDate 并重新等待，手动更新若返回当前周也照常提交并清除 rollover。
 * - 手动更新：POST /api/refresh；成功后替换数据、偏移、按同周/跨周 applyNewData、10s 冷却、
 *   doneNonce++、toast 2s；失败保留旧数据并置本地 lastError，429 以 retryAfterSec 重置冷却。
 * - 弹窗：详情持有触发按钮用于关闭后回焦；更新弹窗口令不离开组件 state。
 */
export function useScheduleController(): ScheduleController {
  // ---------- 状态 ----------
  const [phase, setPhase] = useState<SchedulePhase>('loading');
  const [loadError, setLoadError] = useState<UiError | null>(null);
  const [data, setData] = useState<ScheduleResponse | null>(null);
  const [offsetMs, setOffsetMs] = useState(0);
  const [ui, setUi] = useState<UiState>(() => createUiState(getBeijingWeekday(Date.now())));
  const [rollover, setRollover] = useState<RolloverState>({
    waiting: false,
    timedOut: false,
    expectedWeekStartDate: null,
  });
  const [refreshOpen, setRefreshOpen] = useState(false);
  const [initialRetrying, setInitialRetrying] = useState(false);
  const [refresh, setRefresh] = useState<RefreshSessionState>({
    state: 'idle',
    error: null,
  });
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [cooldownNow, setCooldownNow] = useState(() => Date.now());
  const [toast, setToast] = useState<ToastState | null>(null);
  const [doneNonce, setDoneNonce] = useState(0);
  const [detail, setDetail] = useState<DetailState | null>(null);
  const [liveMessage, setLiveMessage] = useState('');

  // ---------- 最新值引用（异步回调读取，避免陈旧闭包） ----------
  const dataRef = useRef<ScheduleResponse | null>(null);
  const uiRef = useRef<UiState>(ui);
  const offsetRef = useRef(0);
  const rolloverRef = useRef<RolloverState>(rollover);
  const refreshOpenRef = useRef(false);
  const workingRef = useRef(false);
  const cooldownUntilRef = useRef(0);
  const attemptSeqRef = useRef(0);
  const attemptRef = useRef<{ seq: number; dismissed: boolean } | null>(null);
  const initialRetryingRef = useRef(false);
  const liveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const detailTriggerRef = useRef<HTMLButtonElement | null>(null);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const skeletonTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastSeqRef = useRef(0);
  const nextTrackerRef = useRef<{ mode: string; primaryAt: number | null } | null>(null);
  const trackerDataRef = useRef<ScheduleResponse | null>(null);

  const commitData = useCallback((next: ScheduleResponse | null) => {
    dataRef.current = next;
    setData(next);
  }, []);
  const commitUi = useCallback((next: UiState) => {
    uiRef.current = next;
    setUi(next);
  }, []);
  const commitOffset = useCallback((next: number) => {
    offsetRef.current = next;
    setOffsetMs(next);
  }, []);
  const commitRollover = useCallback((next: RolloverState) => {
    rolloverRef.current = next;
    setRollover(next);
  }, []);
  const commitCooldown = useCallback((until: number) => {
    cooldownUntilRef.current = until;
    setCooldownUntil(until);
    // 立即对齐本地参照时刻，避免首帧用陈旧的 cooldownNow 算出虚高剩余秒数。
    if (until > 0) setCooldownNow(Date.now());
  }, []);
  const setRefreshOpenBoth = useCallback((open: boolean) => {
    refreshOpenRef.current = open;
    setRefreshOpen(open);
  }, []);
  const clearSkeletonTimer = useCallback(() => {
    if (skeletonTimerRef.current !== null) {
      clearTimeout(skeletonTimerRef.current);
      skeletonTimerRef.current = null;
    }
  }, []);

  const nowMs = useNow(offsetMs);

  // ---------- 派生值 ----------
  const meta = data?.meta ?? null;
  const items = data?.items ?? NO_ITEMS;
  const catalog = data?.catalog ?? NO_CATALOG;
  const working = refresh.state === 'working';
  const rawTodayWeekday = getBeijingWeekday(nowMs);
  // 跨周等待/超时期间冻结“今天”为旧数据周的最后一天（周日），不改看板日期/星期。
  const frozenToday = rollover.waiting || rollover.timedOut;
  const todayWeekday: Weekday = data && frozenToday ? 7 : rawTodayWeekday;
  // 过期判定：服务端 meta.isStale 或本地正处于跨周等待/超时。
  const staleNow = Boolean(meta?.isStale) || frozenToday;
  // 关键：服务端 200 快照里的 meta.refreshing 是“拍照时刻”的冻结值（ready 后不再 GET），
  // 因此命令栏忙碌态与优先级 6 提示只由客户端 working 驱动；meta.refreshing 只用于
  // “缓存已过期”时优先级 4 的“正在载入本周数据…”分支。
  const backgroundStaleRefreshing = staleNow && Boolean(meta?.refreshing);
  const noticeRefreshing = backgroundStaleRefreshing;
  const scope = useMemo(() => deriveScope(items, ui, catalog), [items, ui, catalog]);
  const nextView = useMemo(() => (data ? buildNextUpView(data.items, nowMs) : null), [data, nowMs]);

  const empty = useMemo<EmptyStateDescriptor | null>(() => {
    if (!data || phase !== 'ready') return null;
    return getEmptyState({
      items: data.items,
      baseScope: scope.baseScope,
      displayed: scope.displayed,
      catalogDisplayed: scope.catalogDisplayed,
      day: ui.day,
      todayWeekday,
      searchMode: scope.searchMode,
      submittedQuery: ui.submittedQuery,
      genre: ui.genre,
      next: nextView ? { mode: nextView.mode, item: nextView.primary } : null,
    });
  }, [data, phase, scope, ui.day, ui.submittedQuery, ui.genre, todayWeekday, nextView]);

  const effectiveMeta = useMemo<ScheduleMeta | null>(() => {
    if (!meta) return null;
    return {
      ...meta,
      lastError: meta.lastError ?? null,
      refreshing: noticeRefreshing,
      isStale: staleNow,
    };
  }, [meta, noticeRefreshing, staleNow]);

  const notice = useMemo<GlobalNotice | null>(() => {
    if (!effectiveMeta) return null;
    return getGlobalNotice({
      meta: effectiveMeta,
      refreshing: noticeRefreshing,
      modalOpen: refreshOpen,
      rollover,
    });
  }, [effectiveMeta, noticeRefreshing, refreshOpen, rollover]);

  const cooldownSec = cooldownUntil > cooldownNow ? Math.max(0, Math.ceil((cooldownUntil - cooldownNow) / 1000)) : 0;

  // ---------- 冷却倒计时 ----------
  useEffect(() => {
    if (cooldownUntil <= 0) return undefined;
    const tick = () => {
      const now = Date.now();
      setCooldownNow(now);
      if (now >= cooldownUntil) commitCooldown(0);
    };
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [cooldownUntil, commitCooldown]);

  // ---------- 首载 ----------
  const acceptInitial = useCallback(
    (body: ScheduleResponse) => {
      const now = Date.now();
      const nextOffset = offsetFromServerNow(body.serverNow, now);
      const todayWd = getBeijingWeekday(now + nextOffset);
      commitData(body);
      commitOffset(nextOffset);
      commitUi(createUiState(todayWd));
      setLoadError(null);
      commitRollover({ waiting: false, timedOut: false, expectedWeekStartDate: null });
      setPhase('ready');
      const serverCooldown = Number(body.meta.manualCooldownSec);
      if (Number.isFinite(serverCooldown) && serverCooldown > 0) commitCooldown(now + serverCooldown * 1000);
    },
    [commitData, commitOffset, commitUi, commitRollover, commitCooldown],
  );

  const loadInitial = useCallback(() => {
    loadSeqRef.current += 1;
    const seq = loadSeqRef.current;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    clearSkeletonTimer();
    setPhase('loading');
    setLoadError(null);
    // 首屏 GET 发出后 >200ms 仍未完成且无数据才显示骨架，避免 200ms 内闪现。
    skeletonTimerRef.current = setTimeout(() => {
      skeletonTimerRef.current = null;
      if (loadSeqRef.current !== seq) return;
      setPhase((prev) => (prev === 'loading' ? 'skeleton' : prev));
    }, 200);

    getSchedule(controller.signal)
      .then((result) => {
        if (loadSeqRef.current !== seq) return;
        clearSkeletonTimer();
        if (result.kind === 'ready') {
          acceptInitial(result.data);
        } else {
          setPhase('preparing');
        }
      })
      .catch((error: unknown) => {
        if (loadSeqRef.current !== seq) return;
        if (isAbortError(error)) return;
        clearSkeletonTimer();
        setLoadError(toUiError(error));
        setPhase('failed');
      });
  }, [acceptInitial, clearSkeletonTimer]);

  useEffect(() => {
    loadInitial();
    return () => {
      loadSeqRef.current += 1;
      loadAbortRef.current?.abort();
      clearSkeletonTimer();
    };
  }, [loadInitial, clearSkeletonTimer]);

  // 首载 202 preparing：每 2s GET（仅页面可见；隐藏暂停，回前台立即一次）。
  useEffect(() => {
    if (phase !== 'preparing') return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let busy = false;
    let hidden = document.visibilityState === 'hidden';
    let inflight: AbortController | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const tick = async () => {
      if (cancelled || busy) return;
      busy = true;
      const controller = new AbortController();
      inflight = controller;
      try {
        const result = await getSchedule(controller.signal);
        if (cancelled) return;
        if (result.kind === 'ready') {
          cancelled = true;
          clearTimer();
          acceptInitial(result.data);
          return;
        }
        // 202：继续等待
      } catch (error: unknown) {
        if (cancelled) return;
        if (isAbortError(error)) return;
        cancelled = true;
        clearTimer();
        setLoadError(toUiError(error));
        setPhase('failed');
        return;
      } finally {
        busy = false;
      }
      if (!cancelled) schedule();
    };

    const schedule = () => {
      if (cancelled || hidden) return;
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        void tick();
      }, POLL_INTERVAL_MS);
    };

    const handleVisibility = () => {
      if (cancelled) return;
      if (document.visibilityState === 'hidden') {
        hidden = true;
        clearTimer();
      } else if (hidden) {
        hidden = false;
        void tick();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    schedule();

    return () => {
      cancelled = true;
      clearTimer();
      inflight?.abort();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [phase, acceptInitial]);

  // ---------- 跨午夜（同一数据周内） ----------
  useEffect(() => {
    if (!data) return;
    if (rollover.waiting || rollover.timedOut) return;
    if (getWeekStartDate(nowMs) !== data.meta.weekStartDate) return;
    const prev = uiRef.current;
    if (!prev.followToday || prev.day === rawTodayWeekday) return;
    commitUi(applyMidnight(prev, rawTodayWeekday));
  }, [nowMs, data, rollover.waiting, rollover.timedOut, rawTodayWeekday, commitUi]);

  // ---------- 跨周等待态 ----------
  const overdue = useMemo(() => {
    if (!data || phase !== 'ready') return false;
    const weekEndMs = Date.parse(data.meta.weekEnd);
    if (!Number.isFinite(weekEndMs)) return false;
    return nowMs >= weekEndMs && getWeekStartDate(nowMs) !== data.meta.weekStartDate;
  }, [data, phase, nowMs]);

  useEffect(() => {
    if (!overdue) return;
    const expected = getWeekStartDate(nowMs);
    if (!expected) return;
    const active = rollover.waiting || rollover.timedOut;
    // 等待/超时期间自然周又前进（或 offsetFromServerNow 漂移）时，期望周已过期：
    // 更新期望周并重新进入等待，恢复 2s 轮询与 15s 超时，避免永久冻结在旧周上且无自愈通道。
    if (active && rollover.expectedWeekStartDate !== expected) {
      commitRollover({ waiting: true, timedOut: false, expectedWeekStartDate: expected });
      return;
    }
    if (active) return;
    commitRollover({ waiting: true, timedOut: false, expectedWeekStartDate: expected });
  }, [overdue, rollover.waiting, rollover.timedOut, rollover.expectedWeekStartDate, nowMs, commitRollover]);

  const acceptNewWeek = useCallback(
    (body: ScheduleResponse) => {
      const now = Date.now();
      const nextOffset = offsetFromServerNow(body.serverNow, now);
      const todayWd = getBeijingWeekday(now + nextOffset);
      commitData(body);
      commitOffset(nextOffset);
      // 跨周：重置为今天、followToday=true、清空搜索与类型/展开。
      commitUi(applyNewData(uiRef.current, { items: body.items, weekChanged: true, todayWeekday: todayWd }));
      commitRollover({ waiting: false, timedOut: false, expectedWeekStartDate: null });
      const serverCooldown = Number(body.meta.manualCooldownSec);
      if (Number.isFinite(serverCooldown) && serverCooldown > 0) commitCooldown(now + serverCooldown * 1000);
    },
    [commitData, commitOffset, commitUi, commitRollover, commitCooldown],
  );

  // 跨周轮询：仅接受 weekStartDate === expected 的 200；旧周 200 与 202 忽略并继续；
  // 503/网络错立即停止并 timedOut；15s 无匹配停止并 timedOut。
  useEffect(() => {
    if (!rollover.waiting || rollover.expectedWeekStartDate === null) return undefined;
    const expected = rollover.expectedWeekStartDate;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let busy = false;
    let hidden = document.visibilityState === 'hidden';
    let inflight: AbortController | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const stopAll = () => {
      clearTimer();
      if (inflight) {
        inflight.abort();
        inflight = null;
      }
    };
    const markTimedOut = () => {
      commitRollover({ waiting: false, timedOut: true, expectedWeekStartDate: expected });
    };

    const timeoutTimer = setTimeout(() => {
      if (cancelled) return;
      cancelled = true;
      stopAll();
      markTimedOut();
    }, ROLLOVER_TIMEOUT_MS);

    const tick = async () => {
      if (cancelled || busy) return;
      busy = true;
      const controller = new AbortController();
      inflight = controller;
      try {
        const result = await getSchedule(controller.signal);
        if (cancelled) return;
        if (result.kind === 'ready') {
          const week = result.data.meta?.weekStartDate;
          if (week === expected) {
            cancelled = true;
            clearTimeout(timeoutTimer);
            stopAll();
            acceptNewWeek(result.data);
            return;
          }
          // 200 但仍属旧周（即使 isStale=true）或不是期望周：忽略，不改标题/日期/列表。
        }
        // 202 同样忽略
      } catch (error: unknown) {
        if (cancelled) return;
        if (isAbortError(error)) return;
        // 503 / 网络错误：立即停止轮询并置超时状态
        cancelled = true;
        clearTimeout(timeoutTimer);
        stopAll();
        markTimedOut();
        return;
      } finally {
        busy = false;
      }
      if (!cancelled) schedule();
    };

    const schedule = () => {
      if (cancelled || hidden) return;
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        void tick();
      }, POLL_INTERVAL_MS);
    };

    const handleVisibility = () => {
      if (cancelled) return;
      if (document.visibilityState === 'hidden') {
        hidden = true;
        clearTimer();
      } else if (hidden) {
        hidden = false;
        void tick();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    schedule();

    return () => {
      cancelled = true;
      clearTimeout(timeoutTimer);
      stopAll();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [rollover.waiting, rollover.expectedWeekStartDate, acceptNewWeek, commitRollover]);

  // ---------- “下一部”开播播报（不读秒；仅跨越上一主条目 airingAt 时播报一次） ----------
  const nextMode = nextView?.mode ?? null;
  const nextPrimaryAt = nextView?.primary?.airingAt ?? null;
  useEffect(() => {
    if (nextMode === null) {
      nextTrackerRef.current = null;
      trackerDataRef.current = null;
      return;
    }
    // 数据被替换（手动/跨周更新）时重置跟踪器，避免把旧周主条目的开播时刻误报。
    if (trackerDataRef.current !== data) {
      trackerDataRef.current = data;
      nextTrackerRef.current = { mode: nextMode, primaryAt: nextPrimaryAt };
      return;
    }
    const previous = nextTrackerRef.current;
    const crossed =
      previous !== null &&
      previous.mode === 'next' &&
      previous.primaryAt !== null &&
      nowMs >= previous.primaryAt * 1000;
    if (crossed && previous !== null && previous.primaryAt !== null) {
      const slot = secondsToBeijingSlot(previous.primaryAt);
      setLiveMessage(`${slot.time} 的作品已开始播出`);
    }
    nextTrackerRef.current = {
      mode: nextMode,
      primaryAt:
        crossed && nextMode === 'next' && nextPrimaryAt === previous?.primaryAt
          ? null
          : nextPrimaryAt,
    };
  }, [data, nowMs, nextMode, nextPrimaryAt]);

  // ---------- toast ----------
  const showToast = useCallback((text: string) => {
    toastSeqRef.current += 1;
    const id = toastSeqRef.current;
    setToast({ id, text });
    if (liveTimerRef.current !== null) clearTimeout(liveTimerRef.current);
    setLiveMessage('');
    liveTimerRef.current = setTimeout(() => {
      liveTimerRef.current = null;
      setLiveMessage(text);
    }, 60);
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast((current) => (current && current.id === id ? null : current));
    }, TOAST_DURATION_MS);
  }, []);

  useEffect(
    () => () => {
      if (toastTimerRef.current !== null) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      if (liveTimerRef.current !== null) {
        clearTimeout(liveTimerRef.current);
        liveTimerRef.current = null;
      }
    },
    [],
  );

  // ---------- 手动更新（后台直接跑；口令/失败详情才弹窗；绝不自动开跑） ----------
  const runRefresh = useCallback(
    async (token?: string): Promise<boolean> => {
      if (workingRef.current) return false;
      workingRef.current = true;
      const seq = attemptSeqRef.current + 1;
      attemptSeqRef.current = seq;
      const attempt = { seq, dismissed: false };
      attemptRef.current = attempt;
      setRefresh({ state: 'working', error: null });

      let body: ScheduleResponse;
      try {
        body = await postRefresh(token);
      } catch (error: unknown) {
        workingRef.current = false;
        if (isAbortError(error)) {
          setRefresh({ state: 'idle', error: null });
          return false;
        }
        const rawErr = toUiError(error);
        const uiErr: UiError = {
          ...rawErr,
          message: cleanErrorMessage(rawErr.message) || '更新失败，请稍后重试',
        };
        const now = Date.now();
        const isAuthFailure = uiErr.code === 'auth_failed' || uiErr.code === 'unauthorized';
        let cooldownMs = 0;
        if (!isAuthFailure) {
          if (typeof uiErr.retryAfterSec === 'number' && Number.isFinite(uiErr.retryAfterSec)) {
            cooldownMs = Math.max(0, uiErr.retryAfterSec) * 1000;
          } else {
            cooldownMs = REFRESH_COOLDOWN_MS;
          }
        }
        if (cooldownMs > 0) commitCooldown(now + cooldownMs);
        const attemptedAt = uiErr.attemptedAt ?? new Date(now).toISOString();
        const modalAlreadyOpen = refreshOpenRef.current;

        if (dataRef.current === null) {
          setLoadError({ ...uiErr, attemptedAt });
          setPhase('failed');
          if (isAuthFailure) {
            setRefresh({ state: 'error', error: uiErr });
            setRefreshOpenBoth(true);
          } else {
            setRefresh({ state: 'idle', error: null });
          }
        } else if (modalAlreadyOpen) {
          setRefresh({ state: 'error', error: uiErr });
        } else if (!attempt.dismissed) {
          setRefresh({ state: 'error', error: uiErr });
          setRefreshOpenBoth(true);
        } else {
          setRefresh({ state: 'idle', error: null });
          showToast('更新未完成，可稍后重试');
        }
        return false;
      }

      workingRef.current = false;
      const now = Date.now();
      const nextOffset = offsetFromServerNow(body.serverNow, now);
      const todayWd = getBeijingWeekday(now + nextOffset);
      const oldData = dataRef.current;
      const weekChanged = oldData === null || body.meta.weekStartDate !== oldData.meta.weekStartDate;

      if (oldData === null) {
        commitData(body);
        commitOffset(nextOffset);
        commitUi(createUiState(todayWd));
        commitRollover({ waiting: false, timedOut: false, expectedWeekStartDate: null });
        setLoadError(null);
        setPhase('ready');
      } else {
        const rolloverNow = rolloverRef.current;
        const rolloverActive = rolloverNow.waiting || rolloverNow.timedOut;
        const expected = rolloverNow.expectedWeekStartDate ?? getWeekStartDate(now + nextOffset);
        const matchesExpectedWeek = body.meta.weekStartDate === expected;
        const matchesCurrentWeek = body.meta.weekStartDate === getWeekStartDate(now + nextOffset);

        if (!(rolloverActive && !matchesExpectedWeek && !matchesCurrentWeek)) {
          const prevUi = uiRef.current;
          const nextUi = weekChanged
            ? applyNewData(prevUi, { items: body.items, weekChanged: true, todayWeekday: todayWd })
            : applyNewData(prevUi, {
                items: deriveScope(body.items, prevUi).baseScope,
                weekChanged: false,
                todayWeekday: todayWd,
              });
          commitUi(nextUi);
          commitData(body);
          commitOffset(nextOffset);
          if (matchesExpectedWeek || matchesCurrentWeek) {
            commitRollover({ waiting: false, timedOut: false, expectedWeekStartDate: null });
          }
        }
      }

      commitCooldown(now + REFRESH_COOLDOWN_MS);
      setDoneNonce((n) => n + 1);
      setRefresh({ state: 'idle', error: null });
      if (refreshOpenRef.current) setRefreshOpenBoth(false);
      showToast(`排期已更新，本周 ${body.meta.weekTotal} 次`);
      return true;
    },
    [commitCooldown, commitData, commitOffset, commitRollover, commitUi, setRefreshOpenBoth, showToast],
  );

  const startRefresh = useCallback(
    (token?: string) => {
      void runRefresh(token);
    },
    [runRefresh],
  );

  const retryRefresh = useCallback(() => {
    if (workingRef.current) return;
    if (Date.now() < cooldownUntilRef.current) return;
    void runRefresh();
  }, [runRefresh]);

  const openRefresh = useCallback(() => {
    if (workingRef.current || Date.now() < cooldownUntilRef.current) return;
    if (dataRef.current?.meta.authRequired) {
      setRefresh({ state: 'idle', error: null });
      setRefreshOpenBoth(true);
      return;
    }
    void runRefresh();
  }, [runRefresh, setRefreshOpenBoth]);

  const closeRefresh = useCallback(() => {
    if (attemptRef.current) attemptRef.current.dismissed = true;
    setRefreshOpenBoth(false);
    setRefresh((current) =>
      current.state === 'working' ? current : { state: 'idle', error: null },
    );
  }, [setRefreshOpenBoth]);

  // ---------- 列表交互（live 播报只在动作后写一句摘要） ----------
  const handleSelectDay = useCallback(
    (day: Weekday) => {
      const next = selectDay(uiRef.current, day, todayWeekday);
      commitUi(next);
      const current = dataRef.current;
      const metaNow = current?.meta;
      if (!metaNow) return;
      const target = metaNow.weekDays.find((entry) => entry.weekday === day);
      const count = current ? deriveScope(current.items, next, current.catalog).displayed.length : 0;
      if (target) {
        setLiveMessage(
          next.genre !== ALL_GENRES
            ? `已切换到${target.zh}，已筛选「${next.genre}」，${count} 次更新`
            : `已切换到${target.zh}，${count} 次更新`,
        );
      }
    },
    [commitUi, todayWeekday],
  );

  const handleQueryInput = useCallback(
    (raw: string) => {
      commitUi(changeQueryInput(uiRef.current, raw));
    },
    [commitUi],
  );

  const handleQuerySubmit = useCallback(
    (raw: string) => {
      const current = dataRef.current;
      if (!current) return;
      const prev = uiRef.current;
      const next = submitQuery(prev, raw, current.items);
      const searchOrQueryChanged = next.submittedQuery !== prev.submittedQuery || next.query !== prev.query;
      const genreChanged = next.genre !== prev.genre;
      if (!searchOrQueryChanged && !genreChanged) return;
      commitUi(next);
      if (!searchOrQueryChanged) return;
      const displayedCount = deriveScope(current.items, next).displayed.length;
      const trimmed = raw.trim();
      if (trimmed !== '') {
        if (next.genre !== ALL_GENRES) {
          // 选中类型时：不能把过滤后的条数说成全周总数；0 条也要说明筛选条件。
          setLiveMessage(
            displayedCount === 0
              ? `搜索「${next.submittedQuery}」，已筛选「${next.genre}」，0 条结果`
              : `搜索「${next.submittedQuery}」，已筛选「${next.genre}」，${displayedCount} 次更新`,
          );
        } else {
          setLiveMessage(`搜索「${next.submittedQuery}」，全周共 ${displayedCount} 条结果`);
        }
        return;
      }
      if (prev.submittedQuery !== '') {
        const scopeText = weekdayZhOf(current.meta.weekDays, next.day);
        if (next.genre !== ALL_GENRES) {
          setLiveMessage(`已清除搜索，保留「${next.genre}」筛选，${scopeText} ${displayedCount} 次更新`);
        } else {
          setLiveMessage(`已清除搜索，回到${scopeText}，${displayedCount} 次更新`);
        }
      }
    },
    [commitUi],
  );

  const handleClearSearch = useCallback(() => {
    const current = dataRef.current;
    const prev = uiRef.current;
    const next = clearSearch(prev, current?.items ?? []);
    if (prev.submittedQuery === '' && prev.query === '') return;
    commitUi(next);
    const displayedCount = current ? deriveScope(current.items, next).displayed.length : 0;
    const scopeText = current ? weekdayZhOf(current.meta.weekDays, next.day) : '';
    if (next.genre !== ALL_GENRES) {
      setLiveMessage(`已清除搜索，保留「${next.genre}」筛选，${scopeText} ${displayedCount} 次更新`);
    } else {
      setLiveMessage(`已清除搜索，回到${scopeText}，${displayedCount} 次更新`);
    }
  }, [commitUi]);

  const handleSelectGenre = useCallback(
    (label: string) => {
      const current = dataRef.current;
      const prev = uiRef.current;
      const next = selectGenre(prev, label);
      if (next.genre === prev.genre) return;
      commitUi(next);
      const scopeNext = deriveScope(current?.items ?? [], next);
      const displayedCount = scopeNext.displayed.length;
      const scopeText = scopeNext.searchMode
        ? `搜索「${next.submittedQuery}」`
        : weekdayZhOf(current?.meta.weekDays ?? [], next.day);
      if (next.genre === ALL_GENRES) {
        setLiveMessage(`已取消类型筛选，${scopeText}共 ${displayedCount} 次更新`);
      } else {
        setLiveMessage(`已筛选「${next.genre}」，${scopeText} ${displayedCount} 次更新`);
      }
    },
    [commitUi],
  );

  const handleToggleExpanded = useCallback(() => {
    commitUi(toggleExpanded(uiRef.current));
  }, [commitUi]);

  const handleClearSearchAndGenre = useCallback(() => {
    const current = dataRef.current;
    const next = clearSearchAndGenre(uiRef.current);
    commitUi(next);
    const count = current ? deriveScope(current.items, next).displayed.length : 0;
    const scopeText = current ? weekdayZhOf(current.meta.weekDays, next.day) : '';
    setLiveMessage(`已清除搜索与筛选，回到${scopeText}，${count} 次更新`);
  }, [commitUi]);

  const handleEmptyAction = useCallback(
    (type: EmptyStateActionType) => {
      const current = dataRef.current;
      if (!current) return;
      if (type === 'goto-today') {
        handleSelectDay(todayWeekday);
        return;
      }
      if (type === 'goto-next-day') {
        const view = buildNextUpView(current.items, Date.now() + offsetRef.current);
        const targetDay = view.primary?.weekday ?? null;
        if (targetDay) handleSelectDay(targetDay);
        return;
      }
      if (type === 'clear-genre') {
        if (uiRef.current.genre !== ALL_GENRES) handleSelectGenre(uiRef.current.genre);
        return;
      }
      if (type === 'clear-search') {
        handleClearSearch();
        return;
      }
      if (type === 'clear-search-and-genre') {
        handleClearSearchAndGenre();
      }
    },
    [handleSelectDay, handleSelectGenre, handleClearSearch, handleClearSearchAndGenre, todayWeekday],
  );

  // ---------- 弹窗 ----------
  const openDetail = useCallback(
    (item: ScheduleItem | CatalogItem, trigger: HTMLButtonElement | null = null) => {
      detailTriggerRef.current = trigger;
      setDetail({ item, trigger });
    },
    [],
  );

  const closeDetail = useCallback(() => {
    const trigger = detailTriggerRef.current;
    detailTriggerRef.current = null;
    setDetail(null);
    const target: HTMLElement | null =
      trigger && trigger.isConnected ? trigger : document.getElementById('schedule-title');
    target?.focus({ preventScroll: true });
  }, []);

  const retryInitial = useCallback(async () => {
    if (initialRetryingRef.current || workingRef.current) return;
    initialRetryingRef.current = true;
    setInitialRetrying(true);
    let recovered = false;
    try {
      const result = await getSchedule();
      if (result.kind === 'ready') {
        acceptInitial(result.data);
        recovered = true;
      }
    } catch {
      recovered = false;
    }
    if (!recovered) {
      await runRefresh();
    }
    initialRetryingRef.current = false;
    setInitialRetrying(false);
  }, [acceptInitial, runRefresh]);

  const actions = useMemo<ScheduleControllerActions>(
    () => ({
      selectDay: handleSelectDay,
      queryInput: handleQueryInput,
      submitQuery: handleQuerySubmit,
      clearSearch: handleClearSearch,
      selectGenre: handleSelectGenre,
      toggleExpanded: handleToggleExpanded,
      clearSearchAndGenre: handleClearSearchAndGenre,
      handleEmptyAction,
      openDetail,
      closeDetail,
      openRefresh,
      closeRefresh,
      startRefresh: (token?: string) => {
        void startRefresh(token);
      },
      retryRefresh,
      retryInitial,
    }),
    [
      handleSelectDay,
      handleQueryInput,
      handleQuerySubmit,
      handleClearSearch,
      handleSelectGenre,
      handleToggleExpanded,
      handleClearSearchAndGenre,
      handleEmptyAction,
      openDetail,
      closeDetail,
      openRefresh,
      closeRefresh,
      startRefresh,
      retryRefresh,
      retryInitial,
    ],
  );

  return {
    phase,
    loadError,
    data,
    nowMs,
    todayWeekday,
    ui,
    scope,
    empty,
    notice,
    effectiveMeta,
    rollover,
    cooldownSec,
    toast,
    doneNonce,
    refreshOpen,
    refresh,
    initialRetrying,
    detail,
    // 命令栏忙碌态 / 失败面板重试忙碌态只看客户端 working（不读取冻结的 meta.refreshing）。
    refreshing: working,
    liveMessage,
    actions,
  };
}
