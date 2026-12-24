import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_DURATION_MIN,
  sortItems,
  getAiringStatus,
  pickNextUp,
  buildNextUpView,
  buildNextQueue,
  getBoardProgress,
} from '../../shared/airing.js';
import {
  foldText,
  compactText,
  matchesItem,
  filterSearch,
  countGenres,
} from '../../shared/search.js';
import {
  formatEpisode,
  formatScore,
  formatDateDot,
  formatShortDate,
  formatDateTimeDot,
  formatClock,
  formatWeekdayDate,
  formatGenreList,
  formatDuration,
  formatTotalEpisodes,
  buildBangumiSearchUrl,
  buildDetailLinks,
} from '../../shared/format.js';

const at = (iso, duration = 24, extra = {}) => ({
  airingId: 1,
  mediaId: 100,
  episode: 1,
  title: '作品',
  duration,
  airingAt: Date.parse(iso) / 1000,
  ...extra,
});

test('状态四个边界精确且 duration 缺失/非正回退 30 分钟', () => {
  const start = Date.parse('2026-12-19T19:30:00+08:00'), sec = start / 1000;
  for (const duration of [null, 0, -5]) {
    assert.equal(getAiringStatus({ airingAt: sec, duration }, start - 3_600_000).kind, 'soon');
    assert.equal(getAiringStatus({ airingAt: sec, duration }, start - 3_600_001).kind, 'upcoming');
    assert.equal(getAiringStatus({ airingAt: sec, duration }, start - 1).kind, 'soon');
    assert.equal(getAiringStatus({ airingAt: sec, duration }, start).kind, 'airing');
    assert.equal(getAiringStatus({ airingAt: sec, duration }, start + 30 * 60_000 - 1).kind, 'airing');
    assert.equal(getAiringStatus({ airingAt: sec, duration }, start + 30 * 60_000).kind, 'ended');
    assert.deepEqual(
      [getAiringStatus({ airingAt: sec, duration }, start).alert, getAiringStatus({ airingAt: sec, duration }, start + 30 * 60_000).draft],
      [true, true],
    );
  }
  assert.equal(DEFAULT_DURATION_MIN, 30);

  // 显式正时长覆盖 30 分钟回退
  const s24 = { airingAt: sec, duration: 24 };
  assert.equal(getAiringStatus(s24, start + 24 * 60_000 - 1).kind, 'airing');
  assert.equal(getAiringStatus(s24, start + 24 * 60_000).kind, 'ended');
  const s90 = { airingAt: sec, duration: 90 };
  assert.equal(getAiringStatus(s90, start + 30 * 60_000).kind, 'airing');
  assert.equal(getAiringStatus(s90, start + 90 * 60_000 - 1).kind, 'airing');
  assert.equal(getAiringStatus(s90, start + 90 * 60_000).kind, 'ended');
  // 非法 duration 同样回退 30 分钟
  for (const duration of [undefined, Number.NaN, 'abc']) {
    assert.equal(getAiringStatus({ airingAt: sec, duration }, start + 30 * 60_000 - 1).kind, 'airing');
    assert.equal(getAiringStatus({ airingAt: sec, duration }, start + 30 * 60_000).kind, 'ended');
  }
});

test('状态标签、倒计时格式与粗粒度 ariaText', () => {
  const startMs = Date.parse('2026-12-19T19:30:00+08:00');
  const base = { airingAt: startMs / 1000 };
  const st = (nowMs, extra = {}) => getAiringStatus({ ...base, ...extra }, nowMs);

  const upcoming = st(startMs - 3_600_001);
  assert.deepEqual(upcoming, {
    kind: 'upcoming',
    label: '未播',
    countdown: '01:00:01',
    ariaText: '将于 19:30 播出',
    alert: false,
    draft: false,
  });
  assert.equal(st(startMs - 2 * 3_600_000).countdown, '02:00:00');
  assert.equal(st(startMs - 25 * 3_600_000).countdown, '1天 01:00:00');
  assert.equal(st(startMs - 25 * 3_600_000).kind, 'upcoming');
  // 规格 §2.4「超过 24 小时」：恰好 24h 仍用 HH:mm:ss，86401s 起才进入天分支
  assert.equal(st(startMs - 24 * 3_600_000).countdown, '24:00:00');
  assert.equal(st(startMs - (24 * 3_600_000 + 1000)).countdown, '1天 00:00:01');
  assert.equal(st(startMs - 49 * 3_600_000).countdown, '2天 01:00:00');
  // 未播阶段 ariaText 用开播时刻的北京时间 HH:mm，不含秒与倒计时
  assert.ok(!upcoming.ariaText.includes('00:00:01'));

  const soon = st(startMs - 3_600_000);
  assert.deepEqual(soon, {
    kind: 'soon',
    label: '即将开始',
    countdown: '01:00:00',
    ariaText: '即将开始',
    alert: true,
    draft: false,
  });
  const soonLastMs = st(startMs - 1);
  assert.equal(soonLastMs.kind, 'soon');
  assert.equal(soonLastMs.countdown, '00:00:01');

  const airing = st(startMs);
  assert.deepEqual(airing, {
    kind: 'airing',
    label: '正在播出',
    countdown: '30:00',
    ariaText: '正在播出',
    alert: true,
    draft: false,
  });
  assert.equal(st(startMs + 10 * 60_000).countdown, '20:00');
  assert.equal(st(startMs + 30 * 60_000 - 1).countdown, '00:01');
  assert.equal(st(startMs, { duration: 24 }).countdown, '24:00');
  assert.equal(st(startMs, { duration: 90 }).countdown, '90:00');

  const ended = st(startMs + 30 * 60_000);
  assert.deepEqual(ended, {
    kind: 'ended',
    label: '已播出',
    countdown: null,
    ariaText: '已播出',
    alert: false,
    draft: true,
  });

  // 跨 UTC 日期的开播时刻仍按北京时间给出 HH:mm（UTC 2026-12-20T16:05Z = 北京 12-21 00:05）
  const midnight = getAiringStatus(
    { airingAt: Date.parse('2026-12-21T00:05:00+08:00') / 1000, duration: 30 },
    Date.parse('2026-12-20T15:00:00+08:00'),
  );
  assert.equal(midnight.ariaText, '将于 00:05 播出');
});

test('sortItems 稳定排序且不修改输入', () => {
  const input = [
    { airingId: 5, mediaId: 10, airingAt: 200, episode: 2 },
    { airingId: 4, mediaId: 10, airingAt: 200, episode: null },
    { airingId: 3, mediaId: 10, airingAt: 200, episode: 1 },
    { airingId: 9, mediaId: 10, airingAt: 200, episode: 1 },
    { airingId: 1, mediaId: 20, airingAt: 200, episode: 1 },
    { airingId: 2, mediaId: 5, airingAt: 300, episode: null },
    { airingId: 0, mediaId: 99, airingAt: 100, episode: 0 },
    { airingId: 7, mediaId: 10, airingAt: 200 },
  ];
  const before = input.map((it) => it.airingId);
  const sorted = sortItems(input);
  assert.notEqual(sorted, input);
  assert.deepEqual(input.map((it) => it.airingId), before);
  assert.deepEqual(
    sorted.map((it) => it.airingId),
    [0, 3, 9, 5, 4, 7, 1, 2],
  );
  assert.deepEqual(sortItems([]), []);
  assert.deepEqual(sortItems(null), []);
});

test('下一部排除正在播出，无未来时回退最早结束的正在播出，再回退两句终态', () => {
  const now = Date.parse('2026-12-19T19:00:00+08:00');
  const future1 = at('2026-12-19T19:30:00+08:00', 24, { airingId: 10 });
  const future2 = at('2026-12-19T20:00:00+08:00', 24, { airingId: 11 });
  const airingLate = at('2026-12-19T18:40:00+08:00', 50, { airingId: 20 }); // 19:30 结束
  const airingEarly = at('2026-12-19T19:00:00+08:00', 20, { airingId: 21 }); // 恰在 now 开播，19:20 结束
  const ended = at('2026-12-19T17:00:00+08:00', 24, { airingId: 22 });

  // 有未来：正在播出的（含恰在 now 开播的）不进入下一部；按开播时间取最早
  const p1 = pickNextUp([ended, airingLate, future2, airingEarly, future1], now);
  assert.equal(p1.kind, 'next');
  assert.equal(p1.item.airingId, 10);
  assert.equal(p1.remainingMs, 30 * 60_000);

  // 恰在开播时刻：该条变为正在播出，下一部顺延
  const at1930 = Date.parse('2026-12-19T19:30:00+08:00');
  const p2 = pickNextUp([future1, future2], at1930);
  assert.equal(p2.kind, 'next');
  assert.equal(p2.item.airingId, 11);
  assert.equal(p2.remainingMs, 30 * 60_000);

  // 无未来 → 回退到最早结束的正在播出
  const p3 = pickNextUp([airingLate, airingEarly, ended], now);
  assert.equal(p3.kind, 'airing');
  assert.equal(p3.item.airingId, 21);
  assert.equal(p3.remainingMs, 20 * 60_000);

  // 结束时刻精确：now === end 即不再“正在播出”
  const p4 = pickNextUp([future1, airingLate, airingEarly], at1930);
  assert.equal(p4.kind, 'airing');
  assert.equal(p4.item.airingId, 10);
  assert.equal(p4.remainingMs, 24 * 60_000);

  // duration 缺失回退 30 分钟；结束时刻并列时按稳定排序（airingAt 升序）
  const airingNullDur = at('2026-12-19T18:50:00+08:00', null, { airingId: 30 }); // 19:20 结束
  const p6 = pickNextUp([airingEarly, airingNullDur], now);
  assert.equal(p6.kind, 'airing');
  assert.equal(p6.item.airingId, 30);
  assert.equal(p6.remainingMs, 20 * 60_000);

  // 既无未来也无正在播出 → 全部已播出
  const at2024 = Date.parse('2026-12-19T20:24:00+08:00');
  assert.deepEqual(pickNextUp([future1, future2], at2024), {
    kind: 'all-aired',
    item: null,
    remainingMs: null,
  });
  // 本周从无记录 → 空周
  assert.deepEqual(pickNextUp([], now), { kind: 'empty-week', item: null, remainingMs: null });
  assert.deepEqual(pickNextUp(null, now), { kind: 'empty-week', item: null, remainingMs: null });
});

test('buildNextUpView：next 最多 primary+4、airing 最多 2、共用 pickNextUp', () => {
  const now = Date.parse('2026-12-19T12:00:00+08:00');
  const futureItems = [];
  for (let i = 0; i < 7; i += 1) {
    futureItems.push(
      at(`2026-12-19T${String(13 + i).padStart(2, '0')}:00:00+08:00`, 24, {
        airingId: 100 + i,
        mediaId: 200 + i,
      }),
    );
  }

  const view = buildNextUpView(futureItems, now);
  assert.equal(view.mode, 'next');
  assert.equal(view.futureCount, 7);
  assert.equal(view.primary.airingId, 100);
  assert.equal(view.primary, pickNextUp(futureItems, now).item);
  assert.deepEqual(view.more.map((it) => it.airingId), [101, 102, 103, 104]);
  assert.equal(view.more.length, 4);

  // 恰好 5 条未来：primary + 4
  const five = buildNextUpView(futureItems.slice(0, 5), now);
  assert.equal(five.futureCount, 5);
  assert.equal(five.more.length, 4);

  // 2 条未来：primary + 1
  const two = buildNextUpView(futureItems.slice(0, 2), now);
  assert.equal(two.futureCount, 2);
  assert.equal(two.primary.airingId, 100);
  assert.deepEqual(two.more.map((it) => it.airingId), [101]);

  // 同一时刻的未来条目按 mediaId 升序进入 more
  const sameTime = [
    at('2026-12-19T18:00:00+08:00', 24, { airingId: 1, mediaId: 50 }),
    at('2026-12-19T18:00:00+08:00', 24, { airingId: 2, mediaId: 10 }),
    at('2026-12-19T18:00:00+08:00', 24, { airingId: 3, mediaId: 30 }),
  ];
  const tieView = buildNextUpView(sameTime, now);
  assert.deepEqual(tieView.more.map((it) => it.mediaId), [30, 50]);
  assert.equal(tieView.primary.mediaId, 10);

  // 无未来、有正在播出：airing 模式最多 2 条，按最早结束排序
  const a1 = at('2026-12-19T11:30:00+08:00', 60, { airingId: 201 }); // 12:30 结束
  const a2 = at('2026-12-19T11:50:00+08:00', 30, { airingId: 202 }); // 12:20 结束
  const a3 = at('2026-12-19T12:00:00+08:00', 40, { airingId: 203 }); // 12:40 结束
  const airingOnly = [a3, a1, a2];
  const airingView = buildNextUpView(airingOnly, now);
  assert.equal(airingView.mode, 'airing');
  assert.equal(airingView.futureCount, 0);
  assert.equal(airingView.primary.airingId, 202);
  assert.equal(airingView.primary, pickNextUp(airingOnly, now).item);
  assert.deepEqual(airingView.more.map((it) => it.airingId), [201]);

  // 全部已播出
  const allAired = buildNextUpView(futureItems, Date.parse('2026-12-20T00:00:00+08:00'));
  assert.deepEqual(allAired, { mode: 'all-aired', primary: null, more: [], futureCount: 0 });

  // 空周
  assert.deepEqual(buildNextUpView([], now), {
    mode: 'empty-week',
    primary: null,
    more: [],
    futureCount: 0,
  });
});

test('getBoardProgress 以 airingAt 与 now 比较计算真实进度', () => {
  const items = [
    at('2026-12-19T10:00:00+08:00'),
    at('2026-12-19T11:00:00+08:00'),
    at('2026-12-19T12:00:00+08:00'),
    at('2026-12-19T13:00:00+08:00'),
  ];
  assert.deepEqual(getBoardProgress(items, Date.parse('2026-12-19T09:59:59.999+08:00')), {
    pastCount: 0,
    total: 4,
    ratio: 0,
  });
  // now === airingAt 视为已开播（与 pickNextUp/getAiringStatus 一致）
  assert.deepEqual(getBoardProgress(items, Date.parse('2026-12-19T12:00:00+08:00')), {
    pastCount: 3,
    total: 4,
    ratio: 0.75,
  });
  assert.deepEqual(getBoardProgress(items, Date.parse('2026-12-19T13:00:00+08:00')), {
    pastCount: 4,
    total: 4,
    ratio: 1,
  });
  assert.deepEqual(getBoardProgress([], Date.parse('2026-12-19T13:00:00+08:00')), {
    pastCount: 0,
    total: 0,
    ratio: 0,
  });
  assert.deepEqual(getBoardProgress(null, 0), { pastCount: 0, total: 0, ratio: 0 });
});

test('搜索折叠/紧凑匹配中文、原名、英文、别名并保持稳定顺序', () => {
  assert.equal(foldText('  ＳＴＥＩＮＳ；ＧＡＴＥ  '), 'steins;gate');
  assert.equal(foldText('Re:Zero'), 're:zero');
  assert.equal(foldText(null), '');
  assert.equal(foldText(undefined), '');
  assert.equal(compactText('Re:Zero - 从零开始的异世界生活'), 'rezero从零开始的异世界生活');
  assert.equal(compactText('ＳＴＥＩＮＳ；ＧＡＴＥ'), 'steinsgate');
  assert.equal(compactText('药屋少女 的 呢喃！'), '药屋少女的呢喃');
  assert.equal(compactText('★☆♪'), '');
  assert.equal(compactText(null), '');

  const kusuri = {
    title: '药屋少女的呢喃',
    titleNative: '薬屋のひとりごと',
    titleRomaji: 'Kusuriya no Hitorigoto',
    titleEnglish: 'The Apothecary Diaries',
    aliases: ['药屋少女', '药师少女的独语'],
    description: '宫廷推理',
    studios: ['TOHO animation'],
    genres: ['悬疑'],
  };
  // 中文标题 / 别名 / 原名 / 罗马字 / 英文（大小写不敏感）
  for (const q of ['药屋', '药屋少女', '的呢喃', '薬屋', 'ひとりごと', 'kusuriya', 'HITORIGOTO', 'apothecary', 'APOTHECARY DIARIES', '药师少女']) {
    assert.equal(matchesItem(kusuri, q), true, `应命中：${q}`);
  }
  // 折叠或紧凑任一命中即可（标点/空格差异）
  assert.equal(matchesItem(kusuri, 'apothec ary'), true);
  assert.equal(matchesItem(kusuri, 'ｋｕｓｕｒｉｙａ'), true);
  assert.equal(
    matchesItem({ title: 'Re:Zero kara Hajimeru Isekai Seikatsu', aliases: [] }, 're zero'),
    true,
  );
  // 不搜简介、制作公司、类型
  for (const q of ['宫廷', 'TOHO', '悬疑', '不存在']) {
    assert.equal(matchesItem(kusuri, q), false, `不应命中：${q}`);
  }
  // 空查询匹配全部；缺失字段不报错
  assert.equal(matchesItem(kusuri, ''), true);
  assert.equal(matchesItem(kusuri, '   '), true);
  assert.equal(matchesItem({ title: '药屋少女的呢喃' }, '药屋'), true);
  assert.equal(matchesItem({ title: '药屋少女的呢喃', aliases: null, titleEnglish: null }, '药屋'), true);
  assert.equal(matchesItem({ title: '药屋少女的呢喃' }, '药屋少女'), true);
  assert.equal(matchesItem(null, '药屋'), false);

  // filterSearch 保持输入顺序
  const a = { id: 'a', title: '药屋少女的呢喃', titleNative: '', titleRomaji: '', titleEnglish: null, aliases: [] };
  const b = { id: 'b', title: '葬送的芙莉莲', titleNative: '', titleRomaji: '', titleEnglish: null, aliases: [] };
  const c = { id: 'c', title: '别的作品', titleNative: '', titleRomaji: '', titleEnglish: null, aliases: ['药屋少女'] };
  const input = [b, a, c, b];
  const filtered = filterSearch(input, '药屋');
  assert.notEqual(filtered, input);
  assert.deepEqual(filtered.map((it) => it.id), ['a', 'c']);
  assert.deepEqual(filterSearch(input, '').map((it) => it.id), ['b', 'a', 'c', 'b']);
  assert.deepEqual(filterSearch([], '药屋'), []);
  assert.deepEqual(filterSearch(null, '药屋'), []);
});

test('countGenres 全周频次降序、并列字典序、同条去重', () => {
  const items = [
    { genres: ['奇幻', '冒险'] },
    { genres: ['奇幻', '恋爱'] },
    { genres: ['冒险', '机甲'] },
    { genres: ['奇幻', '奇幻'] },
    { genres: ['科幻'] },
    { genres: [] },
    {},
    { genres: null },
  ];
  const counts = countGenres(items);
  // 奇幻 3、冒险 2；并列 1 条按中文标签 Unicode 码点字典序：恋爱(604B) < 机甲(673A) < 科幻(79D1)
  assert.deepEqual(counts, [
    { label: '奇幻', count: 3 },
    { label: '冒险', count: 2 },
    { label: '恋爱', count: 1 },
    { label: '机甲', count: 1 },
    { label: '科幻', count: 1 },
  ]);
  assert.deepEqual(countGenres([]), []);
  assert.deepEqual(countGenres(null), []);

  // 全部并列时按码点升序：奇(5947) < 恋(604B) < 机(673A) < 科(79D1)
  assert.deepEqual(
    countGenres([{ genres: ['科幻'] }, { genres: ['机甲'] }, { genres: ['恋爱'] }, { genres: ['奇幻'] }]),
    [
      { label: '奇幻', count: 1 },
      { label: '恋爱', count: 1 },
      { label: '机甲', count: 1 },
      { label: '科幻', count: 1 },
    ],
  );
});

test('格式与详情外链回退', () => {
  assert.equal(formatEpisode(null), '话数未定');
  assert.equal(formatEpisode(0), '第 0 话');
  assert.equal(formatEpisode(8), '第 8 话');
  assert.equal(formatScore(null), '');
  assert.equal(formatScore(84), '8.4');
  assert.equal(formatEpisode(undefined), '话数未定');
  const links = buildDetailLinks({ siteUrl: 'https://anilist.co/anime/1', title: '药屋', bangumiUrl: null, officialSite: null });
  assert.equal(links.bangumi, 'https://bgm.tv/subject_search/%E8%8D%AF%E5%B1%8B?cat=2');
  assert.equal(links.bangumiIsSearch, true);
  assert.equal(links.official, null);
  assert.equal(links.anilist, 'https://anilist.co/anime/1');
});

test('日期、时钟、类型、时长与总话数格式', () => {
  assert.equal(formatEpisode(12), '第 12 话');
  assert.equal(formatEpisode(Number.NaN), '话数未定');
  assert.equal(formatScore(0), '0.0');
  assert.equal(formatScore(100), '10.0');
  assert.equal(formatScore(undefined), '');
  assert.equal(formatScore(Number.NaN), '');

  assert.equal(formatDateDot('2026-12-19'), '2026.12.19');
  assert.equal(formatDateDot('2027-01-03'), '2027.01.03');
  assert.equal(formatDateDot(''), '');
  assert.equal(formatDateDot(null), '');
  assert.equal(formatDateDot('2026-12'), '');

  assert.equal(formatShortDate('2026-12-19'), '12.19');
  assert.equal(formatShortDate('2027-01-03'), '01.03');
  assert.equal(formatShortDate(''), '');
  assert.equal(formatShortDate(null), '');
  assert.equal(formatShortDate('bad'), '');

  assert.equal(formatDateTimeDot('2026-12-19T11:30:00.000Z'), '2026.12.19 19:30');
  assert.equal(formatDateTimeDot(Date.parse('2026-12-19T19:30:00+08:00')), '2026.12.19 19:30');
  assert.equal(formatDateTimeDot('2026-12-31T16:00:00.000Z'), '2027.01.01 00:00');
  assert.equal(formatDateTimeDot(null), '');
  assert.equal(formatDateTimeDot(undefined), '');
  assert.equal(formatDateTimeDot('bad'), '');

  assert.equal(formatClock(Date.parse('2026-12-19T19:30:45+08:00')), '19:30:45');
  assert.equal(formatClock(Date.parse('2026-12-19T19:30:45+08:00'), false), '19:30');
  assert.equal(formatClock('2026-12-19T11:30:45.000Z'), '19:30:45');
  assert.equal(formatClock(Date.parse('2026-12-19T09:05:07+08:00')), '09:05:07');
  assert.equal(formatClock(null), '');
  assert.equal(formatClock('bad'), '');

  assert.equal(formatWeekdayDate(6, '2026-12-19'), '周六 12.19');
  assert.equal(formatWeekdayDate(1, '2026-12-14'), '周一 12.14');
  assert.equal(formatWeekdayDate(7, '2027-01-03'), '周日 01.03');
  assert.equal(formatWeekdayDate(0, '2026-12-19'), '12.19');
  assert.equal(formatWeekdayDate(6, ''), '周六');
  assert.equal(formatWeekdayDate(8, ''), '');

  assert.equal(formatGenreList(['奇幻', '冒险', '恋爱', '日常']), '奇幻 / 冒险 / 恋爱');
  assert.equal(formatGenreList(['奇幻', '冒险'], 5), '奇幻 / 冒险');
  assert.equal(formatGenreList(['奇幻', '奇幻', '冒险']), '奇幻 / 冒险');
  assert.equal(formatGenreList([' 奇幻 ', '', '冒险'], 3), '奇幻 / 冒险');
  assert.equal(formatGenreList([]), '');
  assert.equal(formatGenreList(null), '');
  assert.equal(formatGenreList(undefined), '');
  assert.equal(formatGenreList(['奇幻'], 0), '');
  assert.equal(formatGenreList(['奇幻', '冒险', '恋爱', '日常'], Number.POSITIVE_INFINITY), '奇幻 / 冒险 / 恋爱 / 日常');

  assert.equal(formatDuration(24), '24 分钟');
  assert.equal(formatDuration(90), '90 分钟');
  assert.equal(formatDuration(null), '未标注');
  assert.equal(formatDuration(undefined), '未标注');
  assert.equal(formatDuration(0), '未标注');
  assert.equal(formatDuration(-5), '未标注');

  assert.equal(formatTotalEpisodes(12), '共 12 话');
  assert.equal(formatTotalEpisodes(1), '共 1 话');
  assert.equal(formatTotalEpisodes(null), '话数未定');
  assert.equal(formatTotalEpisodes(undefined), '话数未定');
  assert.equal(formatTotalEpisodes(0), '话数未定');
  assert.equal(formatTotalEpisodes(-1), '话数未定');
});

test('buildBangumiSearchUrl 与 buildDetailLinks 的 URL 白名单', () => {
  assert.equal(buildBangumiSearchUrl('药屋'), 'https://bgm.tv/subject_search/%E8%8D%AF%E5%B1%8B?cat=2');
  assert.equal(
    buildBangumiSearchUrl('Re:Zero 1/2'),
    `https://bgm.tv/subject_search/${encodeURIComponent('Re:Zero 1/2')}?cat=2`,
  );
  assert.equal(buildBangumiSearchUrl('Re:Zero 1/2'), 'https://bgm.tv/subject_search/Re%3AZero%201%2F2?cat=2');

  // 有真实 Bangumi 条目：直接用，不再搜索
  assert.deepEqual(
    buildDetailLinks({
      siteUrl: 'https://anilist.co/anime/123',
      mediaId: 123,
      title: '药屋少女的呢喃',
      bangumiUrl: 'https://bgm.tv/subject/12345',
      officialSite: 'https://example.com/',
    }),
    {
      anilist: 'https://anilist.co/anime/123',
      bangumi: 'https://bgm.tv/subject/12345',
      bangumiIsSearch: false,
      official: 'https://example.com/',
    },
  );

  // officialSite 允许 http/https
  assert.equal(
    buildDetailLinks({ siteUrl: 'https://anilist.co/anime/1', title: 'x', officialSite: 'http://example.com/' }).official,
    'http://example.com/',
  );

  // 非 http/https 一律丢弃；bangumiUrl 不合格时回退搜索
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://example.com/', '/relative', 'not a url']) {
    const links = buildDetailLinks({
      siteUrl: bad,
      title: '药屋',
      bangumiUrl: bad,
      officialSite: bad,
    });
    assert.equal(links.anilist, null, bad);
    assert.equal(links.official, null, bad);
    assert.equal(links.bangumiIsSearch, true, bad);
    assert.equal(links.bangumi, 'https://bgm.tv/subject_search/%E8%8D%AF%E5%B1%8B?cat=2', bad);
  }

  // siteUrl 缺失但 mediaId 存在 → 固定模板回退
  assert.equal(buildDetailLinks({ mediaId: 42, title: 'x' }).anilist, 'https://anilist.co/anime/42');

  // 空输入安全
  assert.deepEqual(buildDetailLinks(null), {
    anilist: null,
    bangumi: null,
    bangumiIsSearch: false,
    official: null,
  });
});

test('buildNextQueue 跳过状态带主项并最多返回 5 条', () => {
  const now = Date.parse('2026-12-19T10:00:00+08:00');
  const futureItems = Array.from({ length: 8 }, (_, i) => ({
    airingId: i + 1,
    mediaId: i + 101,
    airingAt: Math.floor(now / 1000) + (i + 1) * 3600,
    episode: i + 1,
  }));
  const q = buildNextQueue(futureItems, now, 5);
  assert.equal(q.mode, 'next');
  assert.equal(q.primary?.airingId, 1);
  assert.deepEqual(q.queue.map((it) => it.airingId), [2, 3, 4, 5, 6]);
  assert.equal(q.futureCount, 8);
  assert.deepEqual(buildNextQueue(futureItems, now + 20 * 3600 * 1000, 5).queue, []);
});
