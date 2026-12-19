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
