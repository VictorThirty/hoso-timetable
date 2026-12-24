import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';

import { CommandBar } from './components/CommandBar';
import { DetailDialog } from './components/DetailDialog';
import { EmptyState } from './components/EmptyState';
import { FollowPanel } from './components/FollowPanel';
import { Footer } from './components/Footer';
import { Hero } from './components/Hero';
import { Notice } from './components/Notice';
import { RefreshDialog } from './components/RefreshDialog';
import { ScheduleSection } from './components/ScheduleSection';
import { Sidebar } from './components/Sidebar';
import { Skeleton, UnknownProgress } from './components/Skeleton';
import { TodayBoard } from './components/TodayBoard';
import { WeekRail } from './components/WeekRail';
import { useFollows } from './hooks/useFollows';
import { useMediaQuery } from './hooks/useMediaQuery';
import { useScheduleController } from './hooks/useScheduleController';
import { getBoardProgress } from './lib/airing';
import { formatDateTimeDot } from '../shared/format.js';
import { cleanErrorMessage } from '../shared/ui-state.js';

type Theme = 'light' | 'dark';

const THEME_STORAGE_KEY = 'hoso-theme';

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

/**
 * 应用根组件：跳过链接 + 命令栏 + 三色条 + 首屏大字 + 今日看板 + 七日轨 + 放送列表区
 * （全局黄旗 / 搜索与类型筛选 / 空态）+ 侧栏 + 页脚 + 弹窗 + toast + 唯一隐藏 live region。
 * - 所有数据、轮询、跨午夜/跨周、弹窗与提示状态由 useScheduleController 统一驱动；
 *   `data-ready="true"` 仅在 phase==='ready' 时写在最外层根节点，供 E2E 与样式判断。
 * - 主题切换与系统主题跟随保留在本组件（仅写 data-theme 与 localStorage['hoso-theme']）。
 */
export default function App() {
  const [theme, setTheme] = useState<Theme>(readInitialTheme);
  const explicitThemeRef = useRef(false);
  const controller = useScheduleController();
  const { followedIds, toggleFollow } = useFollows();
  const {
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
    cooldownSec,
    toast,
    doneNonce,
    refreshOpen,
    refresh,
    initialRetrying,
    detail,
    refreshing,
    liveMessage,
    actions,
  } = controller;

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

  const toggleTheme = useCallback(() => {
    explicitThemeRef.current = true;
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    applyTheme(next, true);
    setTheme(next);
  }, [theme]);

  // 跳过链接：首个可聚焦元素；点击后聚焦带 tabIndex=-1 的 #schedule-title。
  const handleSkip = useCallback((event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    const target = document.getElementById('schedule-title');
    target?.focus();
  }, []);

  const meta = data?.meta ?? null;
  const weekDays = meta?.weekDays ?? [];
  const dayCounts = meta?.dayCounts ?? [];
  const today =
    phase === 'ready' && weekDays.length > 0 ? (weekDays[todayWeekday - 1] ?? weekDays[0] ?? null) : null;
  const ready = phase === 'ready' && data !== null && effectiveMeta !== null && today !== null && meta !== null;

  const boardProgress = getBoardProgress(data?.items, nowMs);
  const narrowFollowLayout = useMediaQuery('(max-width: 900px)');

  const refreshDialog = refreshOpen ? (
    <RefreshDialog
      open={refreshOpen}
      authRequired={Boolean(meta?.authRequired) || (phase === 'failed' && loadError?.code === 'auth_failed')}
      cooldownSec={cooldownSec}
      state={refresh.state}
      error={refresh.error}
      onStart={actions.startRefresh}
      onRetry={actions.retryRefresh}
      onClose={actions.closeRefresh}
    />
  ) : null;

  return (
    <div className="hoso-app" data-ready={ready ? 'true' : undefined}>
      <a className="hoso-skip" href="#schedule-title" onClick={handleSkip}>
        跳到本周放送
      </a>

      <CommandBar
        nowMs={nowMs}
        theme={theme}
        onToggleTheme={toggleTheme}
        refreshing={refreshing}
        cooldownSec={cooldownSec}
        doneNonce={doneNonce}
        onOpenRefresh={actions.openRefresh}
      />

      {ready && data && meta && today ? (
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
                seasonLabel={meta.seasonLabel}
                weekStartDate={meta.weekStartDate}
                weekEndDate={meta.weekEndDate}
              />
              <TodayBoard
                nowMs={nowMs}
                today={today}
                items={data.items}
                progress={boardProgress}
                onOpenDetail={actions.openDetail}
              />
            </div>
            <WeekRail
              weekDays={weekDays}
              dayCounts={dayCounts}
              selectedDay={ui.day}
              todayWeekday={todayWeekday}
              onSelectDay={actions.selectDay}
            />
            <div className="hoso-wrap hoso-results">
              <div className="hoso-sched-col">
                {notice ? (
                  <Notice
                    flag={notice.flag}
                    alert={notice.flag === '失败'}
                    className="hoso-global-notice"
                  >
                    {notice.text}
                  </Notice>
                ) : null}
                {narrowFollowLayout && followedIds.size > 0 ? (
                  <div className="hoso-follow-top">
                    <FollowPanel
                      items={data.items}
                      catalog={data.catalog ?? []}
                      followedIds={followedIds}
                      nowMs={nowMs}
                      onOpenDetail={actions.openDetail}
                      onToggleFollow={toggleFollow}
                    />
                  </div>
                ) : null}
                <ScheduleSection
                  items={data.items}
                  displayed={scope.displayed}
                  baseScope={scope.baseScope}
                  catalogDisplayed={scope.catalogDisplayed}
                  weekDays={weekDays}
                  day={ui.day}
                  todayWeekday={todayWeekday}
                  nowMs={nowMs}
                  query={ui.query}
                  submittedQuery={ui.submittedQuery}
                  genre={ui.genre}
                  expanded={ui.expanded}
                  searchMode={scope.searchMode}
                  onQueryInput={actions.queryInput}
                  onQuerySubmit={actions.submitQuery}
                  onClearSearch={actions.clearSearch}
                  onSelectGenre={actions.selectGenre}
                  onToggleExpanded={actions.toggleExpanded}
                  followedIds={followedIds}
                  onToggleFollow={toggleFollow}
                  onOpenDetail={actions.openDetail}
                />
                {empty ? <EmptyState state={empty} onAction={actions.handleEmptyAction} /> : null}
              </div>
              <Sidebar
                items={data.items}
                catalog={data.catalog ?? []}
                nowMs={nowMs}
                showFollowPanel={!narrowFollowLayout}
                lastSuccessAt={meta.generatedAt ?? null}
                nextRefreshAt={meta.nextRefreshAt ?? null}
                followedIds={followedIds}
                onToggleFollow={toggleFollow}
                onOpenDetail={actions.openDetail}
              />
            </div>
          </main>
        </>
      ) : phase === 'skeleton' ? (
        <Skeleton />
      ) : phase === 'preparing' ? (
        <main className="hoso-main hoso-state-wrap">
          <h1 className="hoso-sr-only">本周放送</h1>
          <section className="hoso-preparing" aria-labelledby="preparing-title">
            <p className="ef-eyebrow hoso-preparing-eyebrow">
              <span aria-hidden="true">// </span>
              <span lang="en">PREPARING</span>
              <span aria-hidden="true"> / </span>
              <span>正在准备</span>
            </p>
            <h2 id="preparing-title" className="hoso-preparing-h2">
              正在准备第一份数据
            </h2>
            <UnknownProgress
              ariaLabel="正在准备数据"
              label="PREPARING / 正在准备"
              text="正在拉取当季排期与本周放送…"
              reduceText="正在准备（进度未知）"
            />
            <p className="hoso-preparing-note">
              首次启动需要抓取当季排期与中文标题，完成后会自动进入本周放送。
            </p>
          </section>
        </main>
      ) : phase === 'failed' ? (
        <main className="hoso-main hoso-state-wrap">
          <h1 className="hoso-sr-only">本周放送</h1>
          <section className="ef-panel cut-br hoso-failed" aria-labelledby="failed-title">
            <p className="ef-eyebrow hoso-failed-eyebrow">
              <span aria-hidden="true">// </span>
              <span lang="en">UNAVAILABLE</span>
            </p>
            <h2 id="failed-title" className="hoso-failed-h2">
              暂时拿不到排期
            </h2>
            <Notice flag="失败" alert className="hoso-failed-notice">
              {cleanErrorMessage(loadError?.message) || '暂时无法载入排期，请稍后重试'}
            </Notice>
            {loadError?.attemptedAt ? (
              <p className="hoso-failed-attempt">上次尝试：{formatDateTimeDot(loadError.attemptedAt)}</p>
            ) : null}
            <div className="ef-actions hoso-failed-actions">
              <button
                type="button"
                className="ef-btn go hoso-failed-retry"
                aria-busy={initialRetrying}
                disabled={initialRetrying || refreshing || cooldownSec > 0}
                onClick={() => actions.retryInitial()}
              >
                {initialRetrying ? '重试中…' : '重试'}
              </button>
            </div>
            {cooldownSec > 0 ? (
              <p className="hoso-failed-cooldown">冷却中，还需 {cooldownSec} 秒</p>
            ) : null}
          </section>
        </main>
      ) : (
        <main className="hoso-main">
          <h1 className="hoso-sr-only">本周放送</h1>
        </main>
      )}

      {/* 首载 GET 未返回前不渲染页脚：否则页脚会短暂出现在首屏，随后被正文推走产生大幅 CLS。 */}
      {phase !== 'loading' ? <Footer /> : null}

      {toast ? (
        <div className="ef-toast hoso-toast">
          {toast.text}
        </div>
      ) : null}

      {detail ? (
        <DetailDialog
          item={detail.item}
          weekDays={weekDays}
          nowMs={nowMs}
          following={followedIds.has(detail.item.mediaId)}
          onToggleFollow={toggleFollow}
          onRequestClose={actions.closeDetail}
        />
      ) : null}

      {refreshDialog}

      <div className="hoso-sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveMessage}
      </div>
    </div>
  );
}
