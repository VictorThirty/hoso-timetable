import { useCallback, useEffect, useRef, useState } from 'react';

import { getSchedule } from './api';
import { CommandBar } from './components/CommandBar';
import { Footer } from './components/Footer';
import { Hero } from './components/Hero';
import { ScheduleSection } from './components/ScheduleSection';
import { Sidebar } from './components/Sidebar';
import { TodayBoard } from './components/TodayBoard';
import { WeekRail } from './components/WeekRail';
import { useNow } from './hooks/useNow';
import { buildNextUpView } from './lib/airing';
import type { ScheduleItem, ScheduleResponse, Weekday } from './types';
import { getBeijingWeekday, secondsToBeijingSlot } from '../shared/time.js';
import {
  ALL_GENRES,
  applyMidnight,
  changeQueryInput,
  clearSearch,
  createUiState,
  deriveScope,
  selectDay,
  selectGenre,
  submitQuery,
  toggleExpanded,
  type UiState,
} from '../shared/ui-state.js';

type Theme = 'light' | 'dark';
type NextMode = 'next' | 'airing' | 'all-aired' | 'empty-week';

interface NextTracker {
  mode: NextMode;
  /** 该时刻“下一部”主条目的开播时刻（Unix 秒）；无主条目为 null。 */
  primaryAt: number | null;
}

const THEME_STORAGE_KEY = 'hoso-theme';
const WEEKDAY_FALLBACK = '一二三四五六日';

function readInitialTheme(): Theme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function applyTheme(theme: Theme, persist: boolean): void {
  document.documentElement.dataset.theme = theme;
  if (persist) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // 隐私模式等场景写入失败时仍切换当前页面主题。
    }
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#191919' : '#f4f4f2');
}

function weekdayZhOf(weekDays: { weekday: Weekday; zh: string }[], day: Weekday): string {
  return weekDays.find((entry) => entry.weekday === day)?.zh ?? `周${WEEKDAY_FALLBACK[day - 1] ?? ''}`;
}

/**
 * 应用根组件：命令栏、三色条、首屏大字、今日看板、七日轨、放送列表区（含搜索/类型筛选）、
 * 侧栏（接下来播出 / 更新记录）与页脚。
 * - UI 状态由 shared/ui-state.js 纯函数驱动：day/query/submittedQuery/genre/expanded/followToday；
 *   切日、搜索提交、清除、类型筛选都会向唯一的隐藏 role="status" 写入一句摘要，不把每秒变化写进去。
 * - 偏移校正：offsetMs = Date.parse(serverNow) - 收到响应时的本机时刻；全页单一 useNow。
 * - 详情弹窗与更新弹窗/轮询/空态/全局提示由 Task 10 接管；本任务保留触发接口占位。
 */
export default function App() {
  const [theme, setTheme] = useState<Theme>(readInitialTheme);
  const [data, setData] = useState<ScheduleResponse | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [offsetMs, setOffsetMs] = useState(0);
  const [liveMessage, setLiveMessage] = useState('');
  const [ui, setUi] = useState<UiState>(() => createUiState(getBeijingWeekday(Date.now())));
  const explicitThemeRef = useRef(false);
  const nextTrackerRef = useRef<NextTracker | null>(null);

  const nowMs = useNow(offsetMs);

  // 无显式存储时跟随系统主题变化；用户手动切换后忽略系统变化。
  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    } catch {
      stored = null;
    }
    explicitThemeRef.current = stored === 'light' || stored === 'dark';
    if (explicitThemeRef.current) return undefined;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (event: MediaQueryListEvent) => {
      if (explicitThemeRef.current) return;
      const next: Theme = event.matches ? 'dark' : 'light';
      applyTheme(next, false);
      setTheme(next);
    };
    media.addEventListener('change', handleChange);
    return () => media.removeEventListener('change', handleChange);
  }, []);

  // 首次载入：一次 GET /api/schedule；200 ready → 展示；202 preparing → 保持载入文案（T10 接管轮询）。
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    getSchedule(controller.signal)
      .then((result) => {
        if (cancelled) return;
        if (result.kind === 'ready') {
          setData(result.data);
          setOffsetMs(Date.parse(result.data.serverNow) - Date.now());
          setLoadState('ready');
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const name =
          typeof error === 'object' && error !== null && 'name' in error
            ? (error as { name?: unknown }).name
            : null;
        if (name === 'AbortError') return;
        setLoadState('unavailable');
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  const toggleTheme = useCallback(() => {
    explicitThemeRef.current = true;
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    applyTheme(next, true);
    setTheme(next);
  }, [theme]);

  const meta = data?.meta ?? null;
  const weekDays = meta?.weekDays ?? [];
  const weekDayCounts = meta?.dayCounts ?? [];
  const items = data?.items ?? [];
  const todayWeekday = getBeijingWeekday(nowMs);
  const today = weekDays[todayWeekday - 1] ?? weekDays[0] ?? null;
  const scope = deriveScope(items, ui);

  // 跟随今天：北京时间跨入新的一天（或数据到达校正了今天）时，若 followToday 仍为 true，
  // 按 applyMidnight 规则跳到新 today 并清空搜索/类型（保留 expanded）；不写入 live 播报。
  useEffect(() => {
    setUi((prev) => {
      if (!prev.followToday || prev.day === todayWeekday) return prev;
      return applyMidnight(prev, todayWeekday);
    });
  }, [todayWeekday]);

  // “下一部”开播播报：以上一时刻真实的 next 主条目（airingAt）为准。
  // 当它的开播时刻被跨过（nowMs >= airingAt）时，播报一次该条目的北京时间开播；
  // 不论下一帧仍为 next（后面还有场次，mode 不变）还是变成 airing（正在播出可能是另一条更早结束的场次），
  // 都只用上一主条目的时间播报一次；播报后立即把跟踪器更新到当前视图，因此不会每秒重复。
  // 不播报 ended / all-aired / empty-week，除非能归因于上一主条目的真实开播跨越。
  const nextView = data ? buildNextUpView(data.items, nowMs) : null;
  const nextMode = nextView?.mode ?? null;
  const nextPrimaryAt = nextView?.primary?.airingAt ?? null;
  const boardShowsNext =
    nextView !== null &&
    (nextView.mode === 'next' || (nextView.mode === 'airing' && nextView.primary !== null));
  useEffect(() => {
    if (nextMode === null) return;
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
      // 跨过开播后 next 主条目应已前进；若视图未变（异常/时钟回拨）则清空，避免重复播报同一条目。
      primaryAt:
        crossed && nextMode === 'next' && nextPrimaryAt === previous?.primaryAt
          ? null
          : nextPrimaryAt,
    };
  }, [nowMs, nextMode, nextPrimaryAt]);

  const handleSelectDay = useCallback(
    (day: Weekday) => {
      const next = selectDay(ui, day, todayWeekday);
      setUi(next);
      if (!meta) return;
      const target = meta.weekDays.find((item) => item.weekday === day);
      const count = meta.dayCounts[day - 1] ?? 0;
      if (target) setLiveMessage(`已切换到${target.zh}，${count} 条更新`);
    },
    [meta, todayWeekday, ui],
  );

  const handleQueryInput = useCallback((raw: string) => {
    setUi((prev) => changeQueryInput(prev, raw));
  }, []);

  const handleQuerySubmit = useCallback(
    (raw: string) => {
      if (!data) return;
      const prev = ui;
      const next = submitQuery(prev, raw, items);
      setUi(next);
      if (next.submittedQuery === prev.submittedQuery && next.query === prev.query) return;
      const displayedCount = deriveScope(items, next).displayed.length;
      const trimmed = raw.trim();
      if (trimmed !== '') {
        setLiveMessage(`搜索「${next.submittedQuery}」，全周共 ${displayedCount} 条结果`);
        return;
      }
      if (prev.submittedQuery !== '') {
        const scopeText = weekdayZhOf(weekDays, next.day);
        if (next.genre !== ALL_GENRES) {
          setLiveMessage(`已清除搜索，保留「${next.genre}」筛选，${scopeText} ${displayedCount} 条更新`);
        } else {
          setLiveMessage(`已清除搜索，回到${scopeText}，${displayedCount} 条更新`);
        }
      }
    },
    [data, items, ui, weekDays],
  );

  const handleClearSearch = useCallback(() => {
    const prev = ui;
    const next = clearSearch(prev, items);
    setUi(next);
    if (prev.submittedQuery === '' && prev.query === '') return;
    const displayedCount = deriveScope(items, next).displayed.length;
    const scopeText = weekdayZhOf(weekDays, next.day);
    if (next.genre !== ALL_GENRES) {
      setLiveMessage(`已清除搜索，保留「${next.genre}」筛选，${scopeText} ${displayedCount} 条更新`);
    } else {
      setLiveMessage(`已清除搜索，回到${scopeText}，${displayedCount} 条更新`);
    }
  }, [items, ui, weekDays]);

  const handleSelectGenre = useCallback(
    (label: string) => {
      const prev = ui;
      const next = selectGenre(prev, label);
      if (next.genre === prev.genre) return;
      setUi(next);
      const nextScope = deriveScope(items, next);
      const displayedCount = nextScope.displayed.length;
      const scopeText = nextScope.searchMode
        ? `搜索「${next.submittedQuery}」`
        : weekdayZhOf(weekDays, next.day);
      if (next.genre === ALL_GENRES) {
        setLiveMessage(`已取消类型筛选，${scopeText} ${displayedCount} 条更新`);
      } else {
        setLiveMessage(`已筛选「${next.genre}」，${scopeText} ${displayedCount} 条更新`);
      }
    },
    [items, ui, weekDays],
  );

  const handleToggleExpanded = useCallback(() => {
    setUi((prev) => toggleExpanded(prev));
  }, []);

  // 详情弹窗与更新弹窗由 Task 10 接管；本任务只提供触发接口。
  const handleOpenDetail = useCallback(
    (_item: ScheduleItem, _trigger: HTMLButtonElement) => undefined,
    [],
  );
  const handleOpenRefresh = useCallback(() => undefined, []);

  const showShell = data !== null && meta !== null && today !== null;

  return (
    <>
      <CommandBar
        nowMs={nowMs}
        theme={theme}
        onToggleTheme={toggleTheme}
        refreshing={false}
        doneNonce={0}
        onOpenRefresh={handleOpenRefresh}
      />

      {showShell ? (
        <>
          <div className="ef-tri ef-in-sweep hoso-tri" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <main className="hoso-main">
            <div className="hoso-wrap hoso-top">
              <Hero
                weekNumber={meta.weekNumber}
                seasonLabelEn={meta.seasonLabelEn}
                weekStartDate={meta.weekStartDate}
                weekEndDate={meta.weekEndDate}
                seasonTotal={meta.seasonTotal}
                weekTotal={meta.weekTotal}
              />
              <TodayBoard
                nowMs={nowMs}
                weekDays={weekDays}
                today={today}
                items={data.items}
                onOpenDetail={handleOpenDetail}
              />
            </div>
            <WeekRail
              weekDays={weekDays}
              dayCounts={weekDayCounts}
              selectedDay={ui.day}
              todayWeekday={todayWeekday}
              onSelectDay={handleSelectDay}
            />
            <div className="hoso-wrap hoso-results">
              <ScheduleSection
                items={data.items}
                displayed={scope.displayed}
                baseScope={scope.baseScope}
                weekDays={weekDays}
                day={ui.day}
                todayWeekday={todayWeekday}
                nowMs={nowMs}
                query={ui.query}
                submittedQuery={ui.submittedQuery}
                genre={ui.genre}
                expanded={ui.expanded}
                searchMode={scope.searchMode}
                onQueryInput={handleQueryInput}
                onQuerySubmit={handleQuerySubmit}
                onClearSearch={handleClearSearch}
                onSelectGenre={handleSelectGenre}
                onToggleExpanded={handleToggleExpanded}
                onOpenDetail={handleOpenDetail}
              />
              <Sidebar
                items={data.items}
                nowMs={nowMs}
                boardShowsNext={boardShowsNext}
                lastSuccessAt={meta.generatedAt ?? null}
                nextRefreshAt={meta.nextRefreshAt ?? null}
                onOpenDetail={handleOpenDetail}
              />
            </div>
          </main>
        </>
      ) : (
        <main className="hoso-main">
          <div className="hoso-wrap">
            <p className="hoso-loading">
              {loadState === 'unavailable' ? '数据暂时没有到达' : '正在载入本周放送'}
            </p>
          </div>
        </main>
      )}

      <Footer />

      <div className="hoso-sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveMessage}
      </div>
    </>
  );
}
