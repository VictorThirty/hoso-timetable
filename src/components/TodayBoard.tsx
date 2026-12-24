import type { CSSProperties, MouseEvent } from 'react';

import { formatClock, formatEpisode, formatShortDate } from '../../shared/format.js';
import { secondsToBeijingSlot } from '../../shared/time.js';
import { buildNextUpView, getAiringStatus } from '../lib/airing';
import type { BoardProgress } from '../lib/airing';
import type { ScheduleItem, WeekDay } from '../types';

export interface TodayBoardProps {
  nowMs: number;
  today: WeekDay;
  items: ScheduleItem[];
  progress: BoardProgress;
  onOpenDetail(item: ScheduleItem, trigger: HTMLButtonElement): void;
}

/** 横向今日状态带：今日日期与时钟 ｜ 最近一部及倒计时 ｜ 本周已播进度。 */
export function TodayBoard({ nowMs, today, items, progress, onOpenDetail }: TodayBoardProps) {
  const view = buildNextUpView(items, nowMs);
  const primary = view.primary;
  const percentText = `${Math.round(progress.ratio * 100)}%`;

  let nextArea;
  if (primary && (view.mode === 'next' || view.mode === 'airing')) {
    const slot = secondsToBeijingSlot(primary.airingAt);
    const episodeText = formatEpisode(primary.episode);
    const status = getAiringStatus(primary, nowMs);
    const isNext = view.mode === 'next';
    const countdownText = status.countdown ?? (isNext ? '00:00:00' : '00:00');
    const tag = isNext ? 'NEXT' : 'ON AIR';
    const minutesToStart = Math.max(1, Math.ceil(Math.max(0, primary.airingAt * 1000 - nowMs) / 60000));
    const ariaLabel = isNext
      ? `下一部：${primary.title}，${slot.label} ${slot.time} ${episodeText}，距开播约 ${minutesToStart} 分钟`
      : `正在播出：${primary.title}，${slot.label} ${slot.time} ${episodeText}`;

    nextArea = (
      <button
        type="button"
        className="hoso-next"
        aria-label={ariaLabel}
        onClick={(event: MouseEvent<HTMLButtonElement>) => onOpenDetail(primary, event.currentTarget)}
      >
        <span className="hoso-next-eyebrow ef-eyebrow" aria-hidden="true">
          <span>// </span>
          <span lang="en">{tag}</span>
        </span>
        <span className="hoso-next-body" aria-hidden="true">
          <span className="hoso-next-title">{primary.title}</span>
          <span className="hoso-next-meta ef-field">
            {slot.label} {slot.time} / {episodeText}
          </span>
        </span>
        <span className="countdown-block" aria-hidden="true">
          <span className="countdown-caption">{isNext ? '距开播' : '剩余'}</span>
          <span className="countdown-digits">{countdownText}</span>
        </span>
      </button>
    );
  } else {
    const sentence = view.mode === 'all-aired' ? '本周更新已全部播出。' : '本周没有记录到放送。';
    nextArea = <p className="hoso-board-fallback-text">{sentence}</p>;
  }

  return (
    <div className="hoso-board-wrap ef-in-power" style={{ '--i': 0 } as CSSProperties}>
      <section className="ef-panel hoso-board" aria-labelledby="today-board-title">
        <h2 className="hoso-sr-only" id="today-board-title">
          今日状态
        </h2>

        <div className="hoso-board-today">
          <div className="hoso-board-date">
            <span className="hoso-board-zh">{today.zh}</span>
            <time className="hoso-board-date-dot ef-field" dateTime={today.date}>
              {formatShortDate(today.date)}
            </time>
          </div>
          <div className="hoso-board-clock">
            <span className="hoso-board-clock-time">{formatClock(nowMs, true)}</span>
          </div>
        </div>

        <div className="hoso-board-next">{nextArea}</div>

        {progress.total > 0 ? (
          <div
            className="ef-progress hoso-board-progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={progress.total}
            aria-valuenow={progress.pastCount}
            aria-label={`本周已播 ${progress.pastCount} / ${progress.total} 次`}
            style={{ '--p': progress.ratio } as CSSProperties}
          >
            <span className="hoso-board-progress-text">
              <span className="hoso-board-progress-label ef-field">
                已播 {progress.pastCount} / {progress.total} 次
              </span>
              <span className="hoso-board-progress-readout ef-field" aria-hidden="true">
                {percentText}
              </span>
            </span>
            <i aria-hidden="true" />
          </div>
        ) : null}
      </section>
    </div>
  );
}
