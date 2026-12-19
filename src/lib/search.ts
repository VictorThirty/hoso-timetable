/**
 * 搜索与类型候选的带类型入口：只做重导出，外加两个基于 shared/search.js 的辅助函数。
 */

import { countGenres } from '../../shared/search.js';
import type { GenreCount } from '../../shared/search.js';
import type { ScheduleItem } from '../types';

export { foldText, compactText, matchesItem, filterSearch, countGenres } from '../../shared/search.js';
export type { GenreCount, GenreItemLike, SearchItemLike } from '../../shared/search.js';

/** 类型筛选候选：全周 genres 出现条数降序，并列按中文标签 Unicode 码点升序。 */
export function getGenreCandidates(items: readonly ScheduleItem[]): GenreCount[] {
  return countGenres(items);
}

/** 列表行内展示用的前 3 个类型。 */
export function getThreeGenres(genres: readonly string[]): string[] {
  return genres.slice(0, 3);
}
