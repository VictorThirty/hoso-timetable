import type { MouseEvent } from 'react';

import { formatEpisode } from '../../shared/format.js';
import { secondsToBeijingSlot } from '../../shared/time.js';
import { buildNextUpView, getAiringStatus } from '../lib/airing';
import type { ScheduleItem } from '../types';

export interface NextUpPanelProps {
  items: ScheduleItem[];
  nowMs: number;
  /**
   * 看板同时渲染了下一部（next 或带主条目的 airing）：侧栏卡片改用墨底纸字 + 黄线倒计时，
   * 保证 1440 首屏只有看板那一处大实心黄块。
   */
  boardShowsNext: boolean;
  onOpenDetail(item: ScheduleItem, trigger: HTMLButtonElement): void;
}

/**
 * 侧栏“接下来播出”（#next）：眉标 // NEXT UP + 标题 + 真实“待播 N 条”。
 * - 与看板共用 buildNextUpView：下一部卡片 + 后续最多 4 条（共 5 条）；无未来时列正在播出（≤2）
 *   或完整回退句“本周更新已全部播出。”/“本周没有记录到放送。”。
 * - 卡片与后续行都是整块可点按钮，秒级倒计时不出现在可访问名里。
 */
export function NextUpPanel({ items, nowMs, boardShowsNext, onOpenDetail }: NextUpPanelProps) {
  const view = buildNextUpView(items, nowMs);
  const primary = view.primary;
  const hasPrimary = primary !== null && (view.mode === 'next' || view.mode === 'airing');

  let body;

  if (hasPrimary && primary) {
    const slot = secondsToBeijingSlot(primary.airingAt);
    const status = getAiringStatus(primary, nowMs);
    const episodeText = formatEpisode(primary.episode);
    const isNext = view.mode === 'next';
    const minutes = Math.max(1, Math.ceil((primary.airingAt * 1000 - nowMs) / 60000));
    const caption = isNext ? '距开播' : '剩余';
    const countdownText = status.countdown ?? (isNext ? '00:00:00' : '00:00');
    const label = isNext ? '下一部' : '正在播出';
    // 可访问名不含每秒变化的秒数：下一部只给“约多少分钟”，正在播出只给时间/话数。
    const ariaLabel = isNext
      ? `下一部：${primary.title}，${slot.label} ${slot.time} ${episodeText}，距开播约 ${minutes} 分钟`
      : `正在播出：${primary.title}，${slot.label} ${slot.time} ${episodeText}`;

    body = (
      <>
        <button
          type="button"
          className={`hoso-next-card${boardShowsNext ? ' is-ink-countdown' : ''}`}
          aria-label={ariaLabel}
          onClick={(event: MouseEvent<HTMLButtonElement>) => onOpenDetail(primary, event.currentTarget)}
        >
          <span className="hoso-next-card-top">
            <span className="hoso-next-card-label">{label}</span>
            <span className="hoso-next-card-meta ef-field">
              {slot.label} / {slot.time} / {episodeText}
            </span>
          </span>
          <span className="hoso-next-card-title">{primary.title}</span>
          <span className="hoso-next-card-foot">
            <span className="countdown-block" aria-hidden="true">
              <span className="countdown-caption">{caption}</span>
              <span className="countdown-digits">{countdownText}</span>
            </span>
          </span>
        </button>

        {view.more.length > 0 ? (
          <ul className="hoso-next-more">
            {view.more.map((item) => {
              const rowSlot = secondsToBeijingSlot(item.airingAt);
              const rowStatus = getAiringStatus(item, nowMs);
              const rowEpisode = formatEpisode(item.episode);
              const rowMinutes = Math.max(1, Math.ceil((item.airingAt * 1000 - nowMs) / 60000));
              const rowCountdown = rowStatus.countdown ?? (isNext ? '00:00:00' : '00:00');
              const rowName = isNext
                ? `${item.title}，${rowSlot.label} ${rowSlot.time} ${rowEpisode}，距开播约 ${rowMinutes} 分钟`
                : `正在播出：${item.title}，${rowSlot.label} ${rowSlot.time} ${rowEpisode}`;
              return (
                <li key={`${item.airingId}`}>
                  <button
                    type="button"
                    className="next-row"
                    aria-label={rowName}
                    onClick={(event: MouseEvent<HTMLButtonElement>) => onOpenDetail(item, event.currentTarget)}
                  >
                    <span className="next-row-inner">
                      <span className="next-row-when">
                        <time dateTime={new Date(item.airingAt * 1000).toISOString()}>{rowSlot.time}</time>
                        <span className="next-row-day">{rowSlot.label}</span>
                      </span>
                      <span className="next-row-title">{item.title}</span>
                      <span className="next-row-count" aria-hidden="true">
                        {isNext ? rowCountdown : `剩余 ${rowCountdown}`}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
      </>
    );
  } else {
    const sentence = view.mode === 'all-aired' ? '本周更新已全部播出。' : '本周没有记录到放送。';
    body = <p className="hoso-side-sentence">{sentence}</p>;
  }

  return (
    <section id="next" className="hoso-next-panel" aria-labelledby="next-title">
      <div className="hoso-side-head">
        <div className="hoso-side-titles">
          <p className="ef-eyebrow hoso-side-eyebrow">
            <span aria-hidden="true">// </span>
            <span lang="en">NEXT UP</span>
          </p>
          <h2 id="next-title" className="hoso-side-h2">
            接下来播出
          </h2>
        </div>
        <p className="hoso-side-count ef-field">待播 {view.futureCount} 条</p>
      </div>
      {body}
    </section>
  );
}
