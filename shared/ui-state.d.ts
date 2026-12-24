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

export interface UiScope<T extends UiStateItemLike = UiStateItemLike, C extends UiStateItemLike = T> {
  searchMode: boolean;
  baseScope: T[];
  displayed: T[];
  catalogBaseScope: C[];
  catalogDisplayed: C[];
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
export function deriveScope<T extends UiStateItemLike, C extends UiStateItemLike = T>(
  items: readonly T[] | null | undefined,
  state: UiState,
  catalog?: readonly C[] | null,
): UiScope<T, C>;
export function applyNewData<T extends UiStateItemLike>(
  state: UiState,
  input: ApplyNewDataInput<T>,
): UiState;
export function applyMidnight(state: UiState, todayWeekday: Weekday): UiState;

/** 空态描述（设计 §5.6）。 */
export type EmptyStateKey =
  | 'empty-week'
  | 'today-empty-next'
  | 'today-empty-airing'
  | 'today-empty-all-aired'
  | 'day-empty-today'
  | 'day-empty-next'
  | 'day-empty-filtered'
  | 'search-empty'
  | 'genre-empty'
  | 'search-genre-empty';

export type EmptyStateActionType =
  | 'goto-next-day'
  | 'goto-today'
  | 'clear-genre'
  | 'clear-search'
  | 'clear-search-and-genre';

export interface EmptyStateAction {
  label: string;
  type: EmptyStateActionType;
}

export interface EmptyStateDescriptor {
  key: EmptyStateKey;
  message: string;
  detail?: string;
  actions: EmptyStateAction[];
}

export interface NextUpCandidate {
  airingAt?: number | null;
  title?: string | null;
  weekday?: number | null;
}

export interface EmptyStateNextInput {
  mode?: 'next' | 'airing' | 'all-aired' | 'empty-week' | string | null;
  item?: NextUpCandidate | null;
  /** 兼容 buildNextUpView() 的返回形状（primary）。 */
  primary?: NextUpCandidate | null;
}

export interface GetEmptyStateInput {
  items: readonly UiStateItemLike[] | null | undefined;
  baseScope: readonly UiStateItemLike[] | null | undefined;
  displayed: readonly UiStateItemLike[] | null | undefined;
  catalogDisplayed?: readonly UiStateItemLike[] | null | undefined;
  day: Weekday;
  todayWeekday: Weekday;
  searchMode: boolean;
  submittedQuery: string;
  genre: string;
  next?: EmptyStateNextInput | null;
}

export function getEmptyState(input: GetEmptyStateInput): EmptyStateDescriptor | null;

export interface GlobalNoticeMetaLike {
  generatedAt?: string | null;
  isStale?: boolean | null;
  lastError?: { code?: string | null; message?: string | null } | null;
  refreshing?: boolean | null;
}

export interface GlobalNoticeRollover {
  waiting?: boolean;
  timedOut?: boolean;
}

export interface GetGlobalNoticeInput {
  meta: GlobalNoticeMetaLike | null | undefined;
  refreshing?: boolean;
  modalOpen?: boolean;
  rollover?: GlobalNoticeRollover | null;
}

export interface UiGlobalNotice {
  priority: 3 | 4 | 5;
  flag: '注意' | '失败';
  text: string;
}

export function cleanErrorMessage(message: unknown): string;
export function getGlobalNotice(input: GetGlobalNoticeInput): UiGlobalNotice | null;
