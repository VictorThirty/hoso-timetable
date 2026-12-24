import { formatDateDot } from '../../shared/format.js';
import type { CatalogItem, ScheduleItem, WeekDay, Weekday } from '../types';
import { CatalogRow } from './CatalogRow';
import { GenreFilter } from './GenreFilter';
import { ScheduleRow } from './ScheduleRow';
import { SearchBox } from './SearchBox';

export interface ScheduleSectionProps {
  /** 全周条目（类型候选来自它）。 */
  items: ScheduleItem[];
  /** 当前可见结果（baseScope 再按类型过滤）。 */
  displayed: ScheduleItem[];
  /** 搜索命中集或所选日期的条目（类型计数只看它）。 */
  baseScope: ScheduleItem[];
  /** 搜索模式下当季目录中本周无排期的命中条目（已按类型过滤）。 */
  catalogDisplayed: CatalogItem[];
  weekDays: WeekDay[];
  day: Weekday;
  todayWeekday: Weekday;
  nowMs: number;
  query: string;
  submittedQuery: string;
  genre: string;
  expanded: boolean;
  searchMode: boolean;
  onQueryInput(raw: string): void;
  onQuerySubmit(raw: string): void;
  onClearSearch(): void;
  onSelectGenre(label: string): void;
  onToggleExpanded(): void;
  /** 已追作品 mediaId 集合，逐行派生 following 状态。 */
  followedIds: ReadonlySet<number>;
  onToggleFollow(mediaId: number): void;
  onOpenDetail(item: ScheduleItem | CatalogItem, trigger: HTMLButtonElement): void;
}

/**
 * 放送列表区（#schedule）：区块标题 + 搜索 + 类型筛选 + 表头 + 列表。
 * - 有结果：表头与 <ul class="sched-list"> 同时存在；无结果时两者同时隐藏（空态由 Task 10 提供）。
 * - scopeKey 变化（切日/搜索提交/类型）时行 key 变化 → 整批以 .ef-in-come 逐行亮起；
 *   nowMs 每秒变化不改变 key，不重播入场。
 */
export function ScheduleSection({
  items,
  displayed,
  baseScope,
  catalogDisplayed,
  weekDays,
  day,
  nowMs,
  query,
  submittedQuery,
  genre,
  expanded,
  searchMode,
  onQueryInput,
  onQuerySubmit,
  onClearSearch,
  onSelectGenre,
  onToggleExpanded,
  followedIds,
  onToggleFollow,
  onOpenDetail,
}: ScheduleSectionProps) {
  const selected = weekDays.find((entry) => entry.weekday === day) ?? weekDays[0] ?? null;
  const heading = searchMode ? '搜索结果' : selected ? `${selected.zh}更新` : '放送列表';
  const subText = searchMode
    ? '搜索范围为当季作品目录；点击任意日期退出搜索'
    : '均为北京时间 / 点击任意一行查看详情';
  const scopeKey = `${searchMode ? `q:${submittedQuery}` : `d:${day}`}|g:${genre}`;
  const hasRows = displayed.length > 0;

  return (
    <section id="schedule" className="hoso-schedule" aria-labelledby="schedule-title">
      <div className="hoso-sched-head">
        <div className="hoso-sched-titles">
          <p className="ef-eyebrow hoso-sched-eyebrow">
            <span aria-hidden="true">// </span>
            {searchMode ? (
              <>
                <span lang="en">SEARCH</span>
                <span aria-hidden="true"> / </span>
                <span>当季</span>
              </>
            ) : selected ? (
              <>
                <span lang="en">{selected.en}</span>
                <span aria-hidden="true"> / </span>
                <span>{formatDateDot(selected.date)}</span>
              </>
            ) : null}
          </p>
          <div className="hoso-sched-title-row">
            <h2 id="schedule-title" className="hoso-sched-h2" tabIndex={-1}>
              {heading}
            </h2>
            <span className="hoso-sched-count ef-field">{displayed.length} 条</span>
          </div>
          <p className="hoso-sched-sub">{subText}</p>
        </div>

        <div className="hoso-sched-search">
          <SearchBox
            value={query}
            onInput={onQueryInput}
            onSubmit={onQuerySubmit}
            onClear={onClearSearch}
          />
        </div>
      </div>

      <GenreFilter
        items={items}
        baseScope={baseScope}
        selected={genre}
        expanded={expanded}
        onSelect={onSelectGenre}
        onToggleExpanded={onToggleExpanded}
      />

      {hasRows ? (
        <>
          <div className="sched-cols">
            <span className="sched-col sched-col-time">时间 / 话数</span>
            <span className="sched-col sched-col-body">作品</span>
            <span className="sched-col sched-col-side">状态</span>
          </div>
          <ul className="sched-list">
            {displayed.map((item, index) => (
              <ScheduleRow
                key={`${scopeKey}|${item.airingId}`}
                item={item}
                nowMs={nowMs}
                priority={index === 0}
                following={followedIds.has(item.mediaId)}
                onToggleFollow={onToggleFollow}
                onOpen={onOpenDetail}
              />
            ))}
          </ul>
        </>
      ) : null}

      {catalogDisplayed.length > 0 ? (
        <section className="hoso-catalog-group" aria-labelledby="catalog-group-title">
          <div className="hoso-catalog-head">
            <p className="ef-eyebrow hoso-catalog-eyebrow">
              <span aria-hidden="true">// </span>
              <span lang="en">SEASON CATALOG</span>
            </p>
            <h3 id="catalog-group-title" className="hoso-catalog-title">
              本季其他作品 · 本周无排期（{catalogDisplayed.length} 部）
            </h3>
          </div>
          <ul className="sched-list">
            {catalogDisplayed.map((item) => (
              <CatalogRow
                key={`catalog|${item.mediaId}`}
                item={item}
                following={followedIds.has(item.mediaId)}
                onToggleFollow={onToggleFollow}
                onOpen={onOpenDetail}
              />
            ))}
          </ul>
        </section>
      ) : null}
    </section>
  );
}
