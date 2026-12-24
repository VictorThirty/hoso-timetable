import { useEffect, useRef, useState } from 'react';

import { formatClock } from '../../shared/format.js';

export interface CommandBarProps {
  nowMs: number;
  theme: 'light' | 'dark';
  onToggleTheme(): void;
  refreshing: boolean;
  cooldownSec: number;
  doneNonce: number;
  onOpenRefresh(): void;
}

/**
 * 深色命令栏（两套主题都保持 #161616 底 / #ededed 字）。
 * 右侧顺序固定：北京时间时钟 → 主题切换（显示目标主题）→ 更新数据。
 * doneNonce 变化时给更新按钮挂一次 .ef-done / .is-done，600ms 后移除（减少动效下同样只挂一次）。
 */
export function CommandBar({
  nowMs,
  theme,
  onToggleTheme,
  refreshing,
  cooldownSec,
  doneNonce,
  onOpenRefresh,
}: CommandBarProps) {
  const [done, setDone] = useState(false);
  const seenNonce = useRef(doneNonce);

  useEffect(() => {
    if (seenNonce.current === doneNonce) return;
    setDone(true);
    const timer = setTimeout(() => {
      seenNonce.current = doneNonce;
      setDone(false);
    }, 600);
    return () => clearTimeout(timer);
  }, [doneNonce]);

  const nextThemeLabel = theme === 'dark' ? '浅色' : '深色';
  const refreshLabel = refreshing
    ? '更新中…'
    : cooldownSec > 0
      ? `冷却 ${cooldownSec}s`
      : '更新数据';
  // 单文件快照模式没有后端可更新，也没有站点根路径可跳转。
  const standalone = document.documentElement.dataset.standalone === 'true';

  return (
    <header className="ef-cmdbar hoso-cmdbar">
      <a className="brand hoso-brand" href={standalone ? window.location.pathname : '/'}>
        <span className="seal ef-seal hoso-seal" aria-hidden="true">
          放
        </span>
        <span className="hoso-brand-name">放送表</span>
        <span className="hoso-brand-en" lang="en">
          ANIME TIMETABLE
        </span>
      </a>

      <nav className="hoso-cmd-nav" aria-label="页面导航">
        <a href="#schedule">
          <span>本周放送</span>
        </a>
      </nav>

      <div className="util hoso-cmd-util">
        <div className="hoso-cmd-clock">
          <span className="hoso-cmd-clock-label">北京时间</span>
          <span className="hoso-cmd-clock-time">
            <span className="hoso-clock-full">{formatClock(nowMs, true)}</span>
            <span className="hoso-clock-short">{formatClock(nowMs, false)}</span>
          </span>
        </div>

        <button
          type="button"
          className="ef-btn hoso-cmd-btn hoso-theme-btn"
          aria-label={`切换为${nextThemeLabel}主题`}
          onClick={onToggleTheme}
        >
          <span className="hoso-theme-full" aria-hidden="true">
            {nextThemeLabel}
          </span>
          <span className="hoso-theme-short" aria-hidden="true">
            {nextThemeLabel}
          </span>
        </button>

        {!standalone && (
          <button
            type="button"
            className={`ef-btn hoso-cmd-btn hoso-refresh-btn${done ? ' is-done ef-done' : ''}`}
            aria-label={refreshLabel}
            aria-busy={refreshing}
            disabled={refreshing || cooldownSec > 0}
            onClick={onOpenRefresh}
          >
            <span className="hoso-refresh-full" aria-hidden="true">
              {refreshLabel}
            </span>
            <span className="hoso-refresh-short" aria-hidden="true">
              {refreshing ? '更新中' : refreshLabel}
            </span>
          </button>
        )}
      </div>
    </header>
  );
}
