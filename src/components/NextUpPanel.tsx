import type { MouseEvent } from 'react';

import { formatEpisode } from '../../shared/format.js';
import { secondsToBeijingSlot } from '../../shared/time.js';
import { buildNextQueue, getAiringStatus } from '../lib/airing';
import type { ScheduleItem } from '../types';

export interface NextUpPanelProps {
  items: ScheduleItem[];
  nowMs: number;
  onOpenDetail(item: ScheduleItem, trigger: HTMLButtonElement): void;
}

/** 侧栏「接下来」：跳过今日状态带已展示的最近一部，紧接其后最多 5 条后续队列。 */
export function NextUpPanel({ items, nowMs, onOpenDetail }: NextUpPanelProps) {
  const { mode, queue } = buildNextQueue(items, nowMs, 5);
  const todayDate = secondsToBeijingSlot(Math.floor(nowMs / 1000)).date;

  return (
    <section id="next" className="hoso-next-panel" aria-labelledby="next-title">
      <div className="hoso-side-head">
        <div className="hoso-side-titles">
          <p className="ef-eyebrow hoso-side-eyebrow">
            <span aria-hidden="true">// </span>
            <span lang="en">NEXT UP</span>
          </p>
          <h2 id="next-title" className="hoso-side-h2">
            接下来
          </h2>
        </div>
      </div>

      {queue.length > 0 ? (
        <ul className="hoso-next-more">
          {queue.map((item) => {
            const slot = secondsToBeijingSlot(item.airingAt);
            const status = getAiringStatus(item, nowMs);
            const episodeText = formatEpisode(item.episode);
            const dayText = slot.date === todayDate ? '今天' : slot.label;
            let rowCountdown = '';
            if (status.kind === 'ended') {
              rowCountdown = '已播出';
            } else if (status.kind === 'airing') {
              rowCountdown = '正在播出';
            } else {
              const diffMs = Math.max(0, item.airingAt * 1000 - nowMs);
              const hours = Math.floor(diffMs / 3_600_000);
              rowCountdown =
                hours >= 1
                  ? `约 ${hours} 小时后`
                  : `${Math.max(1, Math.ceil(diffMs / 60_000))} 分钟后`;
            }
            const ariaLabel = `${item.title}，${dayText} ${slot.time} ${episodeText}，${status.ariaText}`;

            return (
              <li key={item.airingId}>
                <button
                  type="button"
                  className="next-row"
                  aria-label={ariaLabel}
                  onClick={(event: MouseEvent<HTMLButtonElement>) => onOpenDetail(item, event.currentTarget)}
                >
                  <span className="next-row-inner" aria-hidden="true">
                    <span className="next-row-when">
                      <time dateTime={new Date(item.airingAt * 1000).toISOString()}>{slot.time}</time>
                      <span className="next-row-day">{dayText}</span>
                    </span>
                    <span className="next-row-main">
                      <span className="next-row-title">{item.title}</span>
                      <span className="next-row-ep ef-field">{episodeText}</span>
                    </span>
                    <span className="next-row-count ef-field">{rowCountdown}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="hoso-side-sentence">
          {mode === 'all-aired' ? '本周更新已全部播出。' : mode === 'airing' ? '当前正在播出，暂无后续场次。' : '本周没有记录到放送。'}
        </p>
      )}
    </section>
  );
}
