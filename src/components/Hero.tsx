import { formatShortDate } from '../../shared/format.js';

export interface HeroProps {
  weekNumber: number;
  seasonLabel: string;
  weekStartDate: string;
  weekEndDate: string;
}

/** 紧凑刊头：WEEK 眉标 + 本周放送 h1 + 一行周范围与季度。 */
export function Hero({ weekNumber, seasonLabel, weekStartDate, weekEndDate }: HeroProps) {
  return (
    <section className="hoso-hero" aria-labelledby="hero-title">
      <p className="ef-eyebrow hoso-hero-eyebrow">
        <span aria-hidden="true">// </span>
        <span lang="en">WEEK {weekNumber}</span>
      </p>
      <h1 id="hero-title" className="hoso-hero-h1 ef-in-drive">
        本周放送
      </h1>
      <p className="hoso-hero-range ef-field">
        <time dateTime={weekStartDate}>{formatShortDate(weekStartDate)}</time>
        <span aria-hidden="true">—</span>
        <time dateTime={weekEndDate}>{formatShortDate(weekEndDate)}</time>
        {seasonLabel ? <span className="hoso-hero-season"> / {seasonLabel}</span> : null}
      </p>
    </section>
  );
}
