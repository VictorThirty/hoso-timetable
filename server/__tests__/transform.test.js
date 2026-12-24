import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  buildBangumiIndex,
  cleanDescription,
  normalizeGenres,
  sanitizeAniListCoverUrl,
  sanitizeExternalUrl,
  transformSchedule,
} from '../lib/transform.js';
import { ERROR_MESSAGES, RefreshError } from '../lib/errors.js';
import { assertScheduleInvariants, validateScheduleDoc } from '../lib/schema.js';
import { makeBaseWeek, makeRawAiring } from '../../test/fixtures/schedule-fixtures.js';
import { getWeekInfo, secondsToBeijingSlot } from '../../shared/time.js';

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`../../test/fixtures/${name}`, import.meta.url), 'utf8'));

const AIRING = fixture('anilist-airing.json');
const SEASONS = fixture('anilist-seasons.json');
const BANGUMI = fixture('bangumi-data.json');
const RAW_ROWS = AIRING.data.Page.airingSchedules;

const NOW_ISO = '2026-12-19T19:00:00+08:00';
const NOW_MS = Date.parse(NOW_ISO);
const FETCHED_AT = '2026-12-19T04:00:05+08:00';
const FETCHED_AT_UTC = new Date(Date.parse(FETCHED_AT)).toISOString();
const week = getWeekInfo(NOW_MS);
const bangumiIndex = buildBangumiIndex(BANGUMI);
const seasonIds = SEASONS.data.Page.media.map((m) => m.id);

function runTransform(overrides = {}) {
  return transformSchedule({
    rawSchedules: RAW_ROWS,
    seasonMediaIds: seasonIds,
    week,
    bangumiIndex,
    bangumiSource: {
      mode: 'cache',
      version: '0.3.241',
      fetchedAt: FETCHED_AT,
      fallbacks: { remote: false, cache: false, bundled: false },
    },
    nowMs: NOW_MS,
    fetchedAt: FETCHED_AT_UTC,
    requests: 7,
    ...overrides,
  });
}

function customRow(airingId, mediaId, airingAt, media = {}, row = {}) {
  return makeRawAiring({
    id: airingId,
    mediaId,
    airingAt,
    episode: 1,
    ...row,
    media: { id: mediaId, ...media },
  });
}

test('保留同作品多场次与 episode null/0，过滤成人/非 ANIME 且过滤前不计数；titleNative 不用 romaji 顶替', () => {
  const { doc, stats } = runTransform();
  assert.deepEqual(validateScheduleDoc(doc), { ok: true, errors: [] });
  assert.deepEqual(assertScheduleInvariants(doc), []);

  const { items, meta } = doc;
  const byAiring = new Map(items.map((it) => [it.airingId, it]));

  assert.deepEqual(
    [...byAiring.keys()].sort((a, b) => a - b),
    [1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1012, 1013, 1014, 1016, 1017],
  );
  assert.equal(items.length, 13);
  assert.equal(meta.weekTotal, 13);
  assert.equal(meta.weekMediaTotal, 12);
  assert.equal(meta.seasonTotal, 122);
  assert.equal(
    meta.dayCounts.reduce((sum, n) => sum + n, 0),
    13,
  );

  // 成人 / 非 ANIME / 空 media / 周上界 / 重复 airingId：过滤前不计数
  for (const mediaId of [108, 109, 110, 114, 199]) {
    assert.ok(!items.some((it) => it.mediaId === mediaId), `media ${mediaId} should be excluded`);
  }
  assert.equal(byAiring.has(1009), false);
  assert.equal(byAiring.has(1010), false);
  assert.equal(byAiring.has(1011), false);
  assert.equal(byAiring.has(1015), false);

  // 同作品两场都保留
  const twoSessions = items.filter((it) => it.mediaId === 105);
  assert.equal(twoSessions.length, 2);
  assert.deepEqual(
    twoSessions.map((it) => it.airingId).sort((a, b) => a - b),
    [1005, 1006],
  );
  assert.deepEqual(
    twoSessions.map((it) => it.episode).sort((a, b) => a - b),
    [5, 6],
  );

  // episode null / 0 保留
  assert.equal(byAiring.get(1007).episode, null);
  assert.equal(byAiring.get(1008).episode, 0);
  assert.equal(byAiring.get(1007).duration, null);
  assert.equal(byAiring.get(1008).averageScore, null);

  // 边界：airingAt === weekStartEpoch 包含，=== weekEndEpoch 排除
  const boundary = byAiring.get(1001);
  assert.equal(boundary.airingAt, week.weekStartEpoch);
  assert.equal(boundary.weekday, 1);
  assert.equal(boundary.date, '2026-12-14');

  // titleNative 不拿 romaji / english 顶替
  const romajiOnly = byAiring.get(1014);
  assert.equal(romajiOnly.titleNative, '');
  assert.equal(romajiOnly.titleRomaji, 'Romaji Only Work');
  assert.equal(romajiOnly.titleEnglish, 'English Only');
  assert.equal(romajiOnly.title, 'Romaji Only Work');

  const englishOnly = byAiring.get(1016);
  assert.equal(englishOnly.titleNative, '');
  assert.equal(englishOnly.titleRomaji, '');
  assert.equal(englishOnly.titleEnglish, 'English Title Only');
  assert.equal(englishOnly.title, 'English Title Only');

  const untitled = byAiring.get(1017);
  assert.equal(untitled.title, '未命名作品 #116');
  assert.equal(untitled.titleNative, '');
  assert.equal(untitled.titleRomaji, '');
  assert.equal(untitled.titleEnglish, null);

  // 字段映射：studios / 开播信息 / 未知格式 / 安全 URL / 简介清洗
  const base = byAiring.get(1001);
  assert.equal(base.mediaId, 101);
  assert.equal(base.idMal, 52000);
  assert.equal(base.title, '药屋少女的呢喃');
  assert.equal(base.titleNative, '薬屋のひとりごと');
  assert.equal(base.titleRomaji, 'Kusuriya no Hitorigoto');
  assert.equal(base.titleEnglish, 'The Apothecary Diaries');
  assert.equal(base.titleFromBangumi, true);
  assert.deepEqual(base.aliases, ['药屋少女的独语', '藥屋少女的呢喃']);
  assert.equal(base.cover, 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx101.jpg');
  assert.equal(base.siteUrl, 'https://anilist.co/anime/101');
  assert.equal(base.bangumiId, '40001');
  assert.equal(base.bangumiUrl, 'https://bgm.tv/subject/40001');
  assert.equal(base.officialSite, 'https://example.com/kusuriya');
  assert.deepEqual(base.genres, ['悬疑', '剧情']);
  assert.equal(base.averageScore, 84);
  assert.equal(base.episodes, 24);
  assert.equal(base.duration, 24);
  assert.equal(base.format, 'TV');
  assert.equal(base.status, 'RELEASING');
  assert.equal(base.premiereSeason, 'FALL');
  assert.equal(base.premiereYear, 2026);
  assert.equal(base.startDate, '2026-10-03');
  assert.deepEqual(base.studios, ['OLM', 'TOHO animation']);
  assert.equal(Array.from(base.description).length > 0, true);

  const unknown = byAiring.get(1012);
  assert.equal(unknown.format, 'X-UNKNOWN');
  assert.equal(unknown.status, 'WEIRD_STATUS');
  assert.equal(unknown.siteUrl, 'https://anilist.co/anime/111');
  assert.equal(unknown.cover, null);
  assert.deepEqual(unknown.genres, ['动作', 'X-Genre', '日常']);
  assert.equal(unknown.description, '未知格式作品 第二行 & 实体');
  assert.equal(unknown.premiereSeason, 'FALL');
  assert.equal(unknown.startDate, '2026-10-06');

  const badSite = byAiring.get(1013);
  assert.equal(badSite.title, '危险官网作品');
  assert.equal(badSite.titleFromBangumi, true);
  assert.equal(badSite.officialSite, null);
  assert.equal(badSite.bangumiId, '40005');
  assert.equal(badSite.bangumiUrl, 'https://bgm.tv/subject/40005');
  assert.deepEqual(badSite.aliases, ['危險官網作品']);
  assert.equal(badSite.averageScore, null);
  assert.equal(badSite.premiereSeason, null);
  assert.equal(badSite.premiereYear, null);
  assert.equal(badSite.startDate, null);

  // 统计（按最终去重后的不同 mediaId 计）
  assert.deepEqual(stats, { idHits: 2, titleHits: 1, unmatched: 9, matchedBy: 'mixed' });
  assert.deepEqual(meta.sources.bangumiData, {
    mode: 'cache',
    version: '0.3.241',
    fetchedAt: FETCHED_AT_UTC,
    matchedBy: 'mixed',
    idHits: 2,
    titleHits: 1,
    unmatched: 9,
    fallbacks: { remote: false, cache: false, bundled: false },
  });
  assert.deepEqual(meta.sources.anilist, {
    endpoint: 'https://graphql.anilist.co',
    fetchedAt: FETCHED_AT_UTC,
    requests: 7,
  });
  assert.equal(meta.generatedAt, FETCHED_AT_UTC);
  assert.equal(meta.nextRefreshAt, new Date(NOW_MS + 9 * 3600 * 1000).toISOString());

  // 每项派生字段与北京时间槽位一致
  for (const it of items) {
    const slot = secondsToBeijingSlot(it.airingAt);
    assert.equal(it.weekday, slot.weekday);
    assert.equal(it.date, slot.date);
    assert.equal(it.time, slot.time);
    assert.equal(Number.isInteger(it.airingAt), true);
  }
});

test('原始 0 条抛 empty_schedule_payload；原始 >0 过滤后 0 为合法空周', () => {
  assert.throws(
    () => runTransform({ rawSchedules: [] }),
    (err) =>
      err instanceof RefreshError &&
      err.code === 'empty_schedule_payload' &&
      err.message === ERROR_MESSAGES.empty_schedule_payload,
  );
  assert.throws(
    () => runTransform({ rawSchedules: undefined }),
    (err) => err instanceof RefreshError && err.code === 'empty_schedule_payload',
  );

  const filteredOut = RAW_ROWS.filter((row) => row.id === 1009 || row.id === 1010);
  const { doc, stats } = runTransform({ rawSchedules: filteredOut });
  assert.deepEqual(doc.items, []);
  assert.equal(doc.meta.weekTotal, 0);
  assert.equal(doc.meta.weekMediaTotal, 0);
  assert.deepEqual(doc.meta.dayCounts, [0, 0, 0, 0, 0, 0, 0]);
  assert.equal(doc.meta.seasonTotal, 122);
  assert.deepEqual(stats, { idHits: 0, titleHits: 0, unmatched: 0, matchedBy: 'none' });
  assert.equal(doc.meta.sources.bangumiData.matchedBy, 'none');
  assert.deepEqual(validateScheduleDoc(doc), { ok: true, errors: [] });
  assert.deepEqual(assertScheduleInvariants(doc), []);

  // 仅有窗口外行也返回合法空周（不是 empty_schedule_payload）
  const outOfWindow = RAW_ROWS.filter((row) => row.id === 1011);
  const { doc: emptyByWindow } = runTransform({ rawSchedules: outOfWindow });
  assert.deepEqual(emptyByWindow.items, []);
  assert.equal(emptyByWindow.meta.weekTotal, 0);

  // 缺少 bangumiSource / bangumiIndex 时降级为 none 与全 false fallbacks
  const bare = transformSchedule({
    rawSchedules: filteredOut,
    seasonMediaIds: [],
    week,
    nowMs: NOW_MS,
    fetchedAt: FETCHED_AT,
  });
  assert.equal(bare.doc.meta.seasonTotal, 0);
  assert.deepEqual(bare.doc.meta.sources.anilist, {
    endpoint: 'https://graphql.anilist.co',
    fetchedAt: FETCHED_AT_UTC,
    requests: 0,
  });
  assert.deepEqual(bare.doc.meta.sources.bangumiData, {
    mode: 'none',
    version: null,
    fetchedAt: null,
    matchedBy: 'none',
    idHits: 0,
    titleHits: 0,
    unmatched: 0,
    fallbacks: { remote: false, cache: false, bundled: false },
  });
  assert.deepEqual(validateScheduleDoc(bare.doc), { ok: true, errors: [] });
});

test('中文名回退链、ID 命中、唯一标题命中、歧义不命中、别名去重上限 20', () => {
  const customBangumi = {
    items: [
      {
        title: 'アイディー作品',
        titleTranslate: { 'zh-Hans': ['ID 命中作品', 'ID 别名'] },
        sites: [
          { site: 'aniList', id: '501' },
          { site: 'bangumi', id: '9001' },
        ],
      },
      {
        title: 'Unique  Title!',
        titleTranslate: { 'zh-Hans': ['唯一标题命中'] },
        sites: [{ site: 'bangumi', id: '9002' }],
      },
      {
        title: '同名两个作品',
        titleTranslate: { 'zh-Hans': ['同名甲'] },
        sites: [{ site: 'bangumi', id: '9003' }],
      },
      {
        title: '同名两个作品',
        titleTranslate: { 'zh-Hans': ['同名乙'] },
        sites: [{ site: 'bangumi', id: '9004' }],
      },
      {
        title: '冲突标题',
        titleTranslate: { 'zh-Hans': ['ID 优先作品', 'ID 优先别名'] },
        sites: [
          { site: 'anilist', id: '505' },
          { site: 'bangumi', id: '9005' },
        ],
      },
      {
        title: '冲突标题',
        titleTranslate: { 'zh-Hans': ['冲突另一作品'] },
        sites: [{ site: 'bangumi', id: '9006' }],
      },
      {
        title: '没有中文名作品',
        titleTranslate: {},
        sites: [
          { site: 'aniList', id: '506' },
          { site: 'bangumi', id: '9007' },
        ],
      },
      {
        title: '别名上限作品',
        titleTranslate: {
          'zh-Hans': [
            '主标题',
            ...Array.from({ length: 25 }, (_, i) => `别名${i + 1}`),
            '别名1',
            '主标题',
          ],
          'zh-Hant': ['繁体别名', '别名2'],
        },
        sites: [
          { site: 'aniList', id: '510' },
          { site: 'bangumi', id: '9008' },
        ],
      },
      {
        title: 'Ｆｕｌｌ　Ｗｉｄｔｈ！',
        titleTranslate: { 'zh-Hans': ['全角标题命中'] },
        sites: [{ site: 'bangumi', id: '9009' }],
      },
    ],
  };
  const customIndex = buildBangumiIndex(customBangumi);
  const start = week.weekStartEpoch;
  const rows = [
    customRow(2001, 501, start + 0 * 3600, { title: { native: 'アイディー作品', romaji: 'ID Work', english: null } }),
    customRow(2002, 502, start + 1 * 3600, { title: { native: 'Unique  Title!', romaji: '', english: null } }),
    customRow(2003, 503, start + 2 * 3600, { title: { native: '同名两个作品', romaji: 'Same A', english: null } }),
    customRow(2004, 504, start + 3 * 3600, { title: { native: '同名两个作品', romaji: 'Same B', english: null } }),
    customRow(2005, 505, start + 4 * 3600, { title: { native: '冲突标题', romaji: '', english: null } }),
    customRow(2006, 506, start + 5 * 3600, { title: { native: '没有中文名作品', romaji: 'No Zh Work', english: null } }),
    customRow(2007, 507, start + 6 * 3600, { title: { native: '', romaji: 'Romaji Fallback', english: 'English Fallback' } }),
    customRow(2008, 508, start + 7 * 3600, { title: { native: '', romaji: '', english: null } }),
    customRow(2009, 509, start + 8 * 3600, { title: { native: '原名优先作品', romaji: 'Native First', english: null } }),
    customRow(2010, 510, start + 9 * 3600, { title: { native: '别名上限作品', romaji: '', english: null } }),
    customRow(2011, 511, start + 10 * 3600, { title: { native: 'full width', romaji: '', english: null } }),
  ];
  const { doc, stats } = runTransform({
    rawSchedules: rows,
    bangumiIndex: customIndex,
    seasonMediaIds: [],
  });
  assert.deepEqual(validateScheduleDoc(doc), { ok: true, errors: [] });
  assert.deepEqual(assertScheduleInvariants(doc), []);
  const byMedia = new Map(doc.items.map((it) => [it.mediaId, it]));

  // ID 命中（sites.site 忽略大小写：aniList / anilist）
  const byId = byMedia.get(501);
  assert.equal(byId.title, 'ID 命中作品');
  assert.equal(byId.titleFromBangumi, true);
  assert.deepEqual(byId.aliases, ['ID 别名']);
  assert.equal(byId.bangumiId, '9001');
  assert.equal(byId.bangumiUrl, 'https://bgm.tv/subject/9001');

  // 唯一标题命中
  const byTitle = byMedia.get(502);
  assert.equal(byTitle.title, '唯一标题命中');
  assert.equal(byTitle.titleFromBangumi, true);
  assert.equal(byTitle.bangumiId, '9002');
  assert.deepEqual(byTitle.aliases, []);

  // 同名两作品：歧义不命中，保留原名，titleHits 不增
  for (const mediaId of [503, 504]) {
    const ambiguous = byMedia.get(mediaId);
    assert.equal(ambiguous.title, '同名两个作品');
    assert.equal(ambiguous.titleFromBangumi, false);
    assert.deepEqual(ambiguous.aliases, []);
    assert.equal(ambiguous.bangumiId, null);
    assert.equal(ambiguous.bangumiUrl, null);
    assert.equal(ambiguous.officialSite, null);
  }

  // ID 命中优先于标题歧义
  const idWins = byMedia.get(505);
  assert.equal(idWins.title, 'ID 优先作品');
  assert.equal(idWins.titleFromBangumi, true);
  assert.deepEqual(idWins.aliases, ['ID 优先别名']);
  assert.equal(idWins.bangumiId, '9005');

  // 命中条目但无 zh-Hans：回退 native，titleFromBangumi=false，仍带 bangumi 链接
  const noZh = byMedia.get(506);
  assert.equal(noZh.title, '没有中文名作品');
  assert.equal(noZh.titleFromBangumi, false);
  assert.deepEqual(noZh.aliases, []);
  assert.equal(noZh.bangumiId, '9007');
  assert.equal(noZh.bangumiUrl, 'https://bgm.tv/subject/9007');

  // 回退链：native → romaji → english → 未命名作品 #id
  const romajiFallback = byMedia.get(507);
  assert.equal(romajiFallback.title, 'Romaji Fallback');
  assert.equal(romajiFallback.titleNative, '');
  assert.equal(romajiFallback.titleRomaji, 'Romaji Fallback');
  assert.equal(romajiFallback.titleEnglish, 'English Fallback');
  assert.equal(romajiFallback.titleFromBangumi, false);
  assert.equal(romajiFallback.bangumiId, null);

  const untitled = byMedia.get(508);
  assert.equal(untitled.title, '未命名作品 #508');
  assert.equal(untitled.titleNative, '');
  assert.equal(untitled.titleRomaji, '');
  assert.equal(untitled.titleEnglish, null);

  const nativeFirst = byMedia.get(509);
  assert.equal(nativeFirst.title, '原名优先作品');
  assert.equal(nativeFirst.titleFromBangumi, false);

  // 别名：去重、去 title、保序（zh-Hans 其余 → zh-Hant）、上限 20
  const manyAliases = byMedia.get(510);
  assert.equal(manyAliases.title, '主标题');
  assert.equal(manyAliases.aliases.length, 20);
  assert.deepEqual(
    manyAliases.aliases,
    Array.from({ length: 20 }, (_, i) => `别名${i + 1}`),
  );
  assert.equal(new Set(manyAliases.aliases).size, 20);

  // 规范化标题匹配（NFKC、小写、去空白与标点）
  const fullWidth = byMedia.get(511);
  assert.equal(fullWidth.title, '全角标题命中');
  assert.equal(fullWidth.titleFromBangumi, true);

  // 统计：11 个不同 mediaId；ID 命中 4、标题命中 2、未命中 5
  assert.deepEqual(stats, { idHits: 4, titleHits: 2, unmatched: 5, matchedBy: 'mixed' });
  assert.equal(doc.meta.sources.bangumiData.idHits, 4);
  assert.equal(doc.meta.sources.bangumiData.titleHits, 2);
  assert.equal(doc.meta.sources.bangumiData.unmatched, 5);

  // 非法载荷的索引为空
  for (const payload of [null, undefined, {}, { items: 'x' }, { items: [null, { title: '' }] }, { items: [{}] }]) {
    const idx = buildBangumiIndex(payload);
    assert.equal(idx.byId.size, 0);
    assert.equal(idx.byTitle.size, 0);
  }
  assert.equal(buildBangumiIndex(customBangumi).byId.size, 4);
});

test('简介去标签/解码实体/压缩空白/2000 码点截断；URL 白名单', () => {
  assert.equal(cleanDescription('<p>A &amp; B<br>C &#x4e2d;</p>'), 'A & B C 中');
  assert.equal(cleanDescription('  a\n\t b   c  '), 'a b c');
  assert.equal(cleanDescription('<div>A</div><div>B</div>'), 'A B');
  assert.equal(cleanDescription('A&nbsp;&mdash;&nbsp;B'), 'A — B');
  assert.equal(cleanDescription('&#20013;&#x6587;'), '中文');
  // 十六进制前缀大小写都要解码（ENTITY_RE 与 decodeEntities 一致）
  assert.equal(cleanDescription('&#X4E2D;&#X6587;'), '中文');
  assert.equal(cleanDescription('&#X41;&AMP;'), 'A&');
  assert.equal(cleanDescription('&#X1F600;'), '😀');
  assert.equal(cleanDescription('&#X110000;'), '&#X110000;', '越界码点保持原样');
  assert.equal(cleanDescription('&lt;b&gt;hi&lt;/b&gt;'), 'hi');
  assert.equal(cleanDescription('&amp;amp;'), '&amp;');
  assert.equal(cleanDescription('&unknown; &'), '&unknown; &');
  assert.equal(cleanDescription('<p></p>'), '');
  assert.equal(cleanDescription(null), '');
  assert.equal(cleanDescription(undefined), '');
  assert.equal(cleanDescription(123), '');
  assert.equal(cleanDescription('<script>alert(1)</script>'), 'alert(1)');

  const exactly2000 = '字'.repeat(2000);
  assert.equal(cleanDescription(exactly2000), exactly2000);
  const over = cleanDescription('字'.repeat(2001));
  assert.equal(Array.from(over).length, 2001);
  assert.equal(over, '字'.repeat(2000) + '…');
  const emoji = cleanDescription('😀'.repeat(2001));
  assert.equal(Array.from(emoji).length, 2001);
  assert.equal(emoji.endsWith('…'), true);

  for (const bad of [
    null,
    undefined,
    42,
    '',
    '   ',
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,<b>x</b>',
    'vbscript:msgbox(1)',
    'ftp://example.com/a',
    '//example.com/a',
    '/relative',
    'example.com',
    'https://user:pass@example.com/',
  ]) {
    assert.equal(sanitizeExternalUrl(bad), null, String(bad));
  }
  assert.equal(sanitizeExternalUrl('http://example.com/'), 'http://example.com/');
  assert.equal(
    sanitizeExternalUrl(' https://example.com/path?q=1#x '),
    'https://example.com/path?q=1#x',
  );
  assert.equal(sanitizeExternalUrl('https://example.com'), 'https://example.com/');

  assert.equal(sanitizeAniListCoverUrl('https://s4.anilist.co/a.jpg'), 'https://s4.anilist.co/a.jpg');
  assert.equal(
    sanitizeAniListCoverUrl('https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx1.jpg'),
    'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx1.jpg',
  );
  for (const bad of [
    null,
    undefined,
    1,
    '',
    'http://s4.anilist.co/a.jpg',
    'https://evil.test/a.jpg',
    'https://s4.anilist.co.evil.test/a.jpg',
    'https://evil-anilist.co/a.jpg',
    'https://anilist.co/a.jpg',
    'https://s4.anilist.co@evil.test/a.jpg',
    'https://s4.anilist.co:8443/a.jpg',
    'javascript:alert(1)',
  ]) {
    assert.equal(sanitizeAniListCoverUrl(bad), null, String(bad));
  }
});

test('边界包含 weekStart、排除 weekEnd；genres 中文映射、未知保留、去重保序', () => {
  const baseRow = RAW_ROWS[0];
  const at = (id, epoch) => {
    const row = structuredClone(baseRow);
    row.id = id;
    row.airingAt = epoch;
    return row;
  };
  const rows = [
    at(3001, week.weekStartEpoch - 1),
    at(3002, week.weekStartEpoch),
    at(3003, week.weekEndEpoch - 1),
    at(3004, week.weekEndEpoch),
  ];
  const { doc } = runTransform({ rawSchedules: rows, seasonMediaIds: [] });
  assert.deepEqual(
    doc.items.map((it) => it.airingId),
    [3002, 3003],
  );
  assert.equal(doc.meta.weekStart, new Date(week.weekStartMs).toISOString());
  assert.equal(doc.meta.weekEnd, new Date(week.weekEndMs).toISOString());
  assert.equal(doc.items[1].weekday, 7);
  assert.equal(doc.items[1].date, '2026-12-20');
  assert.equal(doc.items[1].time, '23:59');
  assert.equal(doc.meta.seasonTotal, 0);
  assert.deepEqual(validateScheduleDoc(doc), { ok: true, errors: [] });
  assert.deepEqual(assertScheduleInvariants(doc), []);

  assert.deepEqual(
    normalizeGenres([
      'Action',
      'Adventure',
      'Comedy',
      'Drama',
      'Ecchi',
      'Fantasy',
      'Horror',
      'Mahou Shoujo',
      'Mecha',
      'Music',
      'Mystery',
      'Psychological',
      'Romance',
      'Sci-Fi',
      'Slice of Life',
      'Sports',
      'Supernatural',
      'Thriller',
    ]),
    [
      '动作',
      '冒险',
      '喜剧',
      '剧情',
      '福利',
      '奇幻',
      '恐怖',
      '魔法少女',
      '机甲',
      '音乐',
      '悬疑',
      '心理',
      '恋爱',
      '科幻',
      '日常',
      '运动',
      '超自然',
      '惊悚',
    ],
  );
  assert.deepEqual(
    normalizeGenres([
      'Sci-Fi',
      'Slice of Life',
      'Mahou Shoujo',
      'X-Genre',
      'Action',
      'Action',
      '动作',
      ' Sci-Fi ',
      '',
      null,
      5,
    ]),
    ['科幻', '日常', '魔法少女', 'X-Genre', '动作'],
  );
  assert.deepEqual(normalizeGenres(null), []);
  assert.deepEqual(normalizeGenres('Action'), []);

  // 夹具中的映射与未知类型保留
  const { doc: fixtureDoc } = runTransform();
  const mapped = fixtureDoc.items.find((it) => it.airingId === 1012);
  assert.deepEqual(mapped.genres, ['动作', 'X-Genre', '日常']);
  const normal = fixtureDoc.items.find((it) => it.airingId === 1001);
  assert.deepEqual(normal.genres, ['悬疑', '剧情']);
});

const CATALOG_MEDIA_FIELDS = [
  'mediaId',
  'idMal',
  'title',
  'titleNative',
  'titleRomaji',
  'titleEnglish',
  'aliases',
  'titleFromBangumi',
  'cover',
  'siteUrl',
  'bangumiId',
  'bangumiUrl',
  'officialSite',
  'genres',
  'averageScore',
  'episodes',
  'duration',
  'format',
  'status',
  'premiereSeason',
  'premiereYear',
  'startDate',
  'studios',
  'description',
  'descriptionZh',
  'descriptionSource',
  'descriptionSourceUrl',
];
const SCHEDULE_ONLY_FIELDS = ['airingId', 'airingAt', 'episode', 'weekday', 'date', 'time'];

test('transformSchedule 用 seasonMedia 构造 catalog：作品级字段与 items 同源，热度顺序、ID 去重与统计隔离', () => {
  const baseline = runTransform();
  const catalogOnly = {
    id: 900,
    idMal: 59000,
    type: 'ANIME',
    isAdult: false,
    title: { native: 'ユニーク作品', romaji: 'Unique Work', english: null },
    coverImage: { extraLarge: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx900.jpg' },
    siteUrl: 'https://anilist.co/anime/900',
    description: '<p>本季已完结、本周无排期</p>',
    genres: ['Action'],
    episodes: 12,
    duration: 24,
    format: 'TV',
    status: 'FINISHED',
    averageScore: 91,
    season: 'FALL',
    seasonYear: 2026,
    startDate: { year: 2026, month: 9, day: 1 },
    studios: { nodes: [{ name: 'Studio K' }] },
  };
  const baseMedia = structuredClone(RAW_ROWS.find((row) => row.id === 1001).media);
  const secondMedia = structuredClone(RAW_ROWS.find((row) => row.id === 1003).media);
  const seasonMedia = [
    catalogOnly,
    baseMedia,
    structuredClone(baseMedia),
    secondMedia,
    { id: 901, type: 'ANIME', isAdult: true },
    { id: 902, type: 'MANGA', isAdult: false },
  ];
  const titleLibrary = {
    '900': { title: '目录中文标题' },
    '101': { title: '标题库中文名' },
  };
  const descriptionLibrary = {
    '900': { zh: '目录中文简介 &amp; 测试', source: 'bangumi', sourceUrl: 'https://bgm.tv/subject/40002' },
    '101': { zh: '中文简介', source: 'self', sourceUrl: null },
  };

  const { doc, stats } = runTransform({ seasonMedia, titleLibrary, descriptionLibrary });

  assert.deepEqual(stats, baseline.stats);
  assert.deepEqual(doc.meta.sources.bangumiData, baseline.doc.meta.sources.bangumiData);
  assert.deepEqual(doc.meta.dayCounts, baseline.doc.meta.dayCounts);
  assert.equal(doc.meta.weekTotal, baseline.doc.meta.weekTotal);
  assert.equal(doc.meta.weekMediaTotal, baseline.doc.meta.weekMediaTotal);
  assert.equal(doc.meta.seasonTotal, baseline.doc.meta.seasonTotal);
  assert.deepEqual(doc.catalog.map((entry) => entry.mediaId), [900, 101, 103]);
  assert.deepEqual(validateScheduleDoc(doc), { ok: true, errors: [] });
  assert.deepEqual(assertScheduleInvariants(doc), []);

  const byMedia = new Map(doc.items.map((it) => [it.mediaId, it]));
  for (const entry of doc.catalog) {
    assert.deepEqual(Object.keys(entry).sort(), [...CATALOG_MEDIA_FIELDS].sort());
    for (const key of SCHEDULE_ONLY_FIELDS) {
      assert.equal(key in entry, false, `catalog 不得含排期字段 ${key}`);
    }
    const matched = byMedia.get(entry.mediaId);
    if (matched) {
      for (const key of CATALOG_MEDIA_FIELDS) {
        assert.deepEqual(entry[key], matched[key], `mediaId ${entry.mediaId} 字段 ${key} 不一致`);
      }
    }
  }

  const catalogOnlyEntry = doc.catalog[0];
  assert.equal(catalogOnlyEntry.title, '目录中文标题');
  assert.equal(catalogOnlyEntry.titleFromBangumi, true);
  assert.deepEqual(catalogOnlyEntry.aliases, ['獨特作品']);
  assert.equal(catalogOnlyEntry.bangumiId, '40002');
  assert.equal(catalogOnlyEntry.bangumiUrl, 'https://bgm.tv/subject/40002');
  assert.equal(catalogOnlyEntry.officialSite, 'https://example.com/unique');
  assert.equal(catalogOnlyEntry.descriptionZh, '目录中文简介 & 测试');
  assert.equal(catalogOnlyEntry.descriptionSource, 'bangumi');
  assert.equal(catalogOnlyEntry.descriptionSourceUrl, 'https://bgm.tv/subject/40002');
  assert.equal(catalogOnlyEntry.description, '本季已完结、本周无排期');
  assert.equal(doc.catalog[1].title, '标题库中文名');
  assert.equal(doc.catalog[1].descriptionZh, '中文简介');
  assert.equal(doc.catalog[1].descriptionSource, 'self');
  assert.equal(doc.catalog[1].descriptionSourceUrl, null);

  const withoutCatalog = runTransform();
  assert.deepEqual(withoutCatalog.doc.catalog, []);
  assert.deepEqual(validateScheduleDoc(withoutCatalog.doc), { ok: true, errors: [] });
  assert.deepEqual(assertScheduleInvariants(withoutCatalog.doc), []);

  const emptyCatalog = runTransform({ seasonMedia: [] });
  assert.deepEqual(emptyCatalog.doc.catalog, []);
});
