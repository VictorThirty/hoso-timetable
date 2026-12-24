import type { MouseEvent } from 'react';

import { formatGenreList, formatScore, formatShortDate } from '../../shared/format.js';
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

/** AniList 状态 → 中文状态；未知值或空值返回 ''（不直出英文、不写「未标注」）。 */
export function formatCatalogStatus(status: string | null | undefined): string {
  if (typeof status !== 'string') return '';
  const trimmed = status.trim();
  if (trimmed === '') return '';
  return CATALOG_STATUS_ZH[trimmed.toUpperCase()] ?? '';
}

/** 当季目录行：左列显示开播日期，右侧状态徽标 + 追番，不重复写「本周无排期」。 */
export function CatalogRow({ item, following, onToggleFollow, onOpen }: CatalogRowProps) {
  const titleId = `catalog-title-${item.mediaId}`;
  const metaId = `catalog-meta-${item.mediaId}`;
  const coarseId = `catalog-status-${item.mediaId}`;
  const native = item.titleNative && item.titleNative !== item.title ? item.titleNative : null;
  const statusText = formatCatalogStatus(item.status);
  const startShort = formatShortDate(item.startDate);
  const scoreText = item.averageScore !== null ? formatScore(item.averageScore) : '';
  const metaParts = [formatGenreList(item.genres, 2), scoreText].filter((part) => part !== '');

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
            {startShort && item.startDate ? (
              <>
                <time className="sched-start-date" dateTime={item.startDate}>
                  {startShort}
                </time>
                <span className="sched-episode">开播</span>
              </>
            ) : (
              <span className="sched-episode">开播日未定</span>
            )}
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
            <span className="sched-meta ef-field">{metaParts.join(' / ')}</span>
          </span>

          <span className="sched-side">
            {statusText ? (
              <span className={`ef-state${statusText === '已完结' ? ' is-draft' : ''}`}>{statusText}</span>
            ) : null}
            <span className="hoso-sr-only" id={coarseId}>
              {statusText ? `本周无排期，${statusText}` : '本周无排期'}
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
