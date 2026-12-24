import type { MouseEvent } from 'react';

import {
  formatEpisode,
  formatGenreList,
  formatScore,
  formatWeekdayDate,
} from '../../shared/format.js';
import { getAiringStatus } from '../lib/airing';
import { getThreeGenres } from '../lib/search';
import type { ScheduleItem } from '../types';
import { Cover } from './Cover';
import { FollowButton } from './FollowButton';

export interface ScheduleRowProps {
  item: ScheduleItem;
  nowMs: number;
  /** 列表首条可见行：封面 fetchpriority="high"。 */
  priority?: boolean;
  /** 当前作品是否已追，由列表按 mediaId 派生。 */
  following: boolean;
  onToggleFollow(mediaId: number): void;
  onOpen(item: ScheduleItem, trigger: HTMLButtonElement): void;
}

/**
 * 单条放送行：li > button.sched-row + 兄弟 FollowButton，整行一个详情停靠点，
 * .sched-row 内不嵌套任何按钮/链接。
 * - 可访问名 = aria-labelledby（中文标题 + 时间/话数节点）；描述 = 粗粒度状态句（不含秒）。
 * - 秒级倒计时只出现在 aria-hidden 的视觉块中，不进入名称与描述。
 * - .ef-in-come 与 --i（由 .sched-list 的 nth-child 规则给出，封顶 8）逐行亮起；
 *   nowMs 每秒变化只更新文本与样式变量，不重挂元素、不重播入场。
 */
export function ScheduleRow({
  item,
  nowMs,
  priority = false,
  following,
  onToggleFollow,
  onOpen,
}: ScheduleRowProps) {
  const status = getAiringStatus(item, nowMs);
  const titleId = `sched-title-${item.airingId}`;
  const metaId = `sched-meta-${item.airingId}`;
  const coarseId = `sched-status-${item.airingId}`;
  const native = item.titleNative && item.titleNative !== item.title ? item.titleNative : null;
  const genreText = formatGenreList(getThreeGenres(item.genres), 3);
  const metaParts = [
    formatWeekdayDate(item.weekday, item.date),
    genreText,
    formatScore(item.averageScore),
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
            <Cover
              cover={item.cover}
              title={item.title}
              width={44}
              height={62}
              decorative
              priority={priority}
            />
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
            <span className="sched-meta ef-field">
              {metaParts.map((part, index) => (
                <span className="sched-meta-part" key={part}>
                  <span>{part}</span>
                  {index < metaParts.length - 1 ? (
                    <span className="sched-meta-sep" aria-hidden="true">
                      {' │ '}
                    </span>
                  ) : null}
                </span>
              ))}
            </span>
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
