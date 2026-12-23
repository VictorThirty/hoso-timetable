import type { CSSProperties } from 'react';

import { getWeekInfo } from '../../shared/time.js';
import type { WeekDay, Weekday } from '../types';

export interface WeekRailProps {
  weekDays: WeekDay[];
  dayCounts: number[];
  selectedDay: Weekday;
  todayWeekday: Weekday;
  onSelectDay(day: Weekday): void;
}

/** 柱高 = max(当日条数 / 当日最大条数, 8%)（有条目时），0 条为 0%。 */
function barHeight(count: number, maxCount: number): string {
  if (count <= 0 || maxCount <= 0) return '0%';
  return `${Math.max((count / maxCount) * 100, 8)}%`;
}

/**
 * 七日轨（七天放送）：7 个 button[aria-pressed] 放在 role="group" 里，同时充当切日导航。
 * - aria-label 含完整信息（周X MM.DD，N 条更新，今天）；内部内容 aria-hidden 避免重复播报；
 * - 选中列墨底反白；今天未选中列顶部 3px trace 线；右下 10px 切角由 clip-path 切出；
 * - 切换日只调用 onSelectDay，不做任何 scrollIntoView。
 */
export function WeekRail({
  weekDays,
  dayCounts,
  selectedDay,
  todayWeekday,
  onSelectDay,
}: WeekRailProps) {
  const maxCount = dayCounts.reduce((max, count) => (count > max ? count : max), 0);
  const firstDate = weekDays[0]?.date;
  const weekNumber =
    firstDate !== undefined
      ? getWeekInfo(Date.parse(`${firstDate}T12:00:00+08:00`)).weekNumber
      : null;

  return (
    <section
      className="hoso-rail hoso-wrap ef-in-power"
      aria-labelledby="rail-title"
      style={{ '--i': 2 } as CSSProperties}
    >
      <div id="rail" className="hoso-rail-head">
        <div className="hoso-rail-titles">
          <p className="ef-eyebrow hoso-rail-eyebrow">
            <span aria-hidden="true">// </span>
            {weekNumber !== null ? <span lang="en">WEEK {weekNumber}</span> : null}
          </p>
          <h2 id="rail-title" className="hoso-rail-h2">
            七天放送
          </h2>
        </div>
        <p className="hoso-rail-hint">
          <span className="hoso-rail-hint-full">柱高 = 当日更新条数 / 点击切换日期（北京时间）</span>
          <span className="hoso-rail-hint-short">点击切换日期</span>
        </p>
      </div>

      <div className="hoso-rail-days" role="group" aria-label="按星期筛选">
        {weekDays.map((day, index) => {
          const count = dayCounts[index] ?? 0;
          const isToday = day.weekday === todayWeekday;
          const isSelected = day.weekday === selectedDay;
          const label = `${day.zh} ${day.label}，${count} 条更新${isToday ? '，今天' : ''}`;
          const digits = count >= 100 ? '3' : '2';

          return (
            <button
              key={day.weekday}
              type="button"
              className={`hoso-rail-day${isSelected ? ' is-selected' : ''}${isToday ? ' is-today' : ''}`}
              aria-pressed={isSelected}
              aria-label={label}
              data-digits={digits}
              style={{ '--bar': barHeight(count, maxCount) } as CSSProperties}
              onClick={() => onSelectDay(day.weekday)}
            >
              <span className="hoso-rail-day-inner" aria-hidden="true">
                <span className="hoso-rail-top">
                  <span className="hoso-rail-en ef-eyebrow" lang="en">
                    {day.en}
                  </span>
                  <span className="hoso-rail-short">{day.short}</span>
                  {isToday ? <span className="hoso-rail-today">今日</span> : null}
                  {isToday ? <span className="hoso-rail-today-short">今</span> : null}
                </span>
                <span className="hoso-rail-dateline">
                  <span className="hoso-rail-no" lang="en">
                    No.0{day.weekday}
                  </span>
                  <span className="hoso-rail-date ef-field">{day.label}</span>
                </span>
                <span className="hoso-rail-bar-area">
                  <span className="hoso-rail-bar" />
                </span>
                <span className="hoso-rail-count">
                  <span className="hoso-rail-num">{count}</span>
                  <span className="hoso-rail-unit"> 条</span>
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
