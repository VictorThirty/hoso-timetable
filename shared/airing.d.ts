export const DEFAULT_DURATION_MIN: 30;

export interface AiringItemLike {
  /** 开播时刻（Unix 秒） */
  airingAt: number;
  /** 单集时长（分钟）；缺失/非正数回退 30 分钟 */
  duration?: number | null;
  mediaId?: number;
  episode?: number | null;
  airingId?: number;
}

export type AiringKind = 'upcoming' | 'soon' | 'airing' | 'ended';

export interface AiringStatus {
  kind: AiringKind;
  label: '未播' | '即将开始' | '正在播出' | '已播出';
  /** upcoming：HH:mm:ss（≥24h 为 `N天 HH:mm:ss`）；soon：HH:mm:ss；airing：剩余 mm:ss；ended：null */
  countdown: string | null;
  /** 粗粒度读屏文本，不含秒 */
  ariaText: string;
  /** 黄底高亮状态（soon / airing） */
  alert: boolean;
  /** 虚线框状态（ended） */
  draft: boolean;
}

export type NextUpKind = 'next' | 'airing' | 'all-aired' | 'empty-week';

export interface NextUpResult<T extends AiringItemLike = AiringItemLike> {
  kind: NextUpKind;
  item: T | null;
  remainingMs: number | null;
}

export interface NextUpView<T extends AiringItemLike = AiringItemLike> {
  mode: NextUpKind;
  primary: T | null;
  more: T[];
  futureCount: number;
}

export interface NextQueueView<T extends AiringItemLike = AiringItemLike> {
  mode: NextUpKind;
  primary: T | null;
  queue: T[];
  futureCount: number;
}

export interface BoardProgress {
  pastCount: number;
  total: number;
  ratio: number;
}

/** 稳定排序：airingAt → mediaId → episode（null 排后）→ airingId；返回新数组。 */
export function sortItems<T extends AiringItemLike>(items: readonly T[] | null | undefined): T[];
export function getAiringStatus(item: AiringItemLike, nowMs: number): AiringStatus;
export function pickNextUp<T extends AiringItemLike>(
  items: readonly T[] | null | undefined,
  nowMs: number,
): NextUpResult<T>;
export function buildNextUpView<T extends AiringItemLike>(
  items: readonly T[] | null | undefined,
  nowMs: number,
): NextUpView<T>;
export function buildNextQueue<T extends AiringItemLike>(
  items: readonly T[] | null | undefined,
  nowMs: number,
  count?: number,
): NextQueueView<T>;
export function getBoardProgress(
  items: readonly AiringItemLike[] | null | undefined,
  nowMs: number,
): BoardProgress;
