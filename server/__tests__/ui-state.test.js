/**
 * shared/ui-state.js 单元测试（离线）：日期 / 搜索 / 类型筛选状态机。
 * 使用 T2 ready / new-week 夹具；所有函数均为纯函数，不修改输入。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createUiState,
  changeQueryInput,
  submitQuery,
  clearSearch,
  selectDay,
  selectGenre,
  toggleExpanded,
  clearSearchAndGenre,
  deriveScope,
  applyNewData,
  applyMidnight,
  getEmptyState,
  getGlobalNotice,
} from '../../shared/ui-state.js';
import { makeScheduleDoc } from '../../test/fixtures/schedule-fixtures.js';

const ready = makeScheduleDoc({ name: 'ready' });
const items = ready.items;
const newWeek = makeScheduleDoc({ name: 'new-week' });

test('点日期清空搜索/类型并退出 followToday；点今天恢复；点已选类型回到全部', () => {
  const base = createUiState(6);
  assert.deepEqual(base, {
    day: 6,
    query: '',
    submittedQuery: '',
    genre: '全部',
    expanded: false,
    followToday: true,
  });

  const s = selectDay(selectGenre(submitQuery(base, '药屋', items), '奇幻', items), 3, 6);
  assert.deepEqual([s.day, s.followToday, s.query, s.submittedQuery, s.genre], [3, false, '', '', '全部']);
  assert.equal(selectDay(s, 6, 6).followToday, true);

  // 重复点已选类型回到“全部”；点“全部”保持“全部”
  const g = selectGenre(base, '奇幻');
  assert.equal(g.genre, '奇幻');
  assert.equal(selectGenre(g, '奇幻').genre, '全部');
  assert.equal(selectGenre(g, '全部').genre, '全部');

  // 输入只更新 query，不立即提交
  const typed = changeQueryInput(base, '药屋');
  assert.deepEqual([typed.query, typed.submittedQuery], ['药屋', '']);

  // 展开切换不影响筛选
  const expanded = toggleExpanded(selectGenre(submitQuery(base, '药屋', items), '奇幻', items));
  assert.deepEqual([expanded.expanded, expanded.genre, expanded.submittedQuery], [true, '奇幻', '药屋']);
  assert.equal(toggleExpanded(expanded).expanded, false);

  // 纯函数：不改输入
  assert.deepEqual(base, createUiState(6));
});

test('空提交退出搜索但保留合法类型；该类型在当日 0 条则重置全部', () => {
  // 周三（day=3）有“奇幻”（2 条），没有“福利”（只在周四出现）
  const base = createUiState(3);
  const searching = selectGenre(submitQuery(base, '药屋', items), '奇幻', items);
  assert.equal(searching.submittedQuery, '药屋');
  assert.equal(searching.genre, '奇幻');
  assert.equal(deriveScope(items, searching).searchMode, true);

  const exited = submitQuery(searching, '   ', items);
  assert.deepEqual([exited.day, exited.query, exited.submittedQuery, exited.genre], [3, '   ', '', '奇幻']);
  assert.equal(deriveScope(items, exited).searchMode, false);
  assert.equal(deriveScope(items, exited).baseScope.length, 13);

  const cleared = submitQuery(searching, '', items);
  assert.deepEqual([cleared.query, cleared.submittedQuery, cleared.genre], ['', '', '奇幻']);

  const invalid = submitQuery({ ...searching, genre: '福利' }, '', items);
  assert.deepEqual([invalid.day, invalid.query, invalid.submittedQuery, invalid.genre], [3, '', '', '全部']);

  // 非空提交：保留输入原文为 query，整理空白后的值为 submittedQuery
  const submitted = submitQuery(base, '  药屋  ', items);
  assert.deepEqual(
    [submitted.query, submitted.submittedQuery, submitted.day, submitted.genre],
    ['  药屋  ', '药屋', 3, '全部'],
  );
  assert.equal(deriveScope(items, submitted).displayed.length, 3);
});

test('搜索模式忽略 day 过滤且保持稳定排序；清空搜索保留 day 与有效 genre', () => {
  const base = createUiState(6);
  const entered = submitQuery(base, ' 药屋 ', items);
  assert.deepEqual([entered.query, entered.submittedQuery, entered.day], [' 药屋 ', '药屋', 6]);

  const scope = deriveScope(items, entered);
  assert.equal(scope.searchMode, true);
  // 全周搜索命中 3 条（day=6 当日 0 条命中，证明忽略 day 过滤）
  assert.equal(scope.baseScope.length, 3);
  assert.ok(scope.baseScope.every((item) => item.weekday !== 6));
  assert.equal(scope.displayed.length, 3);
  assert.deepEqual(
    scope.displayed.map((item) => item.weekday).sort(),
    [1, 2, 4],
  );
  // 换一个 day 也得到同一份全周搜索结果
  assert.deepEqual(deriveScope(items, { ...entered, day: 1 }).baseScope, scope.baseScope);
  for (let i = 1; i < scope.displayed.length; i += 1) {
    assert.ok(scope.displayed[i - 1].airingAt <= scope.displayed[i].airingAt);
  }
  // 倒序输入也按稳定排序输出（airingAt → mediaId → episode → airingId）
  const reversed = deriveScope(items.slice().reverse(), entered);
  assert.deepEqual(reversed.displayed, scope.displayed);

  // 搜索模式下 genre 继续生效
  assert.equal(deriveScope(items, selectGenre(entered, '悬疑')).displayed.length, 3);
  assert.equal(deriveScope(items, selectGenre(entered, '奇幻')).displayed.length, 0);

  // 按日模式：day=6 12 条
  const todayScope = deriveScope(items, base);
  assert.equal(todayScope.searchMode, false);
  assert.equal(todayScope.baseScope.length, 12);
  assert.ok(todayScope.baseScope.every((item) => item.weekday === 6));
  assert.deepEqual(todayScope.displayed, todayScope.baseScope);

  // clearSearch：清空两个 query，day 不变，合法 genre 保留
  const kept = clearSearch(selectGenre({ ...entered, day: 1 }, '奇幻'), items);
  assert.deepEqual(
    [kept.day, kept.query, kept.submittedQuery, kept.genre, kept.followToday],
    [1, '', '', '奇幻', true],
  );
  const keptScope = deriveScope(items, kept);
  assert.equal(keptScope.searchMode, false);
  assert.equal(keptScope.baseScope.length, 12);
  assert.ok(
    keptScope.displayed.length > 0 &&
      keptScope.displayed.every((item) => item.weekday === 1 && item.genres.includes('奇幻')),
  );

  // 清空搜索时该类型在当日 0 条 → 重置全部
  const invalid = clearSearch({ ...entered, day: 3, genre: '福利' }, items);
  assert.deepEqual([invalid.day, invalid.query, invalid.submittedQuery, invalid.genre], [3, '', '', '全部']);
  assert.equal(deriveScope(items, invalid).baseScope.length, 13);

  // clearSearchAndGenre：一次清两层，保留 day
  const both = clearSearchAndGenre(selectGenre({ ...entered, day: 2 }, '悬疑'));
  assert.deepEqual([both.day, both.query, both.submittedQuery, both.genre, both.followToday], [2, '', '', '全部', true]);
});

test('applyMidnight：followToday=true 跳到新今天并清搜索/类型；false 只保留 day', () => {
  const base = createUiState(6);
  const searching = toggleExpanded(selectGenre(submitQuery(base, '药屋', items), '悬疑', items));
  const followed = applyMidnight(searching, 7);
  assert.deepEqual(
    [followed.day, followed.followToday, followed.query, followed.submittedQuery, followed.genre, followed.expanded],
    [7, true, '', '', '全部', true],
  );

  const pinned = selectGenre(submitQuery(selectDay(base, 3, 6), '药屋', items), '悬疑', items);
  const kept = applyMidnight(pinned, 7);
  assert.deepEqual(
    [kept.day, kept.followToday, kept.query, kept.submittedQuery, kept.genre],
    [3, false, '药屋', '药屋', '悬疑'],
  );
  assert.equal(kept.expanded, false);

  // 输入框尚未提交的原文也保留
  const typing = changeQueryInput(pinned, '药屋少女');
  assert.equal(applyMidnight(typing, 7).query, '药屋少女');
});

test('applyNewData：同周保留 day/query/genre（类型不存在则全部）；跨周重置为今天且清空', () => {
  const base = createUiState(6);

  // followToday=true 同周：day 跟随新 today，query/genre 保留
  const searching = selectGenre(submitQuery(base, '药屋', items), '悬疑', items);
  const sameWeek = applyNewData(searching, { items, weekChanged: false, todayWeekday: 5 });
  assert.deepEqual(
    [sameWeek.day, sameWeek.followToday, sameWeek.query, sameWeek.submittedQuery, sameWeek.genre],
    [5, true, '药屋', '药屋', '悬疑'],
  );
  assert.equal(deriveScope(items, sameWeek).displayed.length, 3);

  // followToday=false 同周：保留 day/query/genre/expanded
  const pinned = toggleExpanded(selectGenre(submitQuery(selectDay(base, 3, 6), '药屋', items), '悬疑', items));
  const kept = applyNewData(pinned, { items, weekChanged: false, todayWeekday: 5 });
  assert.deepEqual(
    [kept.day, kept.followToday, kept.query, kept.submittedQuery, kept.genre, kept.expanded],
    [3, false, '药屋', '药屋', '悬疑', true],
  );

  // 同周但类型不再存在 → genre 重置为全部，其余保留
  const gone = applyNewData({ ...pinned, genre: '已下线类型' }, { items, weekChanged: false, todayWeekday: 5 });
  assert.deepEqual(
    [gone.day, gone.followToday, gone.query, gone.submittedQuery, gone.genre],
    [3, false, '药屋', '药屋', '全部'],
  );

  // 跨周：重置为今天并清空
  const reset = applyNewData(pinned, { items: newWeek.items, weekChanged: true, todayWeekday: 1 });
  assert.deepEqual(reset, {
    day: 1,
    query: '',
    submittedQuery: '',
    genre: '全部',
    expanded: false,
    followToday: true,
  });
  assert.equal(deriveScope(newWeek.items, reset).baseScope.length, 2);
  // 纯函数：不改输入
  assert.deepEqual(selectDay(base, 3, 6).day, 3);
  assert.equal(base.day, 6);
});

test('applyNewData：类型合法性只看调用方传入的 items 范围（按日 baseScope / 全周）', () => {
  const base = createUiState(4);
  // 周四（day=4）没有“机甲”，但全周（周六）有“机甲”
  const wedScopeItems = deriveScope(items, base).baseScope;
  assert.ok(wedScopeItems.length > 0 && wedScopeItems.every((item) => !item.genres.includes('机甲')));
  assert.ok(items.some((item) => item.genres.includes('机甲')));

  // 传入周四 baseScope：机甲在该范围不存在 → 重置为“全部”
  const narrowed = applyNewData(
    { ...base, followToday: false, genre: '机甲' },
    { items: wedScopeItems, weekChanged: false, todayWeekday: 4 },
  );
  assert.equal(narrowed.genre, '全部');
  assert.equal(narrowed.day, 4);

  // 传入全周 items：机甲存在 → 保留（调用方负责传入正确范围）
  const kept = applyNewData(
    { ...base, followToday: false, genre: '机甲' },
    { items, weekChanged: false, todayWeekday: 4 },
  );
  assert.equal(kept.genre, '机甲');

  // 搜索模式：传入全周命中集；命中集里没有该类型 → 重置为全部，其余搜索状态保留
  const searching = selectGenre(submitQuery(base, '药屋', items), '机甲', items);
  assert.equal(deriveScope(items, searching).displayed.length, 0);
  const searchScope = deriveScope(items, searching).baseScope;
  assert.equal(searchScope.length, 3);
  const afterSearch = applyNewData(searching, { items: searchScope, weekChanged: false, todayWeekday: 3 });
  assert.deepEqual(
    [afterSearch.submittedQuery, afterSearch.genre, afterSearch.day],
    ['药屋', '全部', 3],
  );
});

/** 目录条目（作品级字段，无排期字段）；按目录热度顺序传入。 */
function catalogEntry(mediaId, title, genres, extra = {}) {
  return {
    mediaId,
    title,
    titleNative: '',
    titleRomaji: '',
    titleEnglish: null,
    aliases: [],
    genres,
    status: 'FINISHED',
    ...extra,
  };
}

test('deriveScope：搜索模式派生目录命中，保持热度顺序并排除本周同 mediaId', () => {
  const weekMediaId = items[0].mediaId;
  const catalog = [
    catalogEntry(90001, '药屋已完结', ['奇幻']),
    catalogEntry(90002, '仅别名命中', ['悬疑'], { aliases: ['药屋外传'] }),
    catalogEntry(weekMediaId, '药屋本周重复', ['奇幻']),
    catalogEntry(90003, '本季其他作品', ['动作']),
    catalogEntry(90004, '药屋日名命中', ['奇幻'], { titleNative: '药屋の冒険' }),
  ];
  const state = submitQuery(createUiState(6), '药屋', items);
  const scope = deriveScope(items, state, catalog);

  assert.equal(scope.searchMode, true);
  assert.equal(scope.baseScope.length, 3);
  assert.equal(scope.displayed.length, 3);
  assert.deepEqual(
    scope.catalogBaseScope.map((it) => it.mediaId),
    [90001, 90002, 90004],
  );
  assert.deepEqual(scope.catalogDisplayed, scope.catalogBaseScope);
  assert.ok(scope.catalogDisplayed.every((it) => !('airingAt' in it) && !('weekday' in it)));

  // genre 同时过滤目录命中，但不改变 catalogBaseScope
  const withGenre = deriveScope(items, selectGenre(state, '悬疑'), catalog);
  assert.deepEqual(
    withGenre.catalogBaseScope.map((it) => it.mediaId),
    [90001, 90002, 90004],
  );
  assert.deepEqual(
    withGenre.catalogDisplayed.map((it) => it.mediaId),
    [90002],
  );
  // 本周命中不受目录影响（「药屋」+ 「悬疑」本周 3 条）
  assert.equal(withGenre.displayed.length, 3);

  // 非搜索模式：目录分组为空
  const dayScope = deriveScope(items, createUiState(6), catalog);
  assert.equal(dayScope.searchMode, false);
  assert.deepEqual(dayScope.catalogBaseScope, []);
  assert.deepEqual(dayScope.catalogDisplayed, []);

  // 省略 catalog / 传 null：行为与旧版一致（仅本周）
  for (const omitted of [undefined, null]) {
    const legacy = deriveScope(items, state, omitted);
    assert.deepEqual(legacy.baseScope, scope.baseScope);
    assert.deepEqual(legacy.displayed, scope.displayed);
    assert.deepEqual(legacy.catalogBaseScope, []);
    assert.deepEqual(legacy.catalogDisplayed, []);
  }
  // 纯函数：不修改输入
  assert.equal(catalog.length, 5);
});

test('getEmptyState：本周 0 命中但目录有命中时返回 null，两侧都空才显示空态', () => {
  const catalog = [catalogEntry(90001, '药屋已完结', ['奇幻'])];
  const state = submitQuery(createUiState(6), '不存在的本周关键词', items);
  // 目录条目仅用别名命中，使本周 displayed 为 0、catalogDisplayed 非空
  const catalogByAlias = [catalogEntry(90001, '本季其他', ['奇幻'], { aliases: ['不存在的本周关键词'] })];
  const scope = deriveScope(items, state, catalogByAlias);
  assert.equal(scope.displayed.length, 0);
  assert.equal(scope.catalogDisplayed.length, 1);

  const input = {
    items,
    baseScope: scope.baseScope,
    displayed: scope.displayed,
    catalogDisplayed: scope.catalogDisplayed,
    day: state.day,
    todayWeekday: 6,
    searchMode: scope.searchMode,
    submittedQuery: state.submittedQuery,
    genre: state.genre,
    next: { mode: 'all-aired', item: null },
  };
  assert.equal(getEmptyState(input), null);
  assert.deepEqual(getEmptyState({ ...input, catalogDisplayed: [] }), {
    key: 'search-empty',
    message: '没有找到与「不存在的本周关键词」匹配的作品。',
    actions: [{ label: '清除搜索', type: 'clear-search' }],
  });
  assert.deepEqual(getEmptyState({ ...input, catalogDisplayed: [], genre: '奇幻' }), {
    key: 'search-genre-empty',
    message: '没有找到同时符合「不存在的本周关键词」和「奇幻」的作品。',
    actions: [{ label: '清除搜索与筛选', type: 'clear-search-and-genre' }],
  });
  // 未传 catalogDisplayed 维持旧行为（本周有命中 → null；本周无命中 → 空态）
  assert.equal(getEmptyState({ ...input, catalogDisplayed: undefined, displayed: catalog }), null);
  assert.equal(getEmptyState({ ...input, catalogDisplayed: undefined }).key, 'search-empty');
  assert.equal(catalog.length, 1);
});

const emptyToday = makeScheduleDoc({ name: 'empty-today' });
const emptyWeek = makeScheduleDoc({ name: 'empty-week' });

/** 构造某日范围的空态输入（默认未搜索、类型全部）。 */
function emptyInput(overrides = {}) {
  const day = overrides.day ?? 6;
  const todayWeekday = overrides.todayWeekday ?? 6;
  const list = overrides.items ?? items;
  const genre = overrides.genre ?? '全部';
  const submittedQuery = overrides.submittedQuery ?? '';
  const searchMode = overrides.searchMode ?? submittedQuery.trim() !== '';
  const state = { day, genre, submittedQuery, query: submittedQuery, expanded: false, followToday: false };
  const scope = deriveScope(list, state);
  return {
    items: list,
    baseScope: scope.baseScope,
    displayed: scope.displayed,
    day,
    todayWeekday,
    searchMode,
    submittedQuery,
    genre,
    next: overrides.next ?? { mode: 'all-aired', item: null },
  };
}

test('六类空态优先顺序与合并动作', () => {
  // 1) 合法空周最高优先：即使 day 不是今天、即使处于搜索/筛选，也返回 empty-week 且无按钮
  const weekEmpty = getEmptyState(
    emptyInput({
      items: emptyWeek.items,
      day: 3,
      todayWeekday: 6,
      submittedQuery: '药屋',
      genre: '奇幻',
      next: { mode: 'empty-week', item: null },
    }),
  );
  assert.deepEqual(weekEmpty, {
    key: 'empty-week',
    message: '本周没有记录到放送。',
    detail: '可以稍后更新数据再试。',
    actions: [],
  });

  // 2) 今天为空 + 本周有下一部（empty-today：2026-12-14 周一，下一部周三 12.16 19:30）
  const nextItem = emptyToday.items.find((item) => item.weekday === 3);
  const todayEmptyNext = getEmptyState(
    emptyInput({
      items: emptyToday.items,
      day: 1,
      todayWeekday: 1,
      next: { mode: 'next', item: nextItem },
    }),
  );
  assert.deepEqual(todayEmptyNext, {
    key: 'today-empty-next',
    message: '今天没有新一集播出。',
    detail: `下一部在周三 12.16 19:30：《${nextItem.title}》。`,
    actions: [{ label: '查看周三放送', type: 'goto-next-day' }],
  });

  // 3) 今天为空 + 正在播出
  const airingItem = emptyToday.items.find((item) => item.weekday === 4);
  const todayEmptyAiring = getEmptyState(
    emptyInput({
      items: emptyToday.items,
      day: 1,
      todayWeekday: 1,
      next: { mode: 'airing', item: airingItem },
    }),
  );
  assert.equal(todayEmptyAiring.key, 'today-empty-airing');
  assert.equal(todayEmptyAiring.message, '今天没有新一集播出。');
  assert.match(todayEmptyAiring.detail, /^正在播出：《.+》/);
  assert.deepEqual(todayEmptyAiring.actions, [{ label: '查看周四放送', type: 'goto-next-day' }]);

  // 4) 今天为空 + 本周全部已播：完整句、无按钮
  const todayAllAired = getEmptyState(
    emptyInput({ items: emptyToday.items, day: 1, todayWeekday: 1, next: { mode: 'all-aired', item: null } }),
  );
  assert.deepEqual(todayAllAired, {
    key: 'today-empty-all-aired',
    message: '今天没有新一集播出。',
    detail: '本周更新已全部播出。',
    actions: [],
  });

  // 5) 其他日期为空 + 今天有更新 → 回到今天
  const dayEmptyToday = getEmptyState(
    emptyInput({ items: emptyToday.items, day: 1, todayWeekday: 3, next: { mode: 'all-aired', item: null } }),
  );
  assert.deepEqual(dayEmptyToday, {
    key: 'day-empty-today',
    message: '周一没有记录到放送。',
    detail: '今天还有 1 条更新。',
    actions: [{ label: '回到今天', type: 'goto-today' }],
  });

  // 6) 其他日期为空 + 今天也无更新 + 本周有下一部 → 查看下一部（goto-next-day）
  const dayEmptyNext = getEmptyState(
    emptyInput({
      items: emptyToday.items,
      day: 1,
      todayWeekday: 2,
      next: { mode: 'next', item: nextItem },
    }),
  );
  assert.deepEqual(dayEmptyNext, {
    key: 'day-empty-next',
    message: '周一没有记录到放送。',
    detail: `下一部在周三 12.16 19:30：《${nextItem.title}》。`,
    actions: [{ label: '查看下一部', type: 'goto-next-day' }],
  });

  // 7) 其他日期为空且无今天/下一部 → day-empty-filtered 的清除类型筛选
  const dayEmptyFiltered = getEmptyState(
    emptyInput({ items: emptyToday.items, day: 1, todayWeekday: 2, next: { mode: 'all-aired', item: null } }),
  );
  assert.equal(dayEmptyFiltered.key, 'day-empty-filtered');
  assert.equal(dayEmptyFiltered.message, '周一没有记录到放送。');
  assert.deepEqual(dayEmptyFiltered.actions, [{ label: '清除类型筛选', type: 'clear-genre' }]);

  // 8) 搜索无结果：只有“清除搜索”
  const searchEmpty = getEmptyState(emptyInput({ day: 6, todayWeekday: 6, submittedQuery: '不存在的关键词' }));
  assert.deepEqual(searchEmpty, {
    key: 'search-empty',
    message: '没有找到与「不存在的关键词」匹配的作品。',
    actions: [{ label: '清除搜索', type: 'clear-search' }],
  });

  // 9) 类型筛选无结果（周六 12 条中没有“动作”）→ 只有“清除类型筛选”
  const genreEmpty = getEmptyState(emptyInput({ day: 6, todayWeekday: 6, genre: '动作' }));
  assert.deepEqual(genreEmpty, {
    key: 'genre-empty',
    message: '周六没有「动作」类型的更新。',
    actions: [{ label: '清除类型筛选', type: 'clear-genre' }],
  });

  // 10) 搜索 + 类型无结果 → 仅一个“清除搜索与筛选”按钮（一次清两层）
  const bothEmpty = getEmptyState(
    emptyInput({ day: 6, todayWeekday: 6, submittedQuery: '药屋', genre: '奇幻' }),
  );
  assert.deepEqual(bothEmpty, {
    key: 'search-genre-empty',
    message: '没有找到同时符合「药屋」和「奇幻」的作品。',
    actions: [{ label: '清除搜索与筛选', type: 'clear-search-and-genre' }],
  });

  // 11) 有结果时返回 null
  assert.equal(getEmptyState(emptyInput({ day: 6, todayWeekday: 6 })), null);
  assert.equal(getEmptyState(emptyInput({ day: 6, todayWeekday: 6, submittedQuery: '药屋' })), null);

  // 12) 设计 §5.6：关键词本身 0 命中但已选类型时，genreActive 仍优先，使用合并空态
  //     与单一“清除搜索与筛选”动作（一次清两层），而不是“搜索无结果”
  const keyMissWithGenre = getEmptyState(
    emptyInput({ day: 6, todayWeekday: 6, submittedQuery: '不存在的关键词', genre: '奇幻' }),
  );
  assert.deepEqual(keyMissWithGenre, {
    key: 'search-genre-empty',
    message: '没有找到同时符合「不存在的关键词」和「奇幻」的作品。',
    actions: [{ label: '清除搜索与筛选', type: 'clear-search-and-genre' }],
  });

  // 纯函数：不修改输入
  assert.equal(emptyToday.items.length, 3);
});

test('关键词 0 命中 + 类型：合并空态优先于搜索空态，clear-search-and-genre 一次清两层', () => {
  const base = createUiState(6);
  const state = selectGenre(submitQuery(base, '不存在的关键词', items), '奇幻', items);
  const scope = deriveScope(items, state);
  assert.equal(scope.searchMode, true);
  assert.equal(scope.baseScope.length, 0); // 关键词本身 0 命中
  assert.equal(scope.displayed.length, 0);

  const input = {
    items,
    baseScope: scope.baseScope,
    displayed: scope.displayed,
    day: state.day,
    todayWeekday: 6,
    searchMode: scope.searchMode,
    submittedQuery: state.submittedQuery,
    genre: state.genre,
    next: { mode: 'all-aired', item: null },
  };
  assert.deepEqual(getEmptyState(input), {
    key: 'search-genre-empty',
    message: '没有找到同时符合「不存在的关键词」和「奇幻」的作品。',
    actions: [{ label: '清除搜索与筛选', type: 'clear-search-and-genre' }],
  });

  // 单一动作一次清掉搜索与类型两层，回到按日模式且 day 不变
  const cleared = clearSearchAndGenre(state);
  assert.deepEqual([cleared.day, cleared.query, cleared.submittedQuery, cleared.genre], [6, '', '', '全部']);
  const clearedScope = deriveScope(items, cleared);
  assert.equal(clearedScope.searchMode, false);
  assert.equal(clearedScope.displayed.length, 12);
  assert.equal(
    getEmptyState({ ...input, ...clearedScope, day: cleared.day, submittedQuery: '', genre: '全部', searchMode: false }),
    null,
  );

  // 未选类型时关键词 0 命中仍为 search-empty；纯函数不修改输入
  assert.deepEqual(getEmptyState({ ...input, genre: '全部' }), {
    key: 'search-empty',
    message: '没有找到与「不存在的关键词」匹配的作品。',
    actions: [{ label: '清除搜索', type: 'clear-search' }],
  });
  assert.equal(state.submittedQuery, '不存在的关键词');
  assert.equal(state.genre, '奇幻');
});

test('全局提示只显示最高优先级 3/4/5/6 且 stale 文案三分支', () => {
  const baseMeta = {
    generatedAt: '2026-12-19T11:00:00.000Z', // 北京时间 2026.12.19 19:00
    isStale: false,
    lastError: null,
    refreshing: false,
  };
  const err = { code: 'upstream_5xx', message: '数据源暂时不可用，请稍后再试。' };
  const idleRollover = { waiting: false, timedOut: false };
  const p3Text = '缓存还属于上一周，且自动更新失败：数据源暂时不可用，请稍后再试。你看到的是 2026.12.19 19:00 的数据。';
  const p5Text = '每天 04:00 的自动更新失败：数据源暂时不可用，请稍后再试。正在使用 2026.12.19 19:00 的数据。';

  // 优先级 3：isStale && lastError；不叠加 5 / 6
  const p3 = getGlobalNotice({
    meta: { ...baseMeta, isStale: true, lastError: err },
    refreshing: true,
    modalOpen: false,
    rollover: { waiting: true, timedOut: false },
  });
  assert.deepEqual(p3, { priority: 3, flag: '失败', text: p3Text });
  assert.deepEqual(
    getGlobalNotice({ meta: { ...baseMeta, isStale: true, lastError: { code: 'timeout', message: '数据源响应超时' } } }),
    {
      priority: 3,
      flag: '失败',
      text: '缓存还属于上一周，且自动更新失败：数据源响应超时。你看到的是 2026.12.19 19:00 的数据。',
    },
  );

  // 优先级 4 三分支：等待/刷新中、超时、否则可点击更新
  const staleMeta = { ...baseMeta, isStale: true };
  assert.deepEqual(
    getGlobalNotice({ meta: staleMeta, refreshing: false, modalOpen: true, rollover: { waiting: true, timedOut: false } }),
    { priority: 4, flag: '注意', text: '缓存还属于上一周，正在载入本周数据…' },
  );
  assert.deepEqual(
    getGlobalNotice({ meta: staleMeta, refreshing: true, modalOpen: false, rollover: idleRollover }),
    { priority: 4, flag: '注意', text: '缓存还属于上一周，正在载入本周数据…' },
  );
  assert.deepEqual(
    getGlobalNotice({ meta: staleMeta, refreshing: false, modalOpen: false, rollover: { waiting: false, timedOut: true } }),
    { priority: 4, flag: '注意', text: '缓存还属于上一周，等待新数据超时，可点击更新数据。' },
  );
  assert.deepEqual(
    getGlobalNotice({ meta: staleMeta, refreshing: false, modalOpen: false, rollover: idleRollover }),
    { priority: 4, flag: '注意', text: '缓存还属于上一周，可点击更新数据。' },
  );

  // 优先级 5：!isStale && lastError；即使手动刷新进行中也不叠加 6
  assert.deepEqual(
    getGlobalNotice({
      meta: { ...baseMeta, lastError: err },
      refreshing: true,
      modalOpen: false,
      rollover: idleRollover,
    }),
    { priority: 5, flag: '失败', text: p5Text },
  );

  // 优先级 6：refreshing && !modalOpen
  assert.deepEqual(
    getGlobalNotice({ meta: baseMeta, refreshing: true, modalOpen: false, rollover: idleRollover }),
    { priority: 6, flag: '注意', text: '正在更新数据，当前显示的是上次缓存。' },
  );
  assert.equal(
    getGlobalNotice({ meta: baseMeta, refreshing: true, modalOpen: true, rollover: idleRollover }),
    null,
  );

  // 正常：无提示
  assert.equal(
    getGlobalNotice({ meta: baseMeta, refreshing: false, modalOpen: false, rollover: idleRollover }),
    null,
  );
  assert.equal(getGlobalNotice({ meta: null, refreshing: true, modalOpen: false }), null);
  // 缺省 rollover 视作未等待未超时
  assert.deepEqual(getGlobalNotice({ meta: staleMeta, refreshing: false, modalOpen: false }), {
    priority: 4,
    flag: '注意',
    text: '缓存还属于上一周，可点击更新数据。',
  });
});
