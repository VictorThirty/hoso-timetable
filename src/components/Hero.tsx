import type { CSSProperties } from 'react';

import { formatShortDate } from '../../shared/format.js';

export interface HeroProps {
  weekNumber: number;
  seasonLabelEn: string;
  weekStartDate: string;
  weekEndDate: string;
  seasonTotal: number;
  weekTotal: number;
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
}: HeroProps) {
  const startShort = formatShortDate(weekStartDate);
  const endShort = formatShortDate(weekEndDate);
  const rangeLabel = `${startShort}—${endShort}`;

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
        aria-label={`本周 ${rangeLabel}，当季开播 ${seasonTotal} 部，本周 ${weekTotal} 条更新，北京时间 UTC+8`}
        style={{ '--i': 1 } as CSSProperties}
      >
        <li>
          <time dateTime={weekStartDate}>{startShort}</time>—<time dateTime={weekEndDate}>{endShort}</time>
        </li>
        <li>当季开播 {seasonTotal} 部</li>
        <li>本周 {weekTotal} 条更新</li>
        <li>
          北京时间 <span lang="en">UTC+8</span>
        </li>
      </ul>
    </section>
  );
}
