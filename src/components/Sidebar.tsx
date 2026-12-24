import type { ScheduleItem } from '../types';
import { DataPanel } from './DataPanel';
import { FollowPanel } from './FollowPanel';
import { NextUpPanel } from './NextUpPanel';

export interface SidebarProps {
  items: ScheduleItem[];
  nowMs: number;
  boardShowsNext: boolean;
  lastSuccessAt: string | null;
  nextRefreshAt: string | null;
  followedIds: ReadonlySet<number>;
  onToggleFollow(mediaId: number): void;
  onOpenDetail(item: ScheduleItem, trigger: HTMLButtonElement): void;
}

/** 侧栏（aside aria-label="侧栏"）：按顺序组合「接下来播出」→「我的追番」→「更新记录」。 */
export function Sidebar({
  items,
  nowMs,
  boardShowsNext,
  lastSuccessAt,
  nextRefreshAt,
  followedIds,
  onToggleFollow,
  onOpenDetail,
}: SidebarProps) {
  return (
    <aside className="hoso-aside" aria-label="侧栏">
      <NextUpPanel
        items={items}
        nowMs={nowMs}
        boardShowsNext={boardShowsNext}
        onOpenDetail={onOpenDetail}
      />
      <FollowPanel
        items={items}
        followedIds={followedIds}
        nowMs={nowMs}
        onOpenDetail={onOpenDetail}
        onToggleFollow={onToggleFollow}
      />
      <DataPanel lastSuccessAt={lastSuccessAt} nextRefreshAt={nextRefreshAt} />
    </aside>
  );
}
