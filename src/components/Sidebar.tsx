import type { CatalogItem, ScheduleItem } from '../types';
import { DataPanel } from './DataPanel';
import { FollowPanel } from './FollowPanel';
import { NextUpPanel } from './NextUpPanel';

export interface SidebarProps {
  items: ScheduleItem[];
  catalog: CatalogItem[];
  nowMs: number;
  lastSuccessAt: string | null;
  nextRefreshAt: string | null;
  followedIds: ReadonlySet<number>;
  showFollowPanel?: boolean;
  onToggleFollow(mediaId: number): void;
  onOpenDetail(item: ScheduleItem | CatalogItem, trigger: HTMLButtonElement): void;
}

/** 侧栏（aside aria-label="侧栏"）：接下来 →（桌面）我的追番 → 更新记录。 */
export function Sidebar({
  items,
  catalog,
  nowMs,
  lastSuccessAt,
  nextRefreshAt,
  followedIds,
  showFollowPanel = true,
  onToggleFollow,
  onOpenDetail,
}: SidebarProps) {
  return (
    <aside className="hoso-aside" aria-label="侧栏">
      <NextUpPanel items={items} nowMs={nowMs} onOpenDetail={onOpenDetail} />
      {showFollowPanel ? (
        <FollowPanel
          items={items}
          catalog={catalog}
          followedIds={followedIds}
          nowMs={nowMs}
          onOpenDetail={onOpenDetail}
          onToggleFollow={onToggleFollow}
        />
      ) : null}
      <DataPanel lastSuccessAt={lastSuccessAt} nextRefreshAt={nextRefreshAt} />
    </aside>
  );
}
