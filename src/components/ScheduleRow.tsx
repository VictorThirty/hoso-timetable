import type { MouseEvent } from 'react';

import { formatEpisode, formatGenreList, formatScore, formatWeekdayDate } from '../../shared/format.js';
import { getAiringStatus } from '../lib/airing';
import type { ScheduleItem } from '../types';
import { Cover } from './Cover';
import { FollowButton } from './FollowButton';

export interface ScheduleRowProps {
  item: ScheduleItem;
  nowMs: number;
  /** 列表首条可见行：封面 fetchpriority="high"。 */
  priority?: boolean;
  /** 搜索模式跨日期展示时显示周X MM.DD；按日模式省略重复日期。 */
  searchMode?: boolean;
  following: boolean;
  onToggleFollow(mediaId: number): void;
  onOpen(item: ScheduleItem, trigger: HTMLButtonElement): void;
}

export function ScheduleRow({
  item,
  nowMs,
  priority = false,
  searchMode = false,
  following,
  onToggleFollow,
  onOpen,
}: ScheduleRowProps) {
  const status = getAiringStatus(item, nowMs);
  const titleId = `sched-title-${item.airingId}`;
  const metaId = `sched-meta-${item.airingId}`;
  const coarseId = `sched-status-${item.airingId}`;
  const native = item.titleNative && item.titleNative !== item.title ? item.titleNative : null;
  const scoreText = item.averageScore !== null ? formatScore(item.averageScore) : '';
  const metaParts = [
    ...(searchMode ? [formatWeekdayDate(item.weekday, item.date)] : []),
    formatGenreList(item.genres, 2),
    scoreText,
  ].filter((part) => part !== '');
  const iso = new Date(item.airingAt * 1000).toISOString();

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    onOpen(item, event.currentTarget);
  };

  return (
    <li className="sched-item">
      <button
        type="button"
        className="sched-row ef-in-come"
        aria-labelledby={`${titleId} ${metaId}`}
        aria-describedby={coarseId}
        onClick={handleClick}
      >
        <span className="sched-row-inner">
          <span className="sched-time" id={metaId}>
            <time dateTime={iso}>{item.time}</time>
            <span className="sched-episode">{formatEpisode(item.episode)}</span>
          </span>

          <span className="sched-cover">
            <Cover cover={item.cover} title={item.title} width={44} height={62} decorative priority={priority} />
          </span>

          <span className="sched-body">
            <span className="sched-title" id={titleId} title={item.title}>
              {item.title}
            </span>
            {native ? (
              <span className="sched-native" lang="ja">
                {native}
              </span>
            ) : null}
            <span className="sched-meta ef-field">{metaParts.join(' / ')}</span>
          </span>

          <span className="sched-side">
            {status.kind === 'upcoming' ? (
              <>
                <span className="sched-wait">距开播</span>
                <span className="sched-count" aria-hidden="true">
                  {status.countdown}
                </span>
              </>
            ) : null}
            {status.kind === 'soon' ? (
              <>
                <span className="ef-state is-alert">即将开始</span>
                <span className="sched-count" aria-hidden="true">
                  {status.countdown}
                </span>
              </>
            ) : null}
            {status.kind === 'airing' ? (
              <>
                <span className="ef-state is-alert">正在播出</span>
                <span className="sched-count" aria-hidden="true">
                  剩余 {status.countdown}
                </span>
              </>
            ) : null}
            {status.kind === 'ended' ? <span className="ef-state is-draft">已播出</span> : null}
            <span className="hoso-sr-only" id={coarseId}>
              {status.ariaText}
            </span>
          </span>
        </span>
      </button>
      <FollowButton
        mediaId={item.mediaId}
        title={item.title}
        following={following}
        onToggle={onToggleFollow}
        className="sched-follow-btn"
      />
    </li>
  );
}
