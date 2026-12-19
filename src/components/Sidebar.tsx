import type { ScheduleItem } from '../types';
import { DataPanel } from './DataPanel';
import { NextUpPanel } from './NextUpPanel';

export interface SidebarProps {
  items: ScheduleItem[];
  nowMs: number;
  boardShowsNext: boolean;
  lastSuccessAt: string | null;
  nextRefreshAt: string | null;
  onOpenDetail(item: ScheduleItem, trigger: HTMLButtonElement): void;
}

/** 侧栏（aside aria-label="侧栏"）：组合“接下来播出”与“更新记录”。 */
export function Sidebar({
  items,
  nowMs,
  boardShowsNext,
  lastSuccessAt,
  nextRefreshAt,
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
      <DataPanel lastSuccessAt={lastSuccessAt} nextRefreshAt={nextRefreshAt} />
    </aside>
  );
}
