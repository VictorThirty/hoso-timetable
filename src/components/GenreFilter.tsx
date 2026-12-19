import { useMemo } from 'react';

import { ALL_GENRES } from '../../shared/ui-state.js';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { countGenres, type GenreCount } from '../lib/search';
import type { ScheduleItem } from '../types';

export interface GenreFilterProps {
  /** 全周条目：候选集与顺序固定来自 countGenres(items)。 */
  items: ScheduleItem[];
  /** 当前范围（搜索命中集或所选日期）的条目：chip 计数只看它，不叠当前类型。 */
  baseScope: ScheduleItem[];
  /** '全部' 或某个类型标签。 */
  selected: string;
  expanded: boolean;
  onSelect(label: string): void;
  onToggleExpanded(): void;
}

const MOBILE_QUERY = '(max-width: 720px)';
const LIMIT_DESKTOP = 7;
const LIMIT_COMPACT = 5;

function chipName(label: string, count: number): string {
  return `${label}，${count} 条`;
}

/**
 * 类型筛选行：全部永远第一（计数 = baseScope.length），其余候选按全周频次固定排序。
 * - 直接展示档：桌面 7、≤720 5；剩余候选由“更多 +N / 收起”控制（N = 未显示候选数）。
 * - 收起时若选中项不在前 N：保留该项并排在“全部”之后，其余恢复前 N（排除已置顶项）。
 * - 0 计数的未选中 chip 禁用但保留占位；选中 chip 始终可点，再点一次等价于选“全部”。
 */
export function GenreFilter({
  items,
  baseScope,
  selected,
  expanded,
  onSelect,
  onToggleExpanded,
}: GenreFilterProps) {
  const compact = useMediaQuery(MOBILE_QUERY);
  const limit = compact ? LIMIT_COMPACT : LIMIT_DESKTOP;
  const candidates = useMemo(() => countGenres(items), [items]);
  const scopeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of baseScope) {
      const genres = Array.isArray(item.genres) ? item.genres : [];
      const seen = new Set<string>();
      for (const raw of genres) {
        if (typeof raw !== 'string') continue;
        const label = raw.trim();
        if (label === '' || seen.has(label)) continue;
        seen.add(label);
        counts.set(label, (counts.get(label) ?? 0) + 1);
      }
    }
    return counts;
  }, [baseScope]);

  const allSelected = selected === ALL_GENRES || selected === '';
  const allCount = baseScope.length;
  const selectedIndex = candidates.findIndex((candidate) => candidate.label === selected);
  const pinned = !expanded && !allSelected && (selectedIndex === -1 || selectedIndex >= limit);

  let shown: GenreCount[];
  if (expanded) {
    shown = candidates;
  } else if (pinned) {
    shown = [
      { label: selected, count: scopeCounts.get(selected) ?? 0 },
      ...candidates.filter((candidate) => candidate.label !== selected).slice(0, limit),
    ];
  } else {
    shown = candidates.slice(0, limit);
  }

  const hiddenCount = candidates.length - shown.length;
  const toggleVisible = expanded ? candidates.length > limit : hiddenCount > 0;

  return (
    <div className="hoso-genres" role="group" aria-label="按类型筛选">
      <button
        type="button"
        className="ef-chip hoso-genre"
        aria-pressed={allSelected}
        aria-label={chipName(ALL_GENRES, allCount)}
        disabled={!allSelected && allCount === 0}
        onClick={() => onSelect(ALL_GENRES)}
      >
        <span>{ALL_GENRES}</span>
        <span className="n">{allCount}</span>
      </button>

      {shown.map((candidate) => {
        const count = scopeCounts.get(candidate.label) ?? 0;
        const isSelected = selected === candidate.label;
        return (
          <button
            key={candidate.label}
            type="button"
            className="ef-chip hoso-genre"
            aria-pressed={isSelected}
            aria-label={chipName(candidate.label, count)}
            disabled={!isSelected && count === 0}
            onClick={() => onSelect(isSelected ? ALL_GENRES : candidate.label)}
          >
            <span>{candidate.label}</span>
            <span className="n">{count}</span>
          </button>
        );
      })}

      {toggleVisible ? (
        <button
          type="button"
          className="ef-btn hoso-genre-more"
          aria-expanded={expanded}
          onClick={onToggleExpanded}
        >
          {expanded ? '收起' : `更多 +${hiddenCount}`}
        </button>
      ) : null}
    </div>
  );
}
