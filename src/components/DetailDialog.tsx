import { useCallback, useEffect, useRef, useState } from 'react';
import type { AnimationEvent, KeyboardEvent, MouseEvent, ReactNode, SyntheticEvent } from 'react';

import { descriptionSourceLabel } from '../../shared/descriptions.js';
import {
  buildDetailLinks,
  formatDateDot,
  formatDuration,
  formatEpisode,
  formatScore,
  formatTotalEpisodes,
} from '../../shared/format.js';
import { getAiringStatus } from '../lib/airing';
import type { CatalogItem, ScheduleItem, WeekDay } from '../types';
import { formatCatalogStatus } from './CatalogRow';
import { Cover } from './Cover';
import { FollowButton } from './FollowButton';

export interface DetailDialogProps {
  item: ScheduleItem | CatalogItem;
  weekDays: WeekDay[];
  nowMs: number;
  /** 当前作品是否已追，与首页/侧栏共享同一状态。 */
  following: boolean;
  onToggleFollow(mediaId: number): void;
  /** 退出动画播完（或 reduce 下立即）后由控制器清除 detail 并回焦触发元素。 */
  onRequestClose(): void;
}

const SEASON_ZH: Record<string, string> = {
  WINTER: '冬',
  SPRING: '春',
  SUMMER: '夏',
  FALL: '秋',
};

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** 仅接受带明确主机的 http(s) URL；无主机（如 https:///path）或非法 URL 一律拒绝。 */
function safeSourceUrl(raw: string): string | null {
  if (!/^https?:\/\/[^\s/]\S*$/i.test(raw)) return null;
  try {
    const parsed = new URL(raw);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) return null;
    return raw;
  } catch {
    return null;
  }
}

interface DetailField {
  label: string;
  value: ReactNode;
}

/**
 * 详情弹窗（原生 `<dialog>` + showModal，设计 §5.4/§5.6）：
 * - 外壳 `.ef-dialog.detail-dialog` 内 `.ef-panel.cut-br`；`overflow:hidden` + `90dvh`，关闭按钮固定在滚动区外；
 * - 头部 `// ANIME FILE / #{mediaId}` + 44×44 关闭按钮（aria-label="关闭详情"）；初始焦点落在关闭按钮；
 * - 打开时锁 body 滚动；Esc / 遮罩（event.target === dialog）/ 关闭按钮均播放退出动画后再 `dialog.close()`；
 * - 外链统一 `target="_blank" rel="noopener noreferrer"`，URL 只来自 buildDetailLinks（仅 http/https）。
 */
export function DetailDialog({
  item,
  weekDays,
  nowMs,
  following,
  onToggleFollow,
  onRequestClose,
}: DetailDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const closingRef = useRef(false);
  const finishedRef = useRef(false);
  const fallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [closing, setClosing] = useState(false);

  const finishClose = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    if (fallbackTimerRef.current !== null) {
      clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
    const dialog = dialogRef.current;
    if (dialog && dialog.open) dialog.close();
    onRequestClose();
  }, [onRequestClose]);

  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (prefersReducedMotion()) {
      finishClose();
      return;
    }
    setClosing(true);
    // 动画结束由 animationend 触发；这里兜底（动画被系统或浏览器跳过时仍会关闭）。
    fallbackTimerRef.current = setTimeout(finishClose, 240);
  }, [finishClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (!dialog.open) dialog.showModal();
    closeBtnRef.current?.focus();
    return () => {
      if (fallbackTimerRef.current !== null) {
        clearTimeout(fallbackTimerRef.current);
        fallbackTimerRef.current = null;
      }
      document.body.style.overflow = previousOverflow;
      if (dialog.open) dialog.close();
    };
  }, []);

  const handleCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    // 拦截原生 Esc 立刻关闭：先播退出动画，动画结束再 close 并回焦。
    event.preventDefault();
    requestClose();
  };

  const handleBackdropClick = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target === dialogRef.current) requestClose();
  };

  // 显式把 Tab 循环锁在模态内（部分浏览器在模态 dialog 末尾会跳去浏览器 UI）。
  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'Tab') return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => el.getClientRects().length > 0);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (event.shiftKey) {
      if (active === first || !active || !dialog.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !active || !dialog.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  };

  const handlePanelAnimationEnd = (event: AnimationEvent<HTMLDivElement>) => {
    if (!closingRef.current) return;
    if (event.target !== panelRef.current) return;
    if (event.animationName !== 'hoso-dialog-shut') return;
    finishClose();
  };

  // 目录条目没有任何排期字段：绝不调用 getAiringStatus，也不构造伪造播出时刻。
  let statusLabel = '';
  let statusClass = '';
  let broadcastField: ReactNode = '本周无排期';
  if ('airingAt' in item && typeof item.airingAt === 'number') {
    const status = getAiringStatus(item, nowMs);
    statusLabel = status.label;
    statusClass =
      status.kind === 'soon' || status.kind === 'airing'
        ? ' is-alert'
        : status.kind === 'ended'
          ? ' is-draft'
          : '';
    const weekdayZh = weekDays.find((entry) => entry.weekday === item.weekday)?.zh ?? '';
    const broadcastPrimary = [formatDateDot(item.date), weekdayZh, item.time].filter(Boolean).join(' ');
    const broadcastIso = new Date(item.airingAt * 1000).toISOString();
    broadcastField = (
      <>
        <time dateTime={broadcastIso}>{broadcastPrimary}</time>
        <span className="detail-field-sep"> / </span>
        <span className="detail-episode">{formatEpisode(item.episode)}</span>
      </>
    );
  } else {
    statusLabel = formatCatalogStatus(item.status);
    statusClass = statusLabel === '已完结' ? ' is-draft' : '';
  }

  const nativeTitle = item.titleNative && item.titleNative !== item.title ? item.titleNative : null;
  const romajiTitle =
    item.titleRomaji && item.titleRomaji !== item.title && item.titleRomaji !== nativeTitle
      ? item.titleRomaji
      : null;

  const seasonText = item.premiereSeason
    ? `${item.premiereYear ? `${item.premiereYear} ` : ''}${SEASON_ZH[item.premiereSeason] ?? item.premiereSeason}`
    : '未标注';
  const startDateText = formatDateDot(item.startDate) || '未标注';
  const genreText = item.genres.length > 0 ? item.genres.join(' / ') : '未标注';
  const studioText = item.studios.length > 0 ? item.studios.join(' / ') : '未标注';
  const descriptionZh = typeof item.descriptionZh === 'string' ? item.descriptionZh.trim() : '';
  const descriptionEn = typeof item.description === 'string' ? item.description.trim() : '';
  const descriptionText = descriptionZh || descriptionEn || '暂无简介。';
  const hasEnglishOriginal = descriptionZh !== '' && descriptionEn !== '';
  const showMissingZh = descriptionZh === '' && descriptionEn !== '';
  const sourceLabel = descriptionZh ? descriptionSourceLabel(item.descriptionSource) : '';
  const sourceUrlRaw = typeof item.descriptionSourceUrl === 'string' ? item.descriptionSourceUrl.trim() : '';
  const sourceUrl = safeSourceUrl(sourceUrlRaw);
  const aliases = Array.isArray(item.aliases) ? item.aliases.filter((alias) => alias.trim() !== '') : [];

  const fields: DetailField[] = [
    {
      label: '本周播出时间',
      value: broadcastField,
    },
    {
      label: '状态',
      value: <span className={`ef-state${statusClass}`}>{statusLabel}</span>,
    },
    { label: '评分', value: formatScore(item.averageScore) },
    { label: '总话数', value: formatTotalEpisodes(item.episodes) },
    { label: '单集时长', value: formatDuration(item.duration) },
    { label: '类型', value: genreText },
    { label: '制作公司', value: studioText },
    { label: '开播季', value: seasonText },
    { label: '开播日', value: startDateText },
  ];

  const links = buildDetailLinks(item);
  const dialogClass = `ef-dialog hoso-dialog detail-dialog${closing ? ' is-closing' : ''}`;

  return (
    <dialog
      ref={dialogRef}
      className={dialogClass}
      aria-labelledby="detail-title"
      onCancel={handleCancel}
      onClick={handleBackdropClick}
      onKeyDown={handleKeyDown}
    >
      <div ref={panelRef} className="ef-panel cut-br detail-panel" onAnimationEnd={handlePanelAnimationEnd}>
        <div className="detail-head">
          <p className="ef-eyebrow detail-eyebrow">
            <span aria-hidden="true">// </span>
            <span lang="en">ANIME FILE</span>
            <span aria-hidden="true"> / </span>
            <span>#{item.mediaId}</span>
          </p>
          <button
            ref={closeBtnRef}
            type="button"
            className="ef-btn small detail-close"
            aria-label="关闭详情"
            onClick={requestClose}
          >
            关闭
          </button>
        </div>

        <div className="detail-scroll">
          <div className="detail-cover">
            <Cover cover={item.cover} title={item.title} width="detail" height="detail" decorative={false} />
          </div>

          <div className="detail-heading">
            <h2 id="detail-title" className="detail-title">
              {item.title}
            </h2>
            {nativeTitle ? (
              <p className="detail-native" lang="ja">
                {nativeTitle}
              </p>
            ) : null}
            {romajiTitle ? (
              <p className="detail-romaji" lang="en">
                {romajiTitle}
              </p>
            ) : null}
            <div className="ef-tri detail-tri" aria-hidden="true">
              <i />
              <i />
              <i />
            </div>
          </div>

          <dl className="detail-fields">
            {fields.map((field) => (
              <div className="detail-field" key={field.label}>
                <dt>{field.label}</dt>
                <dd>{field.value}</dd>
              </div>
            ))}
          </dl>

          {aliases.length > 0 ? (
            <p className="detail-aliases">
              <span className="detail-inline-label">别名</span>
              <span className="detail-aliases-text"> {aliases.join(' / ')}</span>
            </p>
          ) : null}

          <div className="detail-desc">
            <p className="detail-inline-label">简介</p>
            {showMissingZh ? <p className="detail-desc-note">暂无中文简介</p> : null}
            <p className="detail-desc-text">{descriptionText}</p>
            {hasEnglishOriginal ? (
              <details className="detail-desc-original">
                <summary className="detail-desc-original-summary">查看英文原文</summary>
                <p className="detail-desc-original-text" lang="en">
                  {descriptionEn}
                </p>
              </details>
            ) : null}
            {descriptionZh && sourceLabel ? (
              <p className="detail-desc-source">
                简介来源：
                {sourceUrl ? (
                  <a
                    className="detail-desc-source-link"
                    href={sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {sourceLabel}
                  </a>
                ) : (
                  sourceLabel
                )}
              </p>
            ) : null}
          </div>

          <div className="ef-actions detail-actions">
            <FollowButton
              mediaId={item.mediaId}
              title={item.title}
              following={following}
              onToggle={onToggleFollow}
              className="detail-follow-btn"
            />
            {links.anilist ? (
              <a
                className="ef-btn go detail-link"
                href={links.anilist}
                target="_blank"
                rel="noopener noreferrer"
              >
                在 AniList 查看
              </a>
            ) : null}
            {links.bangumi ? (
              <a className="ef-btn detail-link" href={links.bangumi} target="_blank" rel="noopener noreferrer">
                {links.bangumiIsSearch ? 'Bangumi 搜索' : 'Bangumi 条目'}
              </a>
            ) : null}
            {links.official ? (
              <a className="ef-btn detail-link" href={links.official} target="_blank" rel="noopener noreferrer">
                官方网站
              </a>
            ) : null}
            <button type="button" className="ef-btn detail-close-btn" onClick={requestClose}>
              关闭
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
