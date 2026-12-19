/**
 * 日期 / 搜索 / 类型筛选的 UI 状态纯函数（浏览器与 Node 共用，无依赖除 shared/airing.js）。
 *
 * 状态变量：
 * - day ∈ 1..7：当前选中的星期（按日模式过滤依据；搜索模式忽略但保留）
 * - query：输入框原文；submittedQuery：去首尾空白后的已提交搜索值（空串 = 未搜索）
 * - genre：'全部' 或某个中文类型标签
 * - expanded：类型筛选“更多/收起”
 * - followToday：是否跟随“今天”（初值 true；手动选其他日期后 false）
 *
 * 派生模式：searchMode = submittedQuery.trim() !== ''；
 * baseScope = searchMode ? 全周命中 submittedQuery 的 items（稳定排序，忽略 day）
 *                     : weekday === day 的 items；
 * displayed = baseScope 中命中 genre 的条目。
 * 所有函数均返回新对象，不修改输入。
 */

import { sortItems } from './airing.js';
import { filterSearch } from './search.js';

export const ALL_GENRES = '全部';

function isAllGenre(genre) {
  return genre === ALL_GENRES || genre === '' || genre === null || genre === undefined;
}

function normalizeGenre(genre) {
  return typeof genre === 'string' && genre.trim() !== '' ? genre : ALL_GENRES;
}

function asItems(items) {
  return Array.isArray(items) ? items : [];
}

function asText(raw) {
  return raw === null || raw === undefined ? '' : String(raw);
}

/** items 中包含指定类型的条数（同一 item 内只看是否包含，不重复计）。 */
function countGenreOccurrences(items, genre) {
  if (isAllGenre(genre)) return asItems(items).length;
  let count = 0;
  for (const item of asItems(items)) {
    if (!item || !Array.isArray(item.genres)) continue;
    if (item.genres.includes(genre)) count += 1;
  }
  return count;
}

/** 该类型在指定星期的条目中是否至少出现一次。 */
function genreExistsOnDay(items, genre, day) {
  if (isAllGenre(genre)) return true;
  return countGenreOccurrences(
    asItems(items).filter((item) => item && item.weekday === day),
    genre,
  ) > 0;
}

/** 回到按日模式时校正类型：保留合法类型，当日计数为 0 则重置为“全部”。 */
function keepGenreIfValidOnDay(genre, items, day) {
  const current = normalizeGenre(genre);
  if (isAllGenre(current)) return ALL_GENRES;
  return genreExistsOnDay(items, current, day) ? current : ALL_GENRES;
}

/** 初始状态：停在今天、未搜索、未筛选、未展开、跟随今天。 */
export function createUiState(todayWeekday) {
  return {
    day: todayWeekday,
    query: '',
    submittedQuery: '',
    genre: ALL_GENRES,
    expanded: false,
    followToday: true,
  };
}

/** 输入框内容变化：只更新 query 原文，不提交、不筛选。 */
export function changeQueryInput(state, raw) {
  return { ...state, query: asText(raw) };
}

/**
 * 提交搜索值：
 * - trim 后非空：submittedQuery = trim 值，进入全周搜索模式；保留 day/genre。
 * - trim 后为空：立即退出搜索（submittedQuery = ''），保留 day/genre；
 *   若该类型在当日计数为 0，则 genre 重置为“全部”。
 */
export function submitQuery(state, raw, items) {
  const text = asText(raw);
  const trimmed = text.trim();
  if (trimmed === '') {
    return {
      ...state,
      query: text,
      submittedQuery: '',
      genre: keepGenreIfValidOnDay(state.genre, items, state.day),
    };
  }
  return { ...state, query: text, submittedQuery: trimmed };
}

/**
 * 点击“清除”：清空 query 与 submittedQuery、立即退出搜索、day 不变；
 * genre 保留（若该类型在当日计数为 0 则重置为“全部”）。
 */
export function clearSearch(state, items) {
  return {
    ...state,
    query: '',
    submittedQuery: '',
    genre: keepGenreIfValidOnDay(state.genre, items, state.day),
  };
}

/** 点击七日轨日期：清空搜索/类型，followToday = (day === todayWeekday)。 */
export function selectDay(state, day, todayWeekday) {
  return {
    ...state,
    day,
    query: '',
    submittedQuery: '',
    genre: ALL_GENRES,
    followToday: day === todayWeekday,
  };
}

/** 点击类型 chip：再次点击已选类型等价于选择“全部”。 */
export function selectGenre(state, label) {
  const next = normalizeGenre(label);
  const current = normalizeGenre(state.genre);
  return { ...state, genre: next === current ? ALL_GENRES : next };
}

/** “更多/收起”切换；不清筛选。 */
export function toggleExpanded(state) {
  return { ...state, expanded: !state.expanded };
}

/** 一次清掉搜索与类型两层筛选（回到按日模式），day 不变。 */
export function clearSearchAndGenre(state) {
  return { ...state, query: '', submittedQuery: '', genre: ALL_GENRES };
}

/**
 * 派生当前可见范围：
 * - searchMode：submittedQuery.trim() !== ''
 * - baseScope：搜索模式取全周命中 submittedQuery 的条目（稳定排序，忽略 day），
 *   否则取 weekday === day 的条目
 * - displayed：baseScope 再按 genre 交集（'全部' 不过滤）
 * 返回新数组，保证稳定排序（airingAt → mediaId → episode → airingId）。
 */
export function deriveScope(items, state) {
  const list = sortItems(asItems(items));
  const submitted = state && typeof state.submittedQuery === 'string' ? state.submittedQuery : '';
  const searchMode = submitted.trim() !== '';
  const day = state ? state.day : undefined;
  const genre = normalizeGenre(state ? state.genre : ALL_GENRES);

  const baseScope = searchMode
    ? filterSearch(list, submitted)
    : list.filter((item) => item && item.weekday === day);
  const displayed = isAllGenre(genre)
    ? baseScope.slice()
    : baseScope.filter((item) => Array.isArray(item.genres) && item.genres.includes(genre));

  return { searchMode, baseScope, displayed };
}

/**
 * 新数据到达（手动/自动更新成功）：
 * - weekChanged=true：重置为今天、followToday=true、清空搜索/类型/展开。
 * - weekChanged=false：保留 query/submittedQuery/expanded；
 *   followToday=true 时 day 跟随 todayWeekday，否则保留原 day；
 *   genre 若在新数据全周中不再存在则重置为“全部”。
 */
export function applyNewData(state, { items, weekChanged, todayWeekday } = {}) {
  if (weekChanged) {
    return createUiState(todayWeekday);
  }
  const list = asItems(items);
  const genre = normalizeGenre(state.genre);
  const nextGenre = isAllGenre(genre) || countGenreOccurrences(list, genre) === 0 ? ALL_GENRES : genre;
  return {
    ...state,
    day: state.followToday ? todayWeekday : state.day,
    genre: nextGenre,
  };
}

/**
 * 跨午夜（北京时间进入新的一天）：
 * - followToday=true：day 跳到新 today，清空搜索与类型（保留 expanded）。
 * - followToday=false：day、query、submittedQuery、genre 全部保留。
 */
export function applyMidnight(state, todayWeekday) {
  if (!state.followToday) return { ...state };
  return {
    ...state,
    day: todayWeekday,
    query: '',
    submittedQuery: '',
    genre: ALL_GENRES,
  };
}
