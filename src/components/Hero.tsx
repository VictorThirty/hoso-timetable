import type { CSSProperties } from 'react';

import { formatShortDate } from '../../shared/format.js';
import type { BoardProgress } from '../lib/airing';
import type { ScheduleItem, WeekDay } from '../types';

export interface HeroProps {
  weekNumber: number;
  seasonLabelEn: string;
  weekStartDate: string;
  weekEndDate: string;
  seasonTotal: number;
  weekTotal: number;
  items: ScheduleItem[];
  weekDays: WeekDay[];
  progress: BoardProgress;
}

/**
 * 首屏文案区：// WEEK n / SEASON、实心“本周放送”与空心 THIS WEEK 两行独立字标（正常流兄弟，
 * 不压叠）、两行导语（唯一 .ef-marker 04:00）、主按钮与真实字段行。
 * 入场只由 App 在首次 ready 挂载时播放：h1 与空心字用 kit 的 .ef-in-drive（空心晚 140ms），
 * 字段行用 .ef-in-power（第 2 组，--i:1）。
 */
export function Hero({
  weekNumber,
  seasonLabelEn,
  weekStartDate,
  weekEndDate,
  seasonTotal,
  weekTotal,
  items,
  weekDays,
  progress,
}: HeroProps) {
  const startShort = formatShortDate(weekStartDate);
  const endShort = formatShortDate(weekEndDate);
  const rangeLabel = `${startShort}—${endShort}`;

  // 峰值日由真实排期按 weekday 派生；已播进度由 App 的 getBoardProgress 单一来源传入。
  const perDay = [0, 0, 0, 0, 0, 0, 0];
  for (const item of items) {
    if (item.weekday >= 1 && item.weekday <= 7) perDay[item.weekday - 1] += 1;
  }
  const peakCount = Math.max(...perDay);
  const peakDay = peakCount > 0 ? (weekDays[perDay.indexOf(peakCount)] ?? null) : null;

  return (
    <section className="hoso-hero" aria-labelledby="hero-title">
      <p className="ef-eyebrow hoso-hero-eyebrow">
        <span aria-hidden="true">// </span>
        <span lang="en">WEEK {weekNumber}</span>
        <span aria-hidden="true"> / </span>
        <span lang="en">{seasonLabelEn}</span>
      </p>

      <div className="hoso-hero-title">
        <h1 id="hero-title" className="hoso-hero-h1 ef-in-drive">
          本周放送
        </h1>
        <span
          className="hoso-hero-hollow ef-in-drive"
          aria-hidden="true"
          lang="en"
          style={{ animationDelay: '140ms' }}
        >
          THIS WEEK
        </span>
      </div>

      <p className="hoso-lede">
        <span className="hoso-lede-line">当季新番与仍在连载的跨季作品，按北京时间排进这一周。</span>
        <span className="hoso-lede-line">
          每天 <span className="ef-marker">04:00</span> 自动刷新。
        </span>
      </p>

      <p className="hoso-hero-actions">
        <a className="ef-btn go hoso-hero-cta" href="#schedule">
          查看本周放送
        </a>
      </p>

      <ul
        className="ef-facts ef-field hoso-hero-facts ef-in-power"
        aria-label={`本周 ${rangeLabel}，当季开播 ${seasonTotal} 部，本周 ${weekTotal} 条更新，峰值 ${peakDay ? `${peakDay.zh} ${peakCount} 条` : '无'}，已播 ${progress.pastCount} / ${progress.total} 条，北京时间 UTC+8`}
        style={{ '--i': 1 } as CSSProperties}
      >
        <li>
          <time dateTime={weekStartDate}>{startShort}</time>—<time dateTime={weekEndDate}>{endShort}</time>
        </li>
        <li>当季开播 {seasonTotal} 部</li>
        <li>本周 {weekTotal} 条更新</li>
        {peakDay ? (
          <li>
            本周峰值：{peakDay.zh}（<span className="hoso-fact-num">{peakCount}</span> 条）
          </li>
        ) : null}
        {progress.total > 0 ? (
          <li>
            已播 <span className="hoso-fact-num">{`${progress.pastCount} / ${progress.total}`}</span> 条
          </li>
        ) : null}
        <li>
          北京时间 <span lang="en">UTC+8</span>
        </li>
      </ul>
    </section>
  );
}
