import type { MouseEvent } from 'react';

import { formatGenreList, formatScore } from '../../shared/format.js';
import { getThreeGenres } from '../lib/search';
import type { CatalogItem } from '../types';
import { Cover } from './Cover';
import { FollowButton } from './FollowButton';

export interface CatalogRowProps {
  item: CatalogItem;
  following: boolean;
  onToggleFollow(mediaId: number): void;
  onOpen(item: CatalogItem, trigger: HTMLButtonElement): void;
}

const CATALOG_STATUS_ZH: Record<string, string> = {
  FINISHED: '已完结',
  RELEASING: '连载中',
  NOT_YET_RELEASED: '未开播',
  CANCELLED: '已取消',
  HIATUS: '暂停',
};

/** AniList 原值 → 中文状态映射；其他值保留原值，空值回退「未标注」。 */
export function formatCatalogStatus(status: string | null | undefined): string {
  if (typeof status !== 'string') return '未标注';
  const trimmed = status.trim();
  if (trimmed === '') return '未标注';
  return CATALOG_STATUS_ZH[trimmed.toUpperCase()] ?? trimmed;
}

/**
 * 当季目录行：与 ScheduleRow 共用 .sched-item / .sched-row / FollowButton 的网格与切角语义。
 * - 时间列固定「本周无排期」，状态列按 AniList 原值映射；不调用 getAiringStatus，不构造播出时刻。
 * - 整行主按钮与行尾 FollowButton 并列，.sched-row 内不嵌套按钮；id 前缀与排期行错开避免冲突。
 */
export function CatalogRow({ item, following, onToggleFollow, onOpen }: CatalogRowProps) {
  const titleId = `catalog-title-${item.mediaId}`;
  const metaId = `catalog-meta-${item.mediaId}`;
  const coarseId = `catalog-status-${item.mediaId}`;
  const native = item.titleNative && item.titleNative !== item.title ? item.titleNative : null;
  const statusText = formatCatalogStatus(item.status);
  const metaParts = [formatGenreList(getThreeGenres(item.genres), 3), formatScore(item.averageScore)].filter(
    (part) => part !== '',
  );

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
          <span className="sched-time sched-time-catalog" id={metaId}>
            <span className="sched-no-air">本周无排期</span>
          </span>

          <span className="sched-cover">
            <Cover cover={item.cover} title={item.title} width={44} height={62} decorative />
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
            <span className={`ef-state${item.status === 'FINISHED' ? ' is-draft' : ''}`}>{statusText}</span>
            <span className="hoso-sr-only" id={coarseId}>
              本周无排期，{statusText}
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
