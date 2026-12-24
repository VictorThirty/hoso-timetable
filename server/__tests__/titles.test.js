/**
 * Task 1：中文标题库数据契约、解析、转换合并、刷新重读与覆盖率辅助的离线测试。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  parseTitleLibrary,
  loadTitleEntries,
  collectNonChineseTitles,
  isNonChineseTitle,
} from '../lib/titles.js';
import { collectMissingDescriptions } from '../lib/descriptions.js';
import { mergeSeasonEntries } from '../lib/season-entries.js';
import { buildFetchSchedule } from '../runtime.js';
import { buildBangumiIndex, transformSchedule } from '../lib/transform.js';
import { validateScheduleDoc } from '../lib/schema.js';
import {
  makeBaseWeek,
  makeRawAiring,
  makeScheduleDoc,
} from '../../test/fixtures/schedule-fixtures.js';

const NOW_ISO = '2026-12-19T19:00:00+08:00';
const NOW_MS = Date.parse(NOW_ISO);

const VALID_SELF = Object.freeze({
  title: '暗黑召唤师',
  source: 'self',
  sourceUrl: null,
});
const VALID_WEB = Object.freeze({
  title: '暗黑召唤师',
  source: 'web',
  sourceUrl: 'https://example.com/anime/1',
});

/** 搭最小 transformSchedule 输入：3 行，mediaId 211877 / 900001 / 900002。 */
function buildDoc(overrides = {}) {
  const week = makeBaseWeek(NOW_ISO);
  const at = (iso) => Date.parse(iso) / 1000;
  const rows = [
    makeRawAiring({
      id: 910001,
      mediaId: 211877,
      episode: 1,
      airingAt: at('2026-12-19T19:30:00+08:00'),
      media: {
        id: 211877,
        title: {
          native: '彼女の友達',
          romaji: 'Kanojo no Tomodachi',
          english: 'Her Friend',
        },
        description: '<p>English original synopsis.</p>',
      },
    }),
    makeRawAiring({
      id: 910002,
      mediaId: 900001,
      episode: 1,
      airingAt: at('2026-12-19T20:30:00+08:00'),
    }),
    makeRawAiring({
      id: 910003,
      mediaId: 900002,
      episode: 1,
      airingAt: at('2026-12-19T21:30:00+08:00'),
    }),
  ];
  const { doc } = transformSchedule({
    rawSchedules: rows,
    seasonMediaIds: [],
    week,
    bangumiIndex: buildBangumiIndex({ items: [] }),
    bangumiSource: {
      mode: 'none',
      version: null,
      fetchedAt: null,
      fallbacks: { remote: false, cache: false, bundled: false },
    },
    nowMs: NOW_MS,
    fetchedAt: new Date(NOW_MS).toISOString(),
    requests: 0,
    ...overrides,
  });
  return doc;
}

test('parseTitleLibrary 接受合法条目：errors 为空，标题 trim 后入库，self 缺省 URL 归一为 null', () => {
  const raw = {
    version: 1,
    entries: {
      '218217': { title: '暗黑召唤师', source: 'self', sourceUrl: null },
      '218218': { title: '  另一种中文  ', source: 'self' },
      '218219': { title: '网页中文名', source: 'web', sourceUrl: 'https://example.com/a?b=1' },
    },
  };
  const { entries, errors } = parseTitleLibrary(raw);
  assert.deepEqual(errors, []);
  assert.equal(entries['218217'].title, '暗黑召唤师');
  assert.deepEqual(entries['218217'], {
    title: '暗黑召唤师',
    source: 'self',
    sourceUrl: null,
  });
  assert.deepEqual(entries['218218'], {
    title: '另一种中文',
    source: 'self',
    sourceUrl: null,
  });
  assert.equal(entries['218219'].sourceUrl, 'https://example.com/a?b=1');
});

test('parseTitleLibrary 拒绝非对象/版本不符/entries 非对象', () => {
  for (const bad of [null, undefined, 'x', 42, true, []]) {
    const res = parseTitleLibrary(bad);
    assert.deepEqual(res.entries, {});
    assert.ok(res.errors.length > 0, `应拒绝 ${String(bad)}`);
  }

  const v2 = parseTitleLibrary({ version: 2, entries: { '218217': VALID_SELF } });
  assert.deepEqual(v2.entries, {});
  assert.ok(v2.errors.some((e) => e.includes('version')));

  const stringVersion = parseTitleLibrary({ version: '1', entries: { '218217': VALID_SELF } });
  assert.deepEqual(stringVersion.entries, {});
  assert.ok(stringVersion.errors.some((e) => e.includes('version')));

  const noVersion = parseTitleLibrary({ entries: { '218217': VALID_SELF } });
  assert.deepEqual(noVersion.entries, {});
  assert.ok(noVersion.errors.length > 0);

  const badEntries = parseTitleLibrary({ version: 1, entries: [] });
  assert.deepEqual(badEntries.entries, {});
  assert.ok(badEntries.errors.some((e) => e.includes('entries')));

  const noEntries = parseTitleLibrary({ version: 1 });
  assert.deepEqual(noEntries.entries, {});
  assert.ok(noEntries.errors.length > 0);
});

test('parseTitleLibrary 逐条拒绝非法条目并记录含 mediaId 与原因的 errors', () => {
  const badEntries = [
    { label: 'mediaId 非纯数字', key: 'abc', entry: VALID_SELF, reason: 'mediaId' },
    { label: 'mediaId 为负', key: '-5', entry: VALID_SELF, reason: 'mediaId' },
    { label: 'mediaId 为小数', key: '1.5', entry: VALID_SELF, reason: 'mediaId' },
    { label: '条目不是对象', key: '200001', entry: 'oops', reason: '对象' },
    { label: 'title 空白', key: '200002', entry: { ...VALID_SELF, title: '  ' }, reason: 'title' },
    { label: 'title 缺失', key: '200003', entry: { source: 'self', sourceUrl: null }, reason: 'title' },
    {
      label: 'title 纯英文',
      key: '200004',
      entry: { ...VALID_SELF, title: 'Ghost Meets Gal!' },
      reason: 'title',
    },
    {
      label: 'title 纯假名',
      key: '200005',
      entry: { ...VALID_SELF, title: 'ゲルぴよ' },
      reason: 'title',
    },
    {
      label: 'title 混入假名（无汉字）',
      key: '200006',
      entry: { ...VALID_SELF, title: 'ぷちきゅあ Dolls' },
      reason: 'title',
    },
    {
      label: 'title 含汉字但混入假名',
      key: '200007',
      entry: { ...VALID_SELF, title: '中文ぷち' },
      reason: '假名',
    },
    {
      label: 'source 不在枚举',
      key: '200008',
      entry: { ...VALID_SELF, source: 'bilibili' },
      reason: 'source',
    },
    {
      label: 'source 缺失',
      key: '200009',
      entry: { title: '中文标题', sourceUrl: null },
      reason: 'source',
    },
    {
      label: '非 self 无 URL',
      key: '200010',
      entry: { title: '中文标题', source: 'zhwiki', sourceUrl: null },
      reason: 'sourceUrl',
    },
    {
      label: '非 self URL 缺失字段',
      key: '200011',
      entry: { title: '中文标题', source: 'moegirl' },
      reason: 'sourceUrl',
    },
    {
      label: 'self 带 URL',
      key: '200012',
      entry: { ...VALID_SELF, sourceUrl: 'https://example.com/x' },
      reason: 'sourceUrl',
    },
    {
      label: 'web 带 javascript URL',
      key: '200013',
      entry: { ...VALID_WEB, sourceUrl: 'javascript:alert(1)' },
      reason: 'sourceUrl',
    },
    {
      label: 'self 带 javascript URL',
      key: '200014',
      entry: { ...VALID_SELF, sourceUrl: 'javascript:alert(1)' },
      reason: 'sourceUrl',
    },
    {
      label: '无主机 https URL',
      key: '200015',
      entry: { ...VALID_WEB, sourceUrl: 'https:///path' },
      reason: 'sourceUrl',
    },
  ];

  const rawEntries = { '200000': { ...VALID_SELF } };
  for (const c of badEntries) rawEntries[c.key] = c.entry;

  const { entries, errors } = parseTitleLibrary({ version: 1, entries: rawEntries });
  assert.deepEqual(Object.keys(entries), ['200000']);
  for (const c of badEntries) {
    assert.equal(c.key in entries, false, `${c.label} 不应出现在 entries`);
    assert.ok(
      errors.some((e) => e.includes(c.key) && e.includes(c.reason)),
      `${c.label} 应记录含 mediaId 与原因的 error；实际：${errors.join(' ; ')}`,
    );
  }
  assert.equal(errors.length, badEntries.length);
});

test('parseTitleLibrary 拒绝无主机 http(s) URL（https:///path），合法 URL 照常通过', () => {
  const raw = {
    version: 1,
    entries: {
      '300001': { title: '无主机 https', source: 'web', sourceUrl: 'https:///path' },
      '300002': { title: '无主机 http', source: 'zhwiki', sourceUrl: 'http:///path' },
      '300003': { title: '合法 https', source: 'web', sourceUrl: 'https://example.com/path' },
      '300004': { title: '合法 http', source: 'zhwiki', sourceUrl: 'http://example.com' },
    },
  };
  const { entries, errors } = parseTitleLibrary(raw);

  assert.equal('300001' in entries, false, 'https:///path 不应出现在 entries');
  assert.ok(
    errors.some((e) => e.includes('300001') && e.includes('sourceUrl')),
    `https:///path 应记录含 mediaId 与 sourceUrl 的 error；实际：${errors.join(' ; ')}`,
  );
  assert.equal('300002' in entries, false, 'http:///path 不应出现在 entries');
  assert.ok(
    errors.some((e) => e.includes('300002') && e.includes('sourceUrl')),
    `http:///path 应记录含 mediaId 与 sourceUrl 的 error；实际：${errors.join(' ; ')}`,
  );

  assert.equal(entries['300003'].sourceUrl, 'https://example.com/path');
  assert.equal(entries['300004'].sourceUrl, 'http://example.com');
  assert.deepEqual(Object.keys(entries).sort(), ['300003', '300004']);
  assert.equal(errors.length, 2);
});

test('loadTitleEntries：缺失/坏 JSON/版本不符返回空对象，合法文件返回 entries，非法条目被丢弃', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hoso-title-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  assert.deepEqual(loadTitleEntries(path.join(dir, 'missing.json')), {});

  const badJson = path.join(dir, 'bad.json');
  writeFileSync(badJson, '{bad json', 'utf8');
  assert.deepEqual(loadTitleEntries(badJson), {});

  const wrongVersion = path.join(dir, 'v2.json');
  writeFileSync(
    wrongVersion,
    JSON.stringify({ version: 2, entries: { '218217': VALID_SELF } }),
    'utf8',
  );
  assert.deepEqual(loadTitleEntries(wrongVersion), {});

  const good = path.join(dir, 'good.json');
  writeFileSync(
    good,
    JSON.stringify({
      version: 1,
      entries: {
        '218217': { title: '暗黑召唤师', source: 'self', sourceUrl: null },
      },
    }),
    'utf8',
  );
  assert.deepEqual(loadTitleEntries(good), {
    '218217': { title: '暗黑召唤师', source: 'self', sourceUrl: null },
  });

  const mixed = path.join(dir, 'mixed.json');
  writeFileSync(
    mixed,
    JSON.stringify({
      version: 1,
      entries: {
        '1': { title: '合法中文', source: 'self', sourceUrl: null },
        '2': { title: 'English only', source: 'self', sourceUrl: null },
      },
    }),
    'utf8',
  );
  assert.deepEqual(Object.keys(loadTitleEntries(mixed)), ['1']);

  assert.deepEqual(loadTitleEntries(undefined), loadTitleEntries());
});

test('transformSchedule 合并中文标题：命中项 title 被覆盖，其余字段逐字段不变且通过 schema', () => {
  const base = buildDoc();
  const doc = buildDoc({
    titleLibrary: {
      '900001': { title: '中文标题甲', source: 'self', sourceUrl: null },
      '900099': { title: '库里多出的条目', source: 'self', sourceUrl: null },
    },
  });

  assert.equal(doc.items.length, 3);
  const baseHit = base.items.find((it) => it.mediaId === 900001);
  const hit = doc.items.find((it) => it.mediaId === 900001);
  const baseMiss = base.items.find((it) => it.mediaId === 900002);
  const miss = doc.items.find((it) => it.mediaId === 900002);

  assert.equal(hit.title, '中文标题甲');
  for (const field of ['titleNative', 'titleRomaji', 'titleEnglish', 'aliases', 'titleFromBangumi']) {
    assert.deepEqual(hit[field], baseHit[field], `${field} 应保持原值`);
  }
  assert.equal(miss.title, baseMiss.title);
  assert.equal(
    doc.items.find((it) => it.mediaId === 211877).title,
    base.items.find((it) => it.mediaId === 211877).title,
  );
  assert.deepEqual(validateScheduleDoc(doc), { ok: true, errors: [] });
});

test('旧数据兼容：不传 titleLibrary 与传空对象时 items 逐字段深度相等，旧夹具通过 schema', () => {
  const base = buildDoc();
  const empty = buildDoc({ titleLibrary: {} });
  assert.deepEqual(empty.items, base.items);

  const fixture = makeScheduleDoc({ name: 'ready' });
  assert.deepEqual(validateScheduleDoc(fixture), { ok: true, errors: [] });
});

test('isNonChineseTitle：日文汉字与假名混排也算非中文，纯中文与纯英文字母按规则判定', () => {
  // 「含汉字」曾经被误当作「已是中文」，导致 217782 等混合标题漏检
  for (const title of [
    '彼女の友達 ミニアニメ劇場',
    '猫猫のひとりごと 第3期',
    'ちびゴジラの逆襲 シーズン4',
    '帰還者の魔法は特別です 第2期',
    'ホタルの嫁入り ちょいたし',
    'ゆるゆる図鑑',
    'Ghost Meets Gal!',
    '',
    undefined,
  ]) {
    assert.equal(isNonChineseTitle(title), true, `${String(title)} 应判定为非中文`);
  }
  for (const title of ['暗黑召唤师', '凝胶小鸡 第二季', '拜托了偶像公主']) {
    assert.equal(isNonChineseTitle(title), false, `${title} 应判定为中文`);
  }
});

test('collectNonChineseTitles 覆盖日文汉字＋假名混排标题，库命中后不再缺失', () => {
  const doc = {
    items: [
      { mediaId: 217782, title: '彼女の友達 ミニアニメ劇場', titleNative: '彼女の友達 ミニアニメ劇場', titleRomaji: 'Kanojo no Tomodachi Mini Anime Gekijou', titleEnglish: "My Girlfriend's Friend Mini Anime" },
      { mediaId: 218532, title: '猫猫のひとりごと 第3期', titleNative: '猫猫のひとりごと 第3期', titleRomaji: 'Maomao no Hitorigoto 3rd Season', titleEnglish: '' },
      { mediaId: 206523, title: '拜托了偶像公主', titleNative: 'おねがいアイプリ', titleRomaji: 'Ongai Idol Pretty Cure', titleEnglish: '' },
    ],
  };
  const entries = {
    '217782': { title: '女友的朋友 迷你动画剧场', source: 'self', sourceUrl: null },
  };
  assert.deepEqual(collectNonChineseTitles(doc, entries).map((m) => m.mediaId), [218532]);
  assert.deepEqual(collectNonChineseTitles(doc, {}).map((m) => m.mediaId), [217782, 218532]);
});

test('collectNonChineseTitles：仅返回 title 非中文且库未收录的作品，升序、去重、带出原名字段', () => {
  const doc = {
    items: [
      { mediaId: 30, title: 'C', titleNative: 'C 原名', titleRomaji: 'C Roma', titleEnglish: 'C Eng' },
      { mediaId: 10, title: 'A', titleNative: 'A 原名', titleRomaji: 'A Roma', titleEnglish: 'A Eng' },
      { mediaId: 20, title: '中文标题', titleNative: 'B 原名', titleRomaji: 'B Roma', titleEnglish: 'B Eng' },
      { mediaId: 10, title: 'A2', titleNative: 'A 原名', titleRomaji: 'A Roma', titleEnglish: 'A Eng' },
      { mediaId: 40, title: 'D', titleNative: 'D 原名', titleRomaji: 'D Roma', titleEnglish: 'D Eng' },
      { mediaId: 50, title: 'E', titleNative: 'E 原名', titleRomaji: 'E Roma', titleEnglish: 'E Eng' },
    ],
  };
  const entries = {
    '40': { title: 'D 中文', source: 'self', sourceUrl: null },
    '50': { title: 'No Han', source: 'self', sourceUrl: null },
    '999': { title: '库里多出', source: 'self', sourceUrl: null },
  };

  const missing = collectNonChineseTitles(doc, entries);
  assert.deepEqual(missing, [
    { mediaId: 10, title: 'A', titleNative: 'A 原名', titleRomaji: 'A Roma', titleEnglish: 'A Eng' },
    { mediaId: 30, title: 'C', titleNative: 'C 原名', titleRomaji: 'C Roma', titleEnglish: 'C Eng' },
    { mediaId: 50, title: 'E', titleNative: 'E 原名', titleRomaji: 'E Roma', titleEnglish: 'E Eng' },
  ]);

  const allMissing = collectNonChineseTitles(doc, {});
  assert.deepEqual(allMissing.map((m) => m.mediaId), [10, 30, 40, 50]);

  assert.deepEqual(collectNonChineseTitles({ items: [] }, entries), []);
  assert.deepEqual(collectNonChineseTitles(null, null), []);
  assert.deepEqual(collectNonChineseTitles({ items: 'nope' }, entries), []);
});

test('collectNonChineseTitles 覆盖 catalog：仅存在于 catalog 的非中文标题（含汉字＋假名混排）也被收集', () => {
  const doc = {
    items: [
      { mediaId: 10, title: '中文周番', titleNative: '中文周番' },
    ],
    catalog: [
      { mediaId: 20, title: '猫猫のひとりごと 第3期', titleNative: '猫猫のひとりごと 第3期', titleRomaji: 'Maomao no Hitorigoto', titleEnglish: '' },
      { mediaId: 30, title: '彼女の友達', titleNative: '彼女の友達', titleRomaji: 'Kanojo no Tomodachi', titleEnglish: 'Her Friend' },
      { mediaId: 40, title: '纯中文目录作品', titleNative: '别的原名' },
    ],
  };
  assert.deepEqual(
    collectNonChineseTitles(doc, {}).map((m) => m.mediaId),
    [20, 30],
  );
  assert.equal(collectNonChineseTitles(doc, {})[0].titleNative, '猫猫のひとりごと 第3期');
  assert.deepEqual(
    collectNonChineseTitles(doc, { '20': { title: '猫猫的独白 第三季', source: 'self', sourceUrl: null } }).map((m) => m.mediaId),
    [30],
  );
  // 旧缓存无 catalog 字段仍按 items 扫描
  assert.deepEqual(
    collectNonChineseTitles({ items: [{ mediaId: 10, title: 'Ghost Meets Gal!' }] }, {}).map((m) => m.mediaId),
    [10],
  );
});

test('collectNonChineseTitles：items 与 catalog 同 mediaId 只收集一次（items 优先）', () => {
  const doc = {
    items: [
      { mediaId: 10, title: 'がhots 周番', titleNative: '周番原名', titleRomaji: 'WeekRomaji', titleEnglish: 'WeekEnglish' },
      { mediaId: 20, title: '中文周番', titleNative: '中文周番' },
    ],
    catalog: [
      { mediaId: 10, title: '目录重复的另一个日文名', titleNative: '目录原名', titleRomaji: 'CatRomaji', titleEnglish: 'CatEnglish' },
      { mediaId: 30, title: '目录独有の日文名', titleNative: '目录独有原名', titleRomaji: 'OnlyRomaji', titleEnglish: 'OnlyEnglish' },
    ],
  };
  assert.deepEqual(collectNonChineseTitles(doc, {}), [
    { mediaId: 10, title: 'がhots 周番', titleNative: '周番原名', titleRomaji: 'WeekRomaji', titleEnglish: 'WeekEnglish' },
    { mediaId: 30, title: '目录独有の日文名', titleNative: '目录独有原名', titleRomaji: 'OnlyRomaji', titleEnglish: 'OnlyEnglish' },
  ]);
  assert.deepEqual(collectNonChineseTitles({ items: [], catalog: 'nope' }, {}), []);
});

test('mergeSeasonEntries：与两个 collect 函数共享同一去重口径（数组/重复/乱序 catalog）', () => {
  const arrayWithMediaId = [1, 2];
  arrayWithMediaId.mediaId = 999;
  const doc = {
    items: [
      { mediaId: 30, title: '周番の日文', titleNative: '周番原名', description: 'desc week' },
      arrayWithMediaId,
      { mediaId: 10, title: '中文周番', titleNative: '中文周番', description: 'desc 10' },
      { mediaId: -1, title: '无效', description: 'x' },
    ],
    catalog: [
      { mediaId: 50, title: '目录の乙', titleNative: '目录乙', description: 'desc 50' },
      { mediaId: 20, title: '目录の日文', titleNative: '目录原名', description: 'desc 20' },
      { mediaId: 30, title: '目录重复应被忽略', titleNative: '目录重复', description: 'desc dup' },
      { mediaId: 20, title: '目录内重复', titleNative: '目录重复2', description: 'desc dup2' },
      { mediaId: 0, title: '无效', description: 'x' },
      { mediaId: 1.5, title: '无效', description: 'x' },
      { mediaId: '40', title: '无效', description: 'x' },
      null,
      ['not-an-entry'],
    ],
  };
  const merged = mergeSeasonEntries(doc);
  assert.deepEqual(merged.map((item) => item.mediaId), [10, 20, 30, 50]);
  // items 优先于 catalog，catalog 内首次出现优先
  assert.equal(merged.find((item) => item.mediaId === 30).title, '周番の日文');
  assert.equal(merged.find((item) => item.mediaId === 20).title, '目录の日文');
  // 分母与 collectNonChineseTitles / collectMissingDescriptions 使用完全相同的条目集合
  const denominatorTitles = merged.filter((item) => isNonChineseTitle(item.title)).map((item) => item.mediaId);
  assert.deepEqual(denominatorTitles, [20, 30, 50]);
  assert.deepEqual(collectNonChineseTitles(doc, {}).map((item) => item.mediaId), denominatorTitles);
  assert.deepEqual(
    collectMissingDescriptions(doc, {}).map((item) => item.mediaId),
    merged.map((item) => item.mediaId),
  );
  // 库已收录时，分母 - 缺失数 = 分子，且不会出现负覆盖
  const entries = { '20': { title: '目录中文', source: 'self', sourceUrl: null } };
  const missing = collectNonChineseTitles(doc, entries).map((item) => item.mediaId);
  assert.equal(denominatorTitles.length - missing.length, 1);
  assert.deepEqual(missing, [30, 50]);
  const descEntries = Object.fromEntries(
    merged.map((item) => [String(item.mediaId), { title: item.title, zh: '中文简介', source: 'self', sourceUrl: null }]),
  );
  assert.equal(merged.length - collectMissingDescriptions(doc, descEntries).length, merged.length);
  // 异常输入安全兜底
  assert.deepEqual(mergeSeasonEntries({ items: [], catalog: 'nope' }), []);
  assert.deepEqual(mergeSeasonEntries(null), []);
});

test('buildFetchSchedule 每次刷新重新读取标题库；抛错或非对象回退空库仍成功', async () => {
  const week = makeBaseWeek(NOW_ISO);
  const rows = [
    makeRawAiring({
      id: 920001,
      mediaId: 900001,
      episode: 1,
      airingAt: Date.parse('2026-12-19T19:30:00+08:00') / 1000,
      media: {
        title: {
          native: 'Ghost Meets Gal!',
          romaji: 'Ghost Meets Gal!',
          english: 'Ghost Meets Gal!',
        },
      },
    }),
  ];
  const anilist = {
    async fetchWeekSchedule() {
      return { rawSchedules: rows, requests: 1, clockSkewMs: null };
    },
    async fetchSeasonMediaIds() {
      return { mediaIds: [], requests: 1 };
    },
  };
  const bangumi = {
    async load() {
      return null;
    },
  };

  const sequence = [
    () => ({}),
    () => ({ '900001': { title: '中文标题乙', source: 'self', sourceUrl: null } }),
    () => {
      throw new Error('library exploded');
    },
    () => ['not', 'an', 'object'],
  ];
  let calls = 0;
  const loadTitles = () => {
    const next = sequence[Math.min(calls, sequence.length - 1)];
    calls += 1;
    return next();
  };

  const fetchSchedule = buildFetchSchedule({
    anilist,
    bangumi,
    version: '0.3.241',
    now: () => NOW_MS,
    loadTitles,
  });

  const first = await fetchSchedule({ week, nowMs: NOW_MS });
  assert.equal(calls, 1);
  assert.equal(first.doc.items[0].title, 'Ghost Meets Gal!');
  assert.deepEqual(validateScheduleDoc(first.doc), { ok: true, errors: [] });

  const second = await fetchSchedule({ week, nowMs: NOW_MS });
  assert.equal(calls, 2);
  assert.equal(second.doc.items[0].title, '中文标题乙');
  assert.deepEqual(validateScheduleDoc(second.doc), { ok: true, errors: [] });

  const third = await fetchSchedule({ week, nowMs: NOW_MS });
  assert.equal(calls, 3);
  assert.equal(third.doc.items[0].title, 'Ghost Meets Gal!');

  const fourth = await fetchSchedule({ week, nowMs: NOW_MS });
  assert.equal(calls, 4);
  assert.equal(fourth.doc.items[0].title, 'Ghost Meets Gal!');

  const defaultFetch = buildFetchSchedule({ anilist, bangumi, version: null, now: () => NOW_MS });
  const withDefault = await defaultFetch({ week, nowMs: NOW_MS });
  assert.equal(withDefault.doc.items[0].title, 'Ghost Meets Gal!');
  assert.deepEqual(validateScheduleDoc(withDefault.doc), { ok: true, errors: [] });
});
