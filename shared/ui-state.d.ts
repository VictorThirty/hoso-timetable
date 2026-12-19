import type { Weekday } from './time.js';

export const ALL_GENRES: '全部';

export interface UiState {
  /** 当前选中的星期（1=周一..7=周日）；搜索模式下保留但不参与过滤 */
  day: Weekday;
  /** 输入框原文 */
  query: string;
  /** trim 后的已提交搜索值；空串表示未搜索 */
  submittedQuery: string;
  /** '全部' 或某个中文类型标签 */
  genre: string;
  /** 类型筛选“更多/收起” */
  expanded: boolean;
  /** 是否跟随“今天” */
  followToday: boolean;
}

export interface UiStateItemLike {
  weekday?: number;
  genres?: readonly string[] | null;
}

export interface UiScope<T extends UiStateItemLike = UiStateItemLike> {
  searchMode: boolean;
  baseScope: T[];
  displayed: T[];
}

export interface ApplyNewDataInput<T extends UiStateItemLike = UiStateItemLike> {
  items: readonly T[] | null | undefined;
  weekChanged: boolean;
  todayWeekday: Weekday;
}

export function createUiState(todayWeekday: Weekday): UiState;
export function changeQueryInput(state: UiState, raw: string | null | undefined): UiState;
export function submitQuery<T extends UiStateItemLike>(
  state: UiState,
  raw: string | null | undefined,
  items: readonly T[] | null | undefined,
): UiState;
export function clearSearch<T extends UiStateItemLike>(
  state: UiState,
  items: readonly T[] | null | undefined,
): UiState;
export function selectDay(state: UiState, day: Weekday, todayWeekday: Weekday): UiState;
export function selectGenre(state: UiState, label: string): UiState;
export function toggleExpanded(state: UiState): UiState;
export function clearSearchAndGenre(state: UiState): UiState;
export function deriveScope<T extends UiStateItemLike>(
  items: readonly T[] | null | undefined,
  state: UiState,
): UiScope<T>;
export function applyNewData<T extends UiStateItemLike>(
  state: UiState,
  input: ApplyNewDataInput<T>,
): UiState;
export function applyMidnight(state: UiState, todayWeekday: Weekday): UiState;
