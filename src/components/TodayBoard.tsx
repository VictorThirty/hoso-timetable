import type { CSSProperties, MouseEvent } from 'react';

import { formatClock, formatDateDot, formatEpisode } from '../../shared/format.js';
import { secondsToBeijingSlot } from '../../shared/time.js';
import { buildNextUpView, getAiringStatus } from '../lib/airing';
import type { BoardProgress } from '../lib/airing';
import type { ScheduleItem, WeekDay } from '../types';

export interface TodayBoardProps {
  nowMs: number;
  weekDays: WeekDay[];
  today: WeekDay;
  items: ScheduleItem[];
  progress: BoardProgress;
  onOpenDetail(item: ScheduleItem, trigger: HTMLButtonElement): void;
}

/**
 * 今日看板（静态、直角白板；右下 10px 斜线硬影只是装饰，aria-hidden）。
 * - 大号两位星期号（06）带 aria-label“周六，本周第 6 天”；
 * - 北京时间大钟来自唯一的 useNow；
 * - “下一部”与 T9 侧栏共用 buildNextUpView；回退句逐字按设计 §2.5，且不渲染按钮；
 * - 底部真实进度 本周已播 N / M 条（0 条隐藏整行）。
 */
export function TodayBoard({ nowMs, today, items, progress, onOpenDetail }: TodayBoardProps) {
  const view = buildNextUpView(items, nowMs);
  const primary = view.primary;
  const dayNumber = String(today.weekday).padStart(2, '0');
  const weekdayLabel = `${today.zh}，本周第 ${today.weekday} 天`;
  const percentText = `${String(Math.round(progress.ratio * 100)).padStart(3, '0')}%`;

  let nextArea;

  if (view.mode === 'next' && primary) {
    const slot = secondsToBeijingSlot(primary.airingAt);
    const remainingMs = Math.max(0, primary.airingAt * 1000 - nowMs);
    const minutesToStart = Math.max(1, Math.ceil(remainingMs / 60000));
    const episodeText = formatEpisode(primary.episode);
    const status = getAiringStatus(primary, nowMs);
    const countdownText = status.countdown ?? '00:00:00';
    const ariaLabel = `下一部：${primary.title}，${slot.label} ${slot.time} ${episodeText}，距开播约 ${minutesToStart} 分钟`;

    nextArea = (
      <button
        type="button"
        className="hoso-next"
        aria-label={ariaLabel}
        onClick={(event: MouseEvent<HTMLButtonElement>) => onOpenDetail(primary, event.currentTarget)}
      >
        <span className="hoso-next-eyebrow ef-eyebrow" aria-hidden="true">
          <span>// </span>
          <span lang="en">NEXT</span>
          <span> / </span>
          <span>下一部</span>
        </span>
        <span className="hoso-next-detail" aria-hidden="true">
          详情 <span>›</span>
        </span>
        <span className="hoso-next-meta ef-field" aria-hidden="true">
          {slot.label} / {slot.time} / {episodeText}
        </span>
        <span className="hoso-next-title" aria-hidden="true">
          {primary.title}
        </span>
        <span className="countdown-block" aria-hidden="true">
          <span className="countdown-caption">距开播</span>
          <span className="countdown-digits">{countdownText}</span>
        </span>
      </button>
    );
  } else if (view.mode === 'airing' && primary) {
    // 没有未来场次但有正在播出：显示“正在播出”及最早结束的一条，附加“剩余 mm:ss”。
    const slot = secondsToBeijingSlot(primary.airingAt);
    const status = getAiringStatus(primary, nowMs);
    nextArea = (
      <div className="hoso-board-fallback">
        <p className="ef-eyebrow hoso-fallback-eyebrow">
          <span aria-hidden="true">// </span>
          <span lang="en">ON AIR</span>
          <span aria-hidden="true"> / </span>
          <span>正在播出</span>
        </p>
        <p className="hoso-fallback-title">{primary.title}</p>
        <p className="hoso-fallback-remain ef-field">
          剩余 <span className="hoso-remaining">{status.countdown ?? '00:00'}</span>
          <span className="hoso-fallback-meta">
            {' '}
            / {slot.label} {slot.time} / {formatEpisode(primary.episode)}
          </span>
        </p>
      </div>
    );
  } else {
    const sentence = view.mode === 'all-aired' ? '本周更新已全部播出。' : '本周没有记录到放送。';
    nextArea = (
      <div className="hoso-board-fallback">
        <p className="ef-eyebrow hoso-fallback-eyebrow">
          <span aria-hidden="true">// </span>
          <span lang="en">NEXT</span>
          <span aria-hidden="true"> / </span>
          <span>下一部</span>
        </p>
        <p className="hoso-fallback-sentence">{sentence}</p>
      </div>
    );
  }

  return (
    <div
      className="hoso-board-wrap ef-in-power"
      style={{ '--i': 0 } as CSSProperties}
    >
      <section className="ef-panel hoso-board" aria-labelledby="today-board-title">
        <h2 className="hoso-board-tab" id="today-board-title">
          <span className="ef-eyebrow hoso-board-tab-en">
            <span aria-hidden="true">// </span>
            <span lang="en">TODAY</span>
          </span>
          <span className="hoso-board-tab-sep" aria-hidden="true">
            {' '}
            /{' '}
          </span>
          <span className="hoso-board-tab-zh">今日</span>
        </h2>

        <div className="hoso-board-head">
          <div className="hoso-board-date">
            <span className="hoso-board-zh">{today.zh}</span>
            <time className="hoso-board-date-dot ef-field" dateTime={today.date}>
              {formatDateDot(today.date)}
            </time>
          </div>
          <span className="hoso-board-no" aria-label={weekdayLabel}>
            <span aria-hidden="true">{dayNumber}</span>
          </span>
        </div>

        <div className="hoso-board-clock">
          <span className="hoso-board-clock-label">北京时间</span>
          <span className="hoso-board-clock-time">{formatClock(nowMs, true)}</span>
        </div>

        <div className="hoso-board-next">{nextArea}</div>

        {progress.total > 0 ? (
          <div
            className="ef-progress hoso-board-progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={progress.total}
            aria-valuenow={progress.pastCount}
            aria-label={`本周已播 ${progress.pastCount} / ${progress.total} 条`}
            style={{ '--p': progress.ratio } as CSSProperties}
          >
            <span className="hoso-board-progress-label ef-field">
              本周已播 {progress.pastCount} / {progress.total} 条
            </span>
            <span className="hoso-board-progress-readout ef-field" aria-hidden="true">
              {percentText}
            </span>
            <i aria-hidden="true" />
          </div>
        ) : null}
      </section>
      <span className="hoso-board-shadow" aria-hidden="true" />
    </div>
  );
}
