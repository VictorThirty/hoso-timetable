import type { MouseEvent } from 'react';

import { buildFollowView } from '../../shared/follows.js';
import { formatEpisode, formatWeekdayDate } from '../../shared/format.js';
import { secondsToBeijingSlot } from '../../shared/time.js';
import type { CatalogItem, ScheduleItem } from '../types';
import { FollowButton } from './FollowButton';

export interface FollowPanelProps {
  items: ScheduleItem[];
  catalog: CatalogItem[];
  followedIds: ReadonlySet<number>;
  nowMs: number;
  onOpenDetail(item: ScheduleItem | CatalogItem, trigger: HTMLButtonElement): void;
  onToggleFollow(mediaId: number): void;
}

/** 北京时间最近未播：MM.DD 周X HH:mm / 第 N 话。 */
function formatNextBroadcast(item: ScheduleItem): string {
  const slot = secondsToBeijingSlot(item.airingAt);
  const [weekday, shortDate] = formatWeekdayDate(slot.weekday, slot.date).split(' ');
  return `${shortDate} ${weekday} ${slot.time} / ${formatEpisode(item.episode)}`;
}

/**
 * 侧栏「我的追番」（#follows）：眉标 // FOLLOWING + 标题 + 真实「已追 N 部」。
 * - 视图由 buildFollowView 派生：按 mediaId 去重，取最早未播，无待播排末尾。
 * - 标题优先取本周 items，缺失时由 catalog 补齐并显示「本周无待播」；两者都无时回退「作品 #<mediaId>」。
 * - 有 nextItem 或 catalogItem 的行是整块可点详情按钮，与行尾 FollowButton 并列不嵌套；
 *   两者皆无时退化为静态文本，仍保留可用的取消追番按钮。
 */
export function FollowPanel({
  items,
  catalog,
  followedIds,
  nowMs,
  onOpenDetail,
  onToggleFollow,
}: FollowPanelProps) {
  const view = buildFollowView(items, [...followedIds], nowMs, catalog);

  return (
    <section id="follows" className="hoso-follow-panel" aria-labelledby="follows-title">
      <div className="hoso-side-head">
        <div className="hoso-side-titles">
          <p className="ef-eyebrow hoso-side-eyebrow">
            <span aria-hidden="true">// </span>
            <span lang="en">FOLLOWING</span>
          </p>
          <h2 id="follows-title" className="hoso-side-h2">
            我的追番
          </h2>
        </div>
        <p className="hoso-side-count ef-field">已追 {view.length} 部</p>
      </div>
      {view.length === 0 ? (
        <p className="hoso-side-sentence hoso-follow-empty">
          还没有追番，点击放送行右侧「追番」即可加入
        </p>
      ) : (
        <ul className="hoso-follow-list">
          {view.map(({ mediaId, title, nextItem, catalogItem }) => {
            const displayTitle = title || `作品 #${mediaId}`;
            const detailItem = nextItem ?? catalogItem ?? null;
            const whenText = nextItem ? formatNextBroadcast(nextItem) : '本周无待播';
            const content = (
              <>
                <span className="hoso-follow-title" title={displayTitle}>
                  {displayTitle}
                </span>
                <span className="hoso-follow-meta ef-field">{whenText}</span>
              </>
            );

            return (
              <li key={mediaId}>
                {detailItem ? (
                  <button
                    type="button"
                    className="hoso-follow-open"
                    aria-label={`查看详情：${displayTitle}，${whenText}`}
                    onClick={(event: MouseEvent<HTMLButtonElement>) =>
                      onOpenDetail(detailItem, event.currentTarget)
                    }
                  >
                    {content}
                  </button>
                ) : (
                  <span className="hoso-follow-open is-static">{content}</span>
                )}
                <FollowButton
                  mediaId={mediaId}
                  title={displayTitle}
                  following
                  onToggle={onToggleFollow}
                  className="hoso-follow-cancel"
                />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
