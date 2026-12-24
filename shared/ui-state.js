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
 * displayed = baseScope 中命中 genre 的条目；
 * catalogBaseScope/catalogDisplayed = 搜索模式下目录中 mediaId 不在本周 items 的命中
 *   （保持目录热度顺序，再按 genre 交集过滤）；非搜索模式均为 []。
 * 所有函数均返回新对象，不修改输入。
 */

import { sortItems } from './airing.js';
import { formatDateTimeDot } from './format.js';
import { filterSearch } from './search.js';
import { secondsToBeijingSlot } from './time.js';

export const ALL_GENRES = '全部';

const WEEKDAY_ZH = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

function weekdayZh(day) {
  const index = Number(day) - 1;
  return Number.isInteger(index) && index >= 0 && index < 7 ? WEEKDAY_ZH[index] : '';
}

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

/** 点击七日轨日期：清空搜索、保留已选类型，followToday = (day === todayWeekday)。 */
export function selectDay(state, day, todayWeekday) {
  return {
    ...state,
    day,
    query: '',
    submittedQuery: '',
    genre: normalizeGenre(state.genre),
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
 * - catalogBaseScope：搜索模式下 catalog 命中 submittedQuery 且 mediaId 不在本周 items
 *   （保持目录热度顺序；非搜索模式为 []）
 * - catalogDisplayed：catalogBaseScope 再按 genre 交集
 * 返回新数组，items 保证稳定排序（airingAt → mediaId → episode → airingId）。
 */
export function deriveScope(items, state, catalog = []) {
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

  let catalogBaseScope = [];
  let catalogDisplayed = [];
  if (searchMode) {
    const weekMediaIds = new Set(list.filter(Boolean).map((item) => item.mediaId));
    catalogBaseScope = filterSearch(asItems(catalog), submitted).filter(
      (item) => item && !weekMediaIds.has(item.mediaId),
    );
    catalogDisplayed = isAllGenre(genre)
      ? catalogBaseScope.slice()
      : catalogBaseScope.filter((item) => Array.isArray(item.genres) && item.genres.includes(genre));
  }

  return { searchMode, baseScope, displayed, catalogBaseScope, catalogDisplayed };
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

/** “下一部 / 正在播出”条目的展示信息（按北京时间槽位）；条目无效返回 null。 */
function describeNextItem(item) {
  if (!item || typeof item !== 'object') return null;
  const airingAt = Number(item.airingAt);
  if (!Number.isFinite(airingAt)) return null;
  const slot = secondsToBeijingSlot(airingAt);
  const title = typeof item.title === 'string' ? item.title : asText(item.title);
  return {
    slot,
    title,
    text: `下一部在${slot.label} ${slot.time}：《${title}》。`,
  };
}

/**
 * 列表区空态描述（设计 §5.6；文案逐字）。
 * 优先级：合法空周 > 今日为空 > 其他日为空 > 搜索无结果 > 类型无结果 > 搜索+类型无结果。
 * - 有可见结果时返回 null。
 * - next 形如 {mode:'next'|'airing'|'all-aired'|'empty-week', item}（也接受 primary）。
 * - 不修改输入；空态动作只给出类型，由调用方根据当前状态落到具体 day/genre/query。
 */
export function getEmptyState(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const items = asItems(source.items);
  const baseScope = asItems(source.baseScope);
  const displayed = asItems(source.displayed);
  const catalogDisplayed = asItems(source.catalogDisplayed);
  // 有可见结果（本周或目录命中任一非空）时不显示空态
  if (displayed.length > 0 || catalogDisplayed.length > 0) return null;

  const day = Number(source.day);
  const todayWeekday = Number(source.todayWeekday);
  const searchMode = Boolean(source.searchMode);
  const submittedQuery = asText(source.submittedQuery).trim();
  const genre = normalizeGenre(source.genre);
  const genreActive = !isAllGenre(genre);
  const dayZh = weekdayZh(day);
  const next = source.next && typeof source.next === 'object' ? source.next : null;
  const nextMode = next && typeof next.mode === 'string' ? next.mode : 'empty-week';
  const nextItem = next ? next.item ?? next.primary ?? null : null;
  const nextInfo = nextMode === 'next' || nextMode === 'airing' ? describeNextItem(nextItem) : null;

  // 1) 合法空周：最高优先（即使选中日不是今天）
  if (items.length === 0) {
    return {
      key: 'empty-week',
      message: '本周没有记录到放送。',
      detail: '可以稍后更新数据再试。',
      actions: [],
    };
  }

  if (!searchMode) {
    if (baseScope.length === 0) {
      if (day === todayWeekday) {
        if (nextMode === 'next' && nextInfo) {
          return {
            key: 'today-empty-next',
            message: '今天没有新一集播出。',
            detail: nextInfo.text,
            actions: [{ label: `查看${weekdayZh(nextInfo.slot.weekday)}放送`, type: 'goto-next-day' }],
          };
        }
        if (nextMode === 'airing' && nextInfo) {
          return {
            key: 'today-empty-airing',
            message: '今天没有新一集播出。',
            detail: `正在播出：《${nextInfo.title}》，${nextInfo.slot.label} ${nextInfo.slot.time} 开播。`,
            actions: [{ label: `查看${weekdayZh(nextInfo.slot.weekday)}放送`, type: 'goto-next-day' }],
          };
        }
        return {
          key: 'today-empty-all-aired',
          message: '今天没有新一集播出。',
          detail: '本周更新已全部播出。',
          actions: [],
        };
      }

      // 其他日期为空
      const todayCount = items.filter((item) => item && item.weekday === todayWeekday).length;
      if (todayCount > 0) {
        return {
          key: 'day-empty-today',
          message: `${dayZh}没有记录到放送。`,
          detail: `今天还有 ${todayCount} 次更新。`,
          actions: [{ label: '回到今天', type: 'goto-today' }],
        };
      }
      if (nextMode === 'next' && nextInfo) {
        return {
          key: 'day-empty-next',
          message: `${dayZh}没有记录到放送。`,
          detail: nextInfo.text,
          actions: [{ label: '查看下一部', type: 'goto-next-day' }],
        };
      }
      return {
        key: 'day-empty-filtered',
        message: `${dayZh}没有记录到放送。`,
        actions: [{ label: '清除类型筛选', type: 'clear-genre' }],
      };
    }

    // 该日有基础结果，但被类型筛选清空
    if (displayed.length === 0 && genreActive) {
      return {
        key: 'genre-empty',
        message: `${dayZh}没有「${genre}」类型的更新。`,
        actions: [{ label: '清除类型筛选', type: 'clear-genre' }],
      };
    }
    return null;
  }

  // 搜索 + 类型组合无结果：优先保留关键词只清类型，次动作清空全部。
  if (displayed.length > 0) return null;
  if (genreActive) {
    return {
      key: 'search-genre-empty',
      message: `没有找到同时符合「${submittedQuery}」和「${genre}」的作品。`,
      actions: [
        { label: '清除类型，保留搜索', type: 'clear-genre' },
        { label: '清空全部', type: 'clear-search-and-genre' },
      ],
    };
  }
  return {
    key: 'search-empty',
    message: `没有找到与「${submittedQuery}」匹配的作品。`,
    actions: [{ label: '清除搜索', type: 'clear-search' }],
  };
}

/** 展示层错误清洗：剔除服务端「已保留上次缓存」内部实现措辞并清理标点。 */
export function cleanErrorMessage(message) {
  const text = asText(message).trim();
  if (!text) return '';
  const cleaned = text.replace(/[，,、；;\s]*已保留上次缓存[。.]?/gu, '');
  return cleaned
    .replace(/^[，,、；;]+/u, '')
    .replace(/[，,、；;\s]+$/u, '')
    .replace(/[。.]+$/u, '')
    .trim();
}

/**
 * 全局黄旗提示（只返回最高优先级一条；手动后台刷新不弹横幅）：
 * 3 = isStale && lastError；4 = isStale && !lastError；5 = !isStale && lastError。
 */
export function getGlobalNotice(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const meta = source.meta && typeof source.meta === 'object' ? source.meta : null;
  if (!meta) return null;

  const refreshing = Boolean(source.refreshing);
  const rollover = source.rollover && typeof source.rollover === 'object' ? source.rollover : null;
  const waiting = Boolean(rollover && rollover.waiting);
  const timedOut = Boolean(rollover && rollover.timedOut);
  const isStale = Boolean(meta.isStale);
  const lastError = meta.lastError && typeof meta.lastError === 'object' ? meta.lastError : null;
  const formatted = formatDateTimeDot(meta.generatedAt);
  const dataTime = formatted ? formatted.slice(5) : '上次更新';

  if (isStale && lastError) {
    const reason = cleanErrorMessage(lastError.message);
    return {
      priority: 3,
      flag: '失败',
      text: reason
        ? `本周新排期更新失败：${reason}，当前显示 ${dataTime} 的排期`
        : `本周新排期暂未更新成功，当前显示 ${dataTime} 的排期`,
    };
  }
  if (isStale) {
    if (waiting || refreshing) {
      return { priority: 4, flag: '注意', text: `正在载入本周新排期，当前显示 ${dataTime} 的排期` };
    }
    if (timedOut) {
      return { priority: 4, flag: '注意', text: `本周新排期等待超时，当前显示 ${dataTime} 的排期` };
    }
    return { priority: 4, flag: '注意', text: `本周新排期尚未就绪，当前显示 ${dataTime} 的排期` };
  }
  if (lastError) {
    return {
      priority: 5,
      flag: '注意',
      text: `自动刷新暂未成功，当前显示 ${dataTime} 的排期`,
    };
  }
  return null;
}
