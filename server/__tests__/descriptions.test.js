/**
 * Task 1：中文简介数据契约、简介库解析、转换合并、刷新重读与覆盖率辅助的离线测试。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DESCRIPTION_SOURCES,
  DESCRIPTION_SOURCE_LABELS,
  descriptionSourceLabel,
} from '../../shared/descriptions.js';
import {
  parseDescriptionLibrary,
  loadDescriptionEntries,
  collectMissingDescriptions,
} from '../lib/descriptions.js';
import { buildBangumiIndex, transformSchedule } from '../lib/transform.js';
import { buildFetchSchedule } from '../runtime.js';
import { assertScheduleInvariants, validateScheduleDoc } from '../lib/schema.js';
import { makeBaseWeek, makeRawAiring, makeScheduleDoc } from '../../test/fixtures/schedule-fixtures.js';

const NOW_ISO = '2026-12-19T19:00:00+08:00';
const NOW_MS = Date.parse(NOW_ISO);

const VALID_SELF = Object.freeze({
  title: '作品',
  zh: '中文简介',
  source: 'self',
  sourceUrl: null,
});
const VALID_WEB = Object.freeze({
  title: '作品',
  zh: '中文简介',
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

test('descriptionSourceLabel 六项来源映射齐全，未知值返回空串', () => {
  assert.deepEqual([...DESCRIPTION_SOURCES], ['bangumi', 'moegirl', 'zhwiki', 'official', 'web', 'self']);
  assert.ok(Object.isFrozen(DESCRIPTION_SOURCES));
  assert.deepEqual(Object.keys(DESCRIPTION_SOURCE_LABELS).sort(), [
    'bangumi',
    'moegirl',
    'official',
    'self',
    'web',
    'zhwiki',
  ]);
  assert.ok(Object.isFrozen(DESCRIPTION_SOURCE_LABELS));

  assert.equal(DESCRIPTION_SOURCE_LABELS.bangumi, 'Bangumi');
  assert.equal(DESCRIPTION_SOURCE_LABELS.moegirl, '萌娘百科');
  assert.equal(DESCRIPTION_SOURCE_LABELS.zhwiki, '中文维基');
  assert.equal(DESCRIPTION_SOURCE_LABELS.official, '官方中文页');
  assert.equal(DESCRIPTION_SOURCE_LABELS.web, '中文网页');
  assert.equal(DESCRIPTION_SOURCE_LABELS.self, '自译');

  assert.equal(descriptionSourceLabel('bangumi'), 'Bangumi');
  assert.equal(descriptionSourceLabel('self'), '自译');
  assert.equal(descriptionSourceLabel('bilibili'), '');
  assert.equal(descriptionSourceLabel(''), '');
  assert.equal(descriptionSourceLabel('toString'), '');
  assert.equal(descriptionSourceLabel(null), '');
  assert.equal(descriptionSourceLabel(undefined), '');
  assert.equal(descriptionSourceLabel(42), '');
  assert.equal(descriptionSourceLabel({}), '');
});

test('parseDescriptionLibrary 接受合法条目，zh 存 trim 后文本，self 缺省 URL 归一为 null', () => {
  const raw = {
    version: 1,
    entries: {
      '211877': { title: '彼女の友達', zh: '第一段', source: 'self', sourceUrl: null },
      '211878': {
        title: '药屋少女的呢喃',
        zh: '  宫廷药师猫猫的故事。  ',
        source: 'bangumi',
        sourceUrl: 'https://bgm.tv/subject/40001',
      },
      '211879': { title: '省略 URL 的自译', zh: '自译简介。', source: 'self' },
      '211880': { title: '网页条目', zh: '网页简介。', source: 'web', sourceUrl: 'http://example.com/a?b=1' },
    },
  };
  const { entries, errors } = parseDescriptionLibrary(raw);
  assert.deepEqual(errors, []);
  assert.deepEqual(Object.keys(entries).sort(), ['211877', '211878', '211879', '211880']);
  assert.deepEqual(entries['211877'], {
    title: '彼女の友達',
    zh: '第一段',
    source: 'self',
    sourceUrl: null,
  });
  assert.deepEqual(entries['211878'], {
    title: '药屋少女的呢喃',
    zh: '宫廷药师猫猫的故事。',
    source: 'bangumi',
    sourceUrl: 'https://bgm.tv/subject/40001',
  });
  assert.deepEqual(entries['211879'], {
    title: '省略 URL 的自译',
    zh: '自译简介。',
    source: 'self',
    sourceUrl: null,
  });
  assert.equal(entries['211880'].sourceUrl, 'http://example.com/a?b=1');
});

test('parseDescriptionLibrary 拒绝非对象/版本不符/entries 非对象', () => {
  for (const bad of [null, undefined, 'x', 42, true, []]) {
    const res = parseDescriptionLibrary(bad);
    assert.deepEqual(res.entries, {});
    assert.ok(res.errors.length > 0, `应拒绝 ${String(bad)}`);
  }

  const v2 = parseDescriptionLibrary({ version: 2, entries: { '211877': VALID_SELF } });
  assert.deepEqual(v2.entries, {});
  assert.ok(v2.errors.some((e) => e.includes('version')));

  const stringVersion = parseDescriptionLibrary({ version: '1', entries: { '211877': VALID_SELF } });
  assert.deepEqual(stringVersion.entries, {});
  assert.ok(stringVersion.errors.some((e) => e.includes('version')));

  const noVersion = parseDescriptionLibrary({ entries: { '211877': VALID_SELF } });
  assert.deepEqual(noVersion.entries, {});
  assert.ok(noVersion.errors.length > 0);

  const badEntries = parseDescriptionLibrary({ version: 1, entries: [] });
  assert.deepEqual(badEntries.entries, {});
  assert.ok(badEntries.errors.some((e) => e.includes('entries')));

  const noEntries = parseDescriptionLibrary({ version: 1 });
  assert.deepEqual(noEntries.entries, {});
  assert.ok(noEntries.errors.length > 0);
});

test('parseDescriptionLibrary 逐条拒绝非法条目并记录含 mediaId 与原因的 errors', () => {
  const badEntries = [
    { label: 'mediaId 非纯数字', key: 'abc', entry: VALID_SELF, reason: 'mediaId' },
    { label: 'mediaId 为负', key: '-5', entry: VALID_SELF, reason: 'mediaId' },
    { label: 'mediaId 为小数', key: '1.5', entry: VALID_SELF, reason: 'mediaId' },
    { label: '条目不是对象', key: '200001', entry: 'oops', reason: '对象' },
    { label: 'title 空白', key: '200002', entry: { ...VALID_SELF, title: '  ' }, reason: 'title' },
    { label: 'title 缺失', key: '200003', entry: { zh: '中文', source: 'self', sourceUrl: null }, reason: 'title' },
    { label: 'zh 为空', key: '200004', entry: { ...VALID_SELF, zh: '' }, reason: 'zh' },
    { label: 'zh 仅空白', key: '200005', entry: { ...VALID_SELF, zh: '   ' }, reason: 'zh' },
    { label: 'zh 无汉字', key: '200006', entry: { ...VALID_SELF, zh: 'English only' }, reason: 'zh' },
    { label: 'zh 为日文', key: '200007', entry: { ...VALID_SELF, zh: '日本語のあらすじ' }, reason: 'zh' },
    { label: 'zh 非字符串', key: '200008', entry: { ...VALID_SELF, zh: 123 }, reason: 'zh' },
    { label: 'source 不在枚举', key: '200009', entry: { ...VALID_SELF, source: 'bilibili' }, reason: 'source' },
    { label: 'source 缺失', key: '200010', entry: { title: '作品', zh: '中文', sourceUrl: null }, reason: 'source' },
    {
      label: '非 self 缺 URL',
      key: '200011',
      entry: { title: '作品', zh: '中文', source: 'zhwiki', sourceUrl: null },
      reason: 'sourceUrl',
    },
    {
      label: '非 self URL 缺失字段',
      key: '200012',
      entry: { title: '作品', zh: '中文', source: 'moegirl' },
      reason: 'sourceUrl',
    },
    {
      label: '非 self URL 非 http',
      key: '200013',
      entry: { title: '作品', zh: '中文', source: 'official', sourceUrl: 'ftp://example.com/x' },
      reason: 'sourceUrl',
    },
    {
      label: '非 self URL 含空白',
      key: '200014',
      entry: { title: '作品', zh: '中文', source: 'web', sourceUrl: 'https://example.com/a b' },
      reason: 'sourceUrl',
    },
    {
      label: '非 self URL 不可解析',
      key: '200015',
      entry: { title: '作品', zh: '中文', source: 'web', sourceUrl: 'https://' },
      reason: 'sourceUrl',
    },
    {
      label: 'self 带 URL',
      key: '200016',
      entry: { ...VALID_SELF, sourceUrl: 'https://example.com/x' },
      reason: 'sourceUrl',
    },
    {
      label: 'self 带 javascript URL',
      key: '200017',
      entry: { ...VALID_SELF, sourceUrl: 'javascript:alert(1)' },
      reason: 'sourceUrl',
    },
    {
      label: 'web 带 javascript URL',
      key: '200018',
      entry: { ...VALID_WEB, sourceUrl: 'javascript:alert(1)' },
      reason: 'sourceUrl',
    },
  ];

  const rawEntries = { '200000': { ...VALID_SELF } };
  for (const c of badEntries) rawEntries[c.key] = c.entry;

  const { entries, errors } = parseDescriptionLibrary({ version: 1, entries: rawEntries });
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

test('parseDescriptionLibrary 拒绝无主机的 http(s) URL（如 https:///path），合法 URL 照常通过', () => {
  const raw = {
    version: 1,
    entries: {
      '300001': { title: '无主机 https', zh: '中文简介', source: 'web', sourceUrl: 'https:///path' },
      '300002': { title: '无主机 http', zh: '中文简介', source: 'zhwiki', sourceUrl: 'http:///path' },
      '300003': { title: '合法 https', zh: '中文简介', source: 'web', sourceUrl: 'https://example.com/path' },
      '300004': { title: '合法 http', zh: '中文简介', source: 'zhwiki', sourceUrl: 'http://example.com' },
    },
  };
  const { entries, errors } = parseDescriptionLibrary(raw);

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

test('loadDescriptionEntries：缺失文件/坏 JSON 返回空对象，合法文件返回 entries，非法条目被丢弃', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hoso-desc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  assert.deepEqual(loadDescriptionEntries(path.join(dir, 'missing.json')), {});

  const badJson = path.join(dir, 'bad.json');
  writeFileSync(badJson, '{bad json', 'utf8');
  assert.deepEqual(loadDescriptionEntries(badJson), {});

  const good = path.join(dir, 'good.json');
  writeFileSync(
    good,
    JSON.stringify({
      version: 1,
      entries: { '211877': { title: '彼女の友達', zh: '第一段', source: 'self', sourceUrl: null } },
    }),
    'utf8',
  );
  assert.deepEqual(loadDescriptionEntries(good), {
    '211877': { title: '彼女の友達', zh: '第一段', source: 'self', sourceUrl: null },
  });

  const mixed = path.join(dir, 'mixed.json');
  writeFileSync(
    mixed,
    JSON.stringify({
      version: 1,
      entries: {
        '1': { title: '合法', zh: '中文简介', source: 'self', sourceUrl: null },
        '2': { title: '非法', zh: 'English only', source: 'self', sourceUrl: null },
      },
    }),
    'utf8',
  );
  assert.deepEqual(Object.keys(loadDescriptionEntries(mixed)), ['1']);

  const wrongVersion = path.join(dir, 'v2.json');
  writeFileSync(wrongVersion, JSON.stringify({ version: 2, entries: {} }), 'utf8');
  assert.deepEqual(loadDescriptionEntries(wrongVersion), {});

  assert.deepEqual(loadDescriptionEntries(undefined), loadDescriptionEntries());
});

test('transformSchedule 合并中文简介：英文原文保留，命中/未命中字段正确且通过 schema 与不变量', () => {
  const library = {
    '211877': {
      title: '彼女の友達',
      zh: '<p>第一段中文简介。</p>',
      source: 'bangumi',
      sourceUrl: 'https://bgm.tv/subject/40001',
    },
    '900099': { title: '库里多出的条目', zh: '多余条目。', source: 'self', sourceUrl: null },
  };
  const doc = buildDoc({ descriptionLibrary: library });

  assert.equal(doc.items.length, 3);
  const hit = doc.items.find((it) => it.mediaId === 211877);
  const miss = doc.items.find((it) => it.mediaId === 900001);

  assert.equal(hit.description, 'English original synopsis.');
  assert.equal(hit.descriptionZh, '第一段中文简介。');
  assert.equal(hit.descriptionSource, 'bangumi');
  assert.equal(hit.descriptionSourceUrl, 'https://bgm.tv/subject/40001');

  assert.equal(miss.description, '测试数据：默认放送行简介。');
  assert.equal(miss.descriptionZh, '');
  assert.equal(miss.descriptionSource, null);
  assert.equal(miss.descriptionSourceUrl, null);

  assert.deepEqual(validateScheduleDoc(doc), { ok: true, errors: [] });
  assert.deepEqual(assertScheduleInvariants(doc), []);
});

test('transformSchedule：self 忽略 URL，非法来源/非法 URL 输出空来源字段，中文简介按 cleanDescription 清洗截断', () => {
  const doc = buildDoc({
    descriptionLibrary: {
      '211877': { title: '自译', zh: '自译简介。', source: 'self', sourceUrl: 'https://example.com/x' },
      '900001': { title: '坏来源', zh: '非法来源简介。', source: 'bilibili', sourceUrl: 'https://example.com/y' },
      '900002': { title: '坏 URL', zh: '网页简介。', source: 'web', sourceUrl: 'javascript:alert(1)' },
    },
  });

  const selfItem = doc.items.find((it) => it.mediaId === 211877);
  assert.equal(selfItem.descriptionZh, '自译简介。');
  assert.equal(selfItem.descriptionSource, 'self');
  assert.equal(selfItem.descriptionSourceUrl, null);

  const badSource = doc.items.find((it) => it.mediaId === 900001);
  assert.equal(badSource.descriptionZh, '非法来源简介。');
  assert.equal(badSource.descriptionSource, null);
  assert.equal(badSource.descriptionSourceUrl, null);

  const badUrl = doc.items.find((it) => it.mediaId === 900002);
  assert.equal(badUrl.descriptionZh, '网页简介。');
  assert.equal(badUrl.descriptionSource, 'web');
  assert.equal(badUrl.descriptionSourceUrl, null);

  assert.deepEqual(validateScheduleDoc(doc), { ok: true, errors: [] });
  assert.deepEqual(assertScheduleInvariants(doc), []);

  const longDoc = buildDoc({
    descriptionLibrary: {
      '211877': { title: '长文', zh: '中'.repeat(2005), source: 'self', sourceUrl: null },
    },
  });
  const longItem = longDoc.items.find((it) => it.mediaId === 211877);
  assert.equal(Array.from(longItem.descriptionZh).length, 2001);
  assert.ok(longItem.descriptionZh.endsWith('…'));
  assert.deepEqual(validateScheduleDoc(longDoc), { ok: true, errors: [] });
});

test('schema：旧文档不含新字段仍通过；非法 descriptionSource / descriptionSourceUrl 被拒绝', () => {
  const doc = makeScheduleDoc({ name: 'ready' });
  assert.ok(doc.items.length > 0);

  const old = structuredClone(doc);
  for (const item of old.items) {
    delete item.descriptionZh;
    delete item.descriptionSource;
    delete item.descriptionSourceUrl;
  }
  assert.deepEqual(validateScheduleDoc(old), { ok: true, errors: [] });

  const valid = structuredClone(doc);
  valid.items[0].descriptionZh = '中文简介';
  valid.items[0].descriptionSource = 'zhwiki';
  valid.items[0].descriptionSourceUrl = 'https://zh.wikipedia.org/wiki/Example';
  assert.deepEqual(validateScheduleDoc(valid), { ok: true, errors: [] });

  const emptyZh = structuredClone(doc);
  emptyZh.items[0].descriptionZh = '';
  emptyZh.items[0].descriptionSource = null;
  emptyZh.items[0].descriptionSourceUrl = null;
  assert.deepEqual(validateScheduleDoc(emptyZh), { ok: true, errors: [] });

  const badSource = structuredClone(doc);
  badSource.items[0].descriptionSource = 'bilibili';
  const res1 = validateScheduleDoc(badSource);
  assert.equal(res1.ok, false);
  assert.ok(res1.errors.some((e) => e.includes('descriptionSource')));

  const badUrl = structuredClone(doc);
  badUrl.items[0].descriptionSourceUrl = 'javascript:alert(1)';
  const res2 = validateScheduleDoc(badUrl);
  assert.equal(res2.ok, false);
  assert.ok(res2.errors.some((e) => e.includes('descriptionSourceUrl')));
});

test('collectMissingDescriptions：仅返回未收录或 zh 为空的作品，mediaId 升序且去重', () => {
  const doc = {
    items: [
      { mediaId: 30, title: 'C', titleNative: 'C 原名', description: 'desc c' },
      { mediaId: 10, title: 'A', titleNative: 'A 原名', description: 'desc a' },
      { mediaId: 20, title: 'B', titleNative: 'B 原名', description: 'desc b' },
      { mediaId: 10, title: 'A 重复场次', titleNative: 'A 原名', description: 'desc a2' },
    ],
  };
  const entries = {
    '20': { title: 'B', zh: '中文 B', source: 'self', sourceUrl: null },
    '30': { title: 'C', zh: '   ', source: 'self', sourceUrl: null },
    '999': { title: '库里多出', zh: '多余条目', source: 'self', sourceUrl: null },
  };

  const missing = collectMissingDescriptions(doc, entries);
  assert.deepEqual(missing, [
    { mediaId: 10, title: 'A', titleNative: 'A 原名', description: 'desc a' },
    { mediaId: 30, title: 'C', titleNative: 'C 原名', description: 'desc c' },
  ]);

  const allMissing = collectMissingDescriptions(doc, {});
  assert.deepEqual(
    allMissing.map((m) => m.mediaId),
    [10, 20, 30],
  );

  assert.deepEqual(collectMissingDescriptions({ items: [] }, entries), []);
  assert.deepEqual(collectMissingDescriptions(null, null), []);
  assert.deepEqual(collectMissingDescriptions({ items: 'nope' }, entries), []);
});

test('collectMissingDescriptions 覆盖 catalog：仅存在于 catalog 的缺失中文简介被收集', () => {
  const doc = {
    items: [
      { mediaId: 10, title: '中文周番', titleNative: '中文周番', description: 'desc week' },
    ],
    catalog: [
      { mediaId: 20, title: 'Catalog Only', titleNative: 'カタログだけ', description: 'desc catalog' },
      { mediaId: 30, title: 'Another', titleNative: '别の作品', description: 'desc another' },
    ],
  };
  const entries = { '10': { title: '中文周番', zh: '已有中文简介', source: 'self', sourceUrl: null } };
  assert.deepEqual(collectMissingDescriptions(doc, entries), [
    { mediaId: 20, title: 'Catalog Only', titleNative: 'カタログだけ', description: 'desc catalog' },
    { mediaId: 30, title: 'Another', titleNative: '别の作品', description: 'desc another' },
  ]);
  assert.deepEqual(
    collectMissingDescriptions(doc, { ...entries, '20': { title: 'Catalog Only', zh: '中文简介', source: 'self', sourceUrl: null } }).map((m) => m.mediaId),
    [30],
  );
  // 旧缓存无 catalog 字段仍按 items 扫描
  assert.deepEqual(
    collectMissingDescriptions({ items: [{ mediaId: 10, title: 'X', description: 'desc' }] }, {}).map((m) => m.mediaId),
    [10],
  );
});

test('collectMissingDescriptions：items 与 catalog 同 mediaId 只收集一次（items 优先）', () => {
  const doc = {
    items: [
      { mediaId: 10, title: 'Week', titleNative: '周番原名', description: 'desc week' },
    ],
    catalog: [
      { mediaId: 10, title: 'Catalog', titleNative: '目录原名', description: 'desc catalog' },
      { mediaId: 20, title: 'Only', titleNative: '独有原名', description: 'desc only' },
    ],
  };
  assert.deepEqual(collectMissingDescriptions(doc, {}), [
    { mediaId: 10, title: 'Week', titleNative: '周番原名', description: 'desc week' },
    { mediaId: 20, title: 'Only', titleNative: '独有原名', description: 'desc only' },
  ]);
  assert.deepEqual(collectMissingDescriptions({ items: [], catalog: 'nope' }, {}), []);
});

test('buildFetchSchedule 每次刷新重新读取简介库；加载抛错或返回非对象时刷新仍成功', async () => {
  const week = makeBaseWeek(NOW_ISO);
  const rows = [
    makeRawAiring({
      id: 920001,
      mediaId: 900001,
      episode: 1,
      airingAt: Date.parse('2026-12-19T19:30:00+08:00') / 1000,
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
    () => ({ '900001': { title: 'x', zh: '中文简介', source: 'self', sourceUrl: null } }),
    () => {
      throw new Error('library exploded');
    },
    () => ['not', 'an', 'object'],
  ];
  let calls = 0;
  const loadDescriptions = () => {
    const next = sequence[Math.min(calls, sequence.length - 1)];
    calls += 1;
    return next();
  };

  const fetchSchedule = buildFetchSchedule({
    anilist,
    bangumi,
    version: '0.3.241',
    now: () => NOW_MS,
    loadDescriptions,
  });

  const first = await fetchSchedule({ week, nowMs: NOW_MS });
  assert.equal(calls, 1);
  assert.equal(first.doc.items.length, 1);
  assert.equal(first.doc.items[0].descriptionZh, '');
  assert.equal(first.doc.items[0].descriptionSource, null);
  assert.equal(first.doc.items[0].descriptionSourceUrl, null);
  assert.deepEqual(validateScheduleDoc(first.doc), { ok: true, errors: [] });

  const second = await fetchSchedule({ week, nowMs: NOW_MS });
  assert.equal(calls, 2);
  assert.equal(second.doc.items[0].descriptionZh, '中文简介');
  assert.equal(second.doc.items[0].descriptionSource, 'self');
  assert.equal(second.doc.items[0].descriptionSourceUrl, null);
  assert.deepEqual(validateScheduleDoc(second.doc), { ok: true, errors: [] });

  const third = await fetchSchedule({ week, nowMs: NOW_MS });
  assert.equal(calls, 3);
  assert.equal(third.doc.items.length, 1);
  assert.equal(third.doc.items[0].descriptionZh, '');
  assert.equal(third.doc.items[0].descriptionSource, null);
  assert.equal(third.doc.items[0].descriptionSourceUrl, null);

  const fourth = await fetchSchedule({ week, nowMs: NOW_MS });
  assert.equal(calls, 4);
  assert.equal(fourth.doc.items.length, 1);
  assert.equal(fourth.doc.items[0].descriptionZh, '');

  // 未注入 loadDescriptions 时默认空库，不抛错
  const defaultFetch = buildFetchSchedule({ anilist, bangumi, version: null, now: () => NOW_MS });
  const withDefault = await defaultFetch({ week, nowMs: NOW_MS });
  assert.equal(withDefault.doc.items.length, 1);
  assert.equal(withDefault.doc.items[0].descriptionZh, '');
  assert.deepEqual(validateScheduleDoc(withDefault.doc), { ok: true, errors: [] });
});
