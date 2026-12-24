import type { CSSProperties } from 'react';

import type { WeekDay, Weekday } from '../types';

export interface WeekRailProps {
  weekDays: WeekDay[];
  dayCounts: number[];
  selectedDay: Weekday;
  todayWeekday: Weekday;
  onSelectDay(day: Weekday): void;
}

function barHeight(count: number, maxCount: number): string {
  if (count <= 0 || maxCount <= 0) return '0%';
  return `${Math.max((count / maxCount) * 100, 8)}%`;
}

/** 七日轨：7 个切日按钮，英文缩写 + 日期 + 细柱 + 次数，选中态高亮。 */
export function WeekRail({ weekDays, dayCounts, selectedDay, todayWeekday, onSelectDay }: WeekRailProps) {
  const maxCount = dayCounts.reduce((max, count) => (count > max ? count : max), 0);

  return (
    <section
      className="hoso-rail hoso-wrap ef-in-power"
      aria-labelledby="rail-title"
      style={{ '--i': 2 } as CSSProperties}
    >
      <h2 id="rail-title" className="hoso-sr-only">
        按星期筛选
      </h2>

      <div className="hoso-rail-days" role="group" aria-label="按星期筛选">
        {weekDays.map((day, index) => {
          const count = dayCounts[index] ?? 0;
          const isToday = day.weekday === todayWeekday;
          const isSelected = day.weekday === selectedDay;
          const label = `${day.zh} ${day.label}，${count} 次更新${isToday ? '，今天' : ''}`;

          return (
            <button
              key={day.weekday}
              type="button"
              className={`hoso-rail-day${isSelected ? ' is-selected' : ''}${isToday ? ' is-today' : ''}`}
              aria-pressed={isSelected}
              aria-label={label}
              style={{ '--bar': barHeight(count, maxCount) } as CSSProperties}
              onClick={() => onSelectDay(day.weekday)}
            >
              <span className="hoso-rail-day-inner" aria-hidden="true">
                <span className="hoso-rail-top">
                  <span className="hoso-rail-en ef-eyebrow" lang="en">
                    {day.en}
                  </span>
                  {isToday ? <span className="hoso-rail-today">今日</span> : null}
                </span>
                <span className="hoso-rail-date ef-field">{day.label}</span>
                <span className="hoso-rail-bar-area">
                  <span className="hoso-rail-bar" />
                </span>
                <span className="hoso-rail-count">
                  <span className="hoso-rail-num">{count}</span>
                  <span className="hoso-rail-unit"> 次</span>
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
