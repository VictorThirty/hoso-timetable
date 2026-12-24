/**
 * 放送状态 / 排序 / 下一部 / 看板进度的带类型封装（实现全部来自 shared/airing.js）。
 */

import {
  sortItems as sortAiringItems,
  pickNextUp as pickNextUpBase,
  buildNextUpView as buildNextUpViewBase,
  buildNextQueue as buildNextQueueBase,
  getBoardProgress as getBoardProgressBase,
} from '../../shared/airing.js';
import type { BoardProgress, NextQueueView, NextUpResult, NextUpView } from '../../shared/airing.js';
import type { ScheduleItem } from '../types';

export { DEFAULT_DURATION_MIN, getAiringStatus } from '../../shared/airing.js';
export type {
  AiringItemLike,
  AiringKind,
  AiringStatus,
  BoardProgress,
  NextUpKind,
  NextUpResult,
  NextUpView,
} from '../../shared/airing.js';

/** 稳定排序（airingAt → mediaId → episode（null 排后）→ airingId），返回新数组。 */
export function sortItems(items: readonly ScheduleItem[] | null | undefined): ScheduleItem[] {
  return sortAiringItems(items);
}

/** “下一部 / 正在播出 / 全部已播 / 空周”选择。 */
export function pickNextUp(
  items: readonly ScheduleItem[] | null | undefined,
  nowMs: number,
): NextUpResult<ScheduleItem> {
  return pickNextUpBase(items, nowMs);
}

/** 看板与侧栏“接下来播出”共用的视图。 */
export function buildNextUpView(
  items: readonly ScheduleItem[] | null | undefined,
  nowMs: number,
): NextUpView<ScheduleItem> {
  return buildNextUpViewBase(items, nowMs);
}

/** 侧栏“接下来”队列：跳过状态带主项之后的接下来 count 条。 */
export function buildNextQueue(
  items: readonly ScheduleItem[] | null | undefined,
  nowMs: number,
  count = 5,
): NextQueueView<ScheduleItem> {
  return buildNextQueueBase(items, nowMs, count);
}

/** 看板真实进度：已开播条数、总数与比例。 */
export function getBoardProgress(
  items: readonly ScheduleItem[] | null | undefined,
  nowMs: number,
): BoardProgress {
  return getBoardProgressBase(items, nowMs);
}
