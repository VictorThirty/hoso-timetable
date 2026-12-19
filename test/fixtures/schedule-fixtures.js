/**
 * 测试数据（仅用于离线测试与 E2E 夹具）：放送表 schedule.json 与运行时响应体工厂。
 *
 * - 所有文档都由原始 AniList 风格放送行经真实 `transformSchedule` 生成，并通过
 *   `validateScheduleDoc` + `assertScheduleInvariants` 自检；不手改 summary。
 * - 名称与核心规模固定：ready / empty-today / empty-week / multi-edge / stale / new-week。
 * - 不进入生产构建或界面；T4/T6/T8–T11 复用。
 */

import { readFileSync } from 'node:fs';

import { getNextRefreshAt, getWeekInfo } from '../../shared/time.js';
import { buildBangumiIndex, transformSchedule } from '../../server/lib/transform.js';
import { assertScheduleInvariants, validateScheduleDoc } from '../../server/lib/schema.js';

export const TEST_DATA_MARKER = '测试数据（仅用于离线测试夹具，非真实排期数据）';

export const FIXTURE_NOWS = Object.freeze({
  ready: '2026-12-19T19:00:00+08:00',
  'empty-today': '2026-12-14T19:00:00+08:00',
  'empty-week': '2026-12-19T19:00:00+08:00',
  'multi-edge': '2026-12-16T19:00:00+08:00',
  stale: '2026-12-20T23:59:50+08:00',
  'new-week': '2026-12-21T00:00:05+08:00',
});

const BANGUMI_VERSION = '0.3.241';
const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const REQUEST_COUNT = 6;

const FIXTURE_MARK = '测试数据：仅用于离线测试夹具，非真实排期/上游数据。';
const LONG_TITLE =
  '转生成为异世界最强炼金术师的我在王立学院开启了悠闲自在的第二人生却意外卷入王国继承权争夺战与古老魔导书封印之谜的漫长冒险物语以及伙伴们的羁绊与告别';

const BANGUMI_FIXTURE = JSON.parse(
  readFileSync(new URL('./bangumi-data.json', import.meta.url), 'utf8'),
);
const SEASONS_FIXTURE = JSON.parse(
  readFileSync(new URL('./anilist-seasons.json', import.meta.url), 'utf8'),
);
const BANGUMI_INDEX = buildBangumiIndex(BANGUMI_FIXTURE);
const SEASON_MEDIA_IDS = SEASONS_FIXTURE.data.Page.media.map((m) => m.id);

const BANGUMI_BY_ANILIST_ID = new Map();
for (const item of BANGUMI_FIXTURE.items ?? []) {
  for (const site of item.sites ?? []) {
    if (
      typeof site.site === 'string' &&
      site.site.toLowerCase() === 'anilist' &&
      /^\d+$/.test(String(site.id))
    ) {
      BANGUMI_BY_ANILIST_ID.set(String(site.id), item);
    }
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepMerge(base, patch) {
  if (!isPlainObject(patch)) return patch === undefined ? base : structuredClone(patch);
  const out = isPlainObject(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = deepMerge(out[key], value);
    } else {
      out[key] = structuredClone(value);
    }
  }
  return out;
}

function range(start, endInclusive) {
  const out = [];
  for (let n = start; n <= endInclusive; n += 1) out.push(n);
  return out;
}

/** 北京时间基准周（默认 2026-12-19 周六 19:00 所在周：2026-12-14 .. 2026-12-20）。 */
export function makeBaseWeek(nowIso = FIXTURE_NOWS.ready) {
  return getWeekInfo(Date.parse(nowIso));
}

function defaultRawAiring() {
  return {
    id: 900001,
    mediaId: 900001,
    episode: 1,
    airingAt: Date.parse('2026-12-19T19:30:00+08:00') / 1000,
    media: {
      id: 900001,
      idMal: 990001,
      type: 'ANIME',
      isAdult: false,
      title: {
        romaji: 'Test Romaji Title',
        native: 'テスト作品',
        english: 'Test English Title',
      },
      coverImage: {
        extraLarge:
          'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx900001.jpg',
        large:
          'https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx900001.jpg',
      },
      siteUrl: 'https://anilist.co/anime/900001',
      description: '<p>测试数据：默认放送行简介。</p>',
      genres: ['Action', 'Fantasy'],
      episodes: 12,
      duration: 24,
      format: 'TV',
      status: 'RELEASING',
      averageScore: 80,
      popularity: 1000,
      season: 'FALL',
      seasonYear: 2026,
      startDate: { year: 2026, month: 10, day: 3 },
      studios: { nodes: [{ name: '测试工作室' }] },
    },
  };
}

/**
 * 生成一条原始 AniList AiringSchedule 风格行（深合并嵌套对象；数组与原始值替换）。
 * mediaId 与 media.id 自动保持同步（除非显式同时覆盖两者）。
 */
export function makeRawAiring(overrides = {}) {
  const merged = deepMerge(defaultRawAiring(), isPlainObject(overrides) ? overrides : {});
  if (isPlainObject(merged.media)) {
    const mediaOverrides = isPlainObject(overrides) ? overrides.media : undefined;
    const mediaIdOverridden = isPlainObject(overrides) && overrides.mediaId !== undefined;
    const mediaIdFieldOverridden = isPlainObject(mediaOverrides) && mediaOverrides.id !== undefined;
    if (!mediaIdOverridden && mediaIdFieldOverridden) merged.mediaId = merged.media.id;
    if (!mediaIdFieldOverridden) merged.media.id = merged.mediaId;
  }
  return merged;
}

function bangumiEntryFor(mediaId) {
  const entry = BANGUMI_BY_ANILIST_ID.get(String(mediaId));
  if (!entry) throw new Error(`bangumi-data 夹具缺少 aniList id ${mediaId}`);
  return entry;
}

function buildFixtureMedia(mediaId, overrides = {}) {
  const entry = bangumiEntryFor(mediaId);
  const zh = entry.titleTranslate?.['zh-Hans']?.[0] ?? `作品 ${mediaId}`;
  const base = {
    id: mediaId,
    idMal: 980000 + (mediaId % 100000),
    type: 'ANIME',
    isAdult: false,
    title: { romaji: '', native: entry.title, english: null },
    coverImage: {
      extraLarge: `https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx${mediaId}.jpg`,
      large: null,
    },
    siteUrl: `https://anilist.co/anime/${mediaId}`,
    description: `<p>测试数据：${zh} 的本周放送简介。</p>`,
    genres: ['Drama'],
    episodes: 12,
    duration: 24,
    format: 'TV',
    status: 'RELEASING',
    averageScore: 78,
    popularity: 1000,
    season: 'FALL',
    seasonYear: 2026,
    startDate: { year: 2026, month: 10, day: 7 },
    studios: { nodes: [{ name: '测试工作室' }] },
  };
  return deepMerge(base, overrides);
}

const GENRE_ROTATION = [
  ['Action', 'Adventure'],
  ['Comedy', 'Slice of Life'],
  ['Fantasy', 'Adventure'],
  ['Romance', 'Comedy'],
  ['Mecha', 'Sci-Fi'],
  ['Drama', 'Mystery'],
  ['Supernatural', 'Horror'],
  ['Music', 'Slice of Life'],
  ['Sports', 'Comedy'],
  ['Psychological', 'Thriller'],
  ['Mahou Shoujo', 'Fantasy'],
  ['Fantasy', 'Action'],
  ['Sci-Fi', 'Action'],
  ['Mystery', 'Drama'],
  ['Ecchi', 'Comedy'],
  ['Adventure', 'Fantasy'],
];
const GENERIC_STUDIOS = [
  'MAPPA',
  'CloverWorks',
  'WIT STUDIO',
  '京都动画',
  'A-1 Pictures',
  'Bones',
  'TRIGGER',
  'P.A.WORKS',
  '动画工房',
  'J.C.STAFF',
];

const READY_SPECIAL_MEDIA = {
  810001: buildFixtureMedia(810001, {
    idMal: 981001,
    title: {
      romaji: 'Isekai Renkinjutsushi no Nagaki Hibi',
      native: '異世界錬金術師の長き日々',
      english: 'The Long Alchemy Chronicles',
    },
    coverImage: { extraLarge: null, large: null },
    description: '',
    genres: ['Slice of Life'],
    episodes: null,
    duration: null,
    averageScore: null,
    startDate: { year: 2026, month: 10, day: 2 },
    studios: { nodes: [{ name: '长标题工房' }] },
  }),
  810002: buildFixtureMedia(810002, {
    title: {
      native: '薬屋のひとりごと 二期',
      romaji: 'Kusuriya no Hitorigoto',
      english: 'The Apothecary Diaries Season 2',
    },
    genres: ['Mystery', 'Drama'],
    averageScore: 84,
    episodes: 24,
    startDate: { year: 2026, month: 10, day: 3 },
    studios: { nodes: [{ name: 'OLM' }, { name: 'TOHO animation' }] },
    description: '<p>测试数据：宫廷药师猫猫的续篇。</p>',
  }),
  810003: buildFixtureMedia(810003, {
    title: {
      native: '药屋少女的独语',
      romaji: 'Kusuriya no Dokugo',
      english: 'Apothecary Monologue',
    },
    genres: ['Mystery', 'Drama'],
    averageScore: 79,
    episodes: 12,
    startDate: { year: 2026, month: 10, day: 5 },
    studios: { nodes: [{ name: '工作室B' }] },
    description: '<p>测试数据：另一个译名的版本。</p>',
  }),
  810004: buildFixtureMedia(810004, {
    title: {
      native: '薬剤師の少女',
      romaji: 'Yakuzaishi no Shoujo',
      english: 'The Pharmacist Girl',
    },
    genres: ['Mystery', 'Drama'],
    averageScore: 81,
    episodes: 13,
    startDate: { year: 2026, month: 10, day: 6 },
    studios: { nodes: [{ name: '工作室C' }] },
    description: '<p>测试数据：药剂师少女的谜案。</p>',
  }),
};

function buildReadyGenericMedia(mediaId) {
  const index = mediaId - 810005;
  return buildFixtureMedia(mediaId, {
    idMal: 980000 + index,
    genres: GENRE_ROTATION[index % GENRE_ROTATION.length],
    episodes: [12, 13, 24, 25, 11, 6][index % 6],
    duration: [24, 23, 25, 22][index % 4],
    format: index % 9 === 0 ? 'ONA' : index % 13 === 0 ? 'MOVIE' : 'TV',
    status: index % 10 === 0 ? 'FINISHED' : 'RELEASING',
    averageScore: 70 + (index % 25),
    popularity: 1000 + index * 37,
    season: 'FALL',
    seasonYear: 2026,
    startDate: { year: 2026, month: 9 + (index % 3), day: 1 + (index % 28) },
    studios: { nodes: [{ name: GENERIC_STUDIOS[index % GENERIC_STUDIOS.length] }] },
  });
}

function readyMedia(mediaId) {
  if (READY_SPECIAL_MEDIA[mediaId]) return READY_SPECIAL_MEDIA[mediaId];
  return buildReadyGenericMedia(mediaId);
}

// 每日放送时刻（北京时间）；合计 81 条、与 dayCounts [12,9,13,11,15,12,9] 一致
const READY_DAY_TIMES = {
  1: ['09:30', '10:30', '11:30', '12:30', '13:30', '14:30', '15:30', '16:30', '17:30', '18:30', '20:00', '21:00'],
  2: ['10:00', '12:00', '14:00', '15:30', '17:00', '18:30', '20:00', '21:00', '22:00'],
  3: ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00'],
  4: ['09:00', '10:00', '11:00', '12:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00'],
  5: ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00', '22:00', '23:00'],
  6: ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '18:30', '19:30'],
  7: ['10:00', '11:30', '13:00', '14:30', '16:00', '17:30', '19:00', '20:30', '22:00'],
};

const READY_SPECIAL_SLOTS = {
  '1|21:00': { mediaId: 810002, episode: 8 }, // 搜索“药屋”中文标题命中
  '2|22:00': { mediaId: 810003, episode: 3 }, // 搜索“药屋”原名命中
  '4|20:00': { mediaId: 810004, episode: 5 }, // 搜索“药屋”别名命中
  '6|09:00': { mediaId: 810001, episode: 1 }, // 70+ 字长标题 + 全空字段
};

// 5 部作品各两场：占用余下 77 个时段中的 10 个
const READY_PAIR_LAYOUT = [
  [0, 17],
  [12, 30],
  [24, 44],
  [36, 58],
  [50, 67],
];
const READY_PAIRED_IDS = [810072, 810073, 810074, 810075, 810076];
const READY_SINGLE_IDS = range(810005, 810071); // 67 部

function buildReadyRows() {
  const week = makeBaseWeek(FIXTURE_NOWS.ready);
  const slots = [];
  for (const [weekdayKey, times] of Object.entries(READY_DAY_TIMES)) {
    const weekday = Number(weekdayKey);
    const date = week.weekDays[weekday - 1].date;
    for (const time of times) {
      const airingAt = Date.parse(`${date}T${time}:00+08:00`) / 1000;
      slots.push({ weekday, date, time, airingAt });
    }
  }
  if (slots.length !== 81) throw new Error(`ready 夹具时段数错误：${slots.length}`);

  const remaining = slots.filter((slot) => !READY_SPECIAL_SLOTS[`${slot.weekday}|${slot.time}`]);
  if (remaining.length !== 77) throw new Error(`ready 夹具余下时段数错误：${remaining.length}`);

  const assigned = new Array(remaining.length).fill(null);
  READY_PAIR_LAYOUT.forEach(([first, second], idx) => {
    const mediaId = READY_PAIRED_IDS[idx];
    assigned[first] = { mediaId, episode: 1 };
    assigned[second] = { mediaId, episode: 2 };
  });
  let singleIndex = 0;
  for (let i = 0; i < assigned.length; i += 1) {
    if (assigned[i]) continue;
    const mediaId = READY_SINGLE_IDS[singleIndex];
    if (mediaId === undefined) throw new Error('ready 夹具单位置媒体不足');
    assigned[i] = { mediaId, episode: 1 + (singleIndex % 12) };
    singleIndex += 1;
  }
  if (singleIndex !== READY_SINGLE_IDS.length) {
    throw new Error(`ready 夹具单位置媒体未用完：${singleIndex}`);
  }

  const rows = [];
  let remainingIndex = 0;
  let airingId = 710001;
  for (const slot of slots) {
    const key = `${slot.weekday}|${slot.time}`;
    const spec = READY_SPECIAL_SLOTS[key] ?? assigned[remainingIndex];
    if (!READY_SPECIAL_SLOTS[key]) remainingIndex += 1;
    rows.push(
      makeRawAiring({
        id: airingId,
        mediaId: spec.mediaId,
        episode: spec.episode,
        airingAt: slot.airingAt,
        media: readyMedia(spec.mediaId),
      }),
    );
    airingId += 1;
  }
  return rows;
}

function buildReadyRaw() {
  return buildReadyRows();
}

function buildEmptyTodayRaw() {
  const at = (iso) => Date.parse(iso) / 1000;
  return [
    makeRawAiring({
      id: 720001,
      mediaId: 820001,
      episode: 1,
      airingAt: at('2026-12-16T19:30:00+08:00'),
      media: buildFixtureMedia(820001, { genres: ['Drama', 'Slice of Life'], averageScore: 80 }),
    }),
    makeRawAiring({
      id: 720002,
      mediaId: 820002,
      episode: 2,
      airingAt: at('2026-12-17T21:00:00+08:00'),
      media: buildFixtureMedia(820002, { genres: ['Drama', 'Mystery'], averageScore: 82 }),
    }),
    makeRawAiring({
      id: 720003,
      mediaId: 820003,
      episode: 1,
      airingAt: at('2026-12-20T20:00:00+08:00'),
      media: buildFixtureMedia(820003, { genres: ['Fantasy', 'Adventure'], averageScore: 77 }),
    }),
  ];
}

function buildMultiEdgeRaw() {
  const at = (iso) => Date.parse(iso) / 1000;
  const pairedMedia = buildFixtureMedia(830001, {
    genres: ['Drama', 'Mystery'],
    duration: null, // 缺失时长按 30 分钟回退：开场 30 分钟后才 ended
  });
  return [
    makeRawAiring({
      id: 730001,
      mediaId: 830001,
      episode: 1,
      airingAt: at('2026-12-16T19:30:00+08:00'),
      media: pairedMedia,
    }),
    makeRawAiring({
      id: 730002,
      mediaId: 830002,
      episode: null,
      airingAt: at('2026-12-16T20:30:00+08:00'),
      media: buildFixtureMedia(830002, { genres: ['Comedy', 'Slice of Life'] }),
    }),
    makeRawAiring({
      id: 730003,
      mediaId: 830001,
      episode: 2,
      airingAt: at('2026-12-16T21:00:00+08:00'),
      media: pairedMedia,
    }),
    makeRawAiring({
      id: 730004,
      mediaId: 830003,
      episode: 0,
      airingAt: at('2026-12-16T22:00:00+08:00'),
      media: buildFixtureMedia(830003, { genres: ['Fantasy', 'Action'] }),
    }),
  ];
}

function buildEmptyWeekRaw() {
  return [
    makeRawAiring({
      id: 760001,
      mediaId: 860001,
      episode: 1,
      airingAt: Date.parse('2026-12-16T19:30:00+08:00') / 1000,
      media: {
        id: 860001,
        isAdult: true,
        title: { native: '成人向作品', romaji: 'Adult Row', english: null },
      },
    }),
    makeRawAiring({
      id: 760002,
      mediaId: 860002,
      episode: 1,
      airingAt: Date.parse('2026-12-17T19:30:00+08:00') / 1000,
      media: {
        id: 860002,
        type: 'MANGA',
        title: { native: '漫画作品', romaji: 'Manga Row', english: null },
      },
    }),
  ];
}

function buildStaleRaw() {
  const at = (iso) => Date.parse(iso) / 1000;
  return [
    makeRawAiring({
      id: 740001,
      mediaId: 840001,
      episode: 2,
      airingAt: at('2026-12-19T19:30:00+08:00'),
      media: buildFixtureMedia(840001, { genres: ['Drama', 'Adventure'], averageScore: 81 }),
    }),
    makeRawAiring({
      id: 740002,
      mediaId: 840002,
      episode: 4,
      airingAt: at('2026-12-20T20:00:00+08:00'),
      media: buildFixtureMedia(840002, { genres: ['Mystery', 'Supernatural'], averageScore: 79 }),
    }),
    makeRawAiring({
      id: 740003,
      mediaId: 840003,
      episode: 1,
      airingAt: at('2026-12-20T21:30:00+08:00'),
      media: buildFixtureMedia(840003, { genres: ['Romance', 'Drama'], averageScore: 83 }),
    }),
  ];
}

function buildNewWeekRaw() {
  const at = (iso) => Date.parse(iso) / 1000;
  return [
    makeRawAiring({
      id: 750001,
      mediaId: 850001,
      episode: 1,
      airingAt: at('2026-12-21T01:00:00+08:00'),
      media: buildFixtureMedia(850001, { genres: ['Fantasy', 'Adventure'], averageScore: 80 }),
    }),
    makeRawAiring({
      id: 750002,
      mediaId: 850002,
      episode: 1,
      airingAt: at('2026-12-21T19:30:00+08:00'),
      media: buildFixtureMedia(850002, { genres: ['Drama', 'Mystery'], averageScore: 78 }),
    }),
    makeRawAiring({
      id: 750003,
      mediaId: 850003,
      episode: 1,
      airingAt: at('2026-12-22T22:00:00+08:00'),
      media: buildFixtureMedia(850003, { genres: ['Slice of Life', 'Comedy'], averageScore: 82 }),
    }),
    makeRawAiring({
      id: 750004,
      mediaId: 850004,
      episode: 1,
      airingAt: at('2026-12-27T20:00:00+08:00'),
      media: buildFixtureMedia(850004, { genres: ['Action', 'Mecha'], averageScore: 84 }),
    }),
  ];
}

function buildDocFor(name) {
  let rawSchedules;
  switch (name) {
    case 'ready':
      rawSchedules = buildReadyRaw();
      break;
    case 'empty-today':
      rawSchedules = buildEmptyTodayRaw();
      break;
    case 'empty-week':
      rawSchedules = buildEmptyWeekRaw();
      break;
    case 'multi-edge':
      rawSchedules = buildMultiEdgeRaw();
      break;
    case 'stale':
      rawSchedules = buildStaleRaw();
      break;
    case 'new-week':
      rawSchedules = buildNewWeekRaw();
      break;
    default:
      throw new Error(`未知的夹具名称：${String(name)}`);
  }
  const nowIso = FIXTURE_NOWS[name];
  const nowMs = Date.parse(nowIso);
  const week = getWeekInfo(nowMs);
  const fetchedAt = new Date(nowMs).toISOString();
  const { doc } = transformSchedule({
    rawSchedules,
    seasonMediaIds: SEASON_MEDIA_IDS,
    week,
    bangumiIndex: BANGUMI_INDEX,
    bangumiSource: {
      mode: 'cache',
      version: BANGUMI_VERSION,
      fetchedAt,
      fallbacks: { remote: false, cache: false, bundled: false },
    },
    nowMs,
    fetchedAt,
    requests: REQUEST_COUNT,
    endpoint: ANILIST_ENDPOINT,
  });
  return doc;
}

/**
 * 生成固定名称的测试数据文档（{schemaVersion:1, meta, items}），并自检 schema 与不变量。
 * 每次调用返回全新对象，调用方可安全修改。
 */
export function makeScheduleDoc({ name = 'ready' } = {}) {
  const doc = buildDocFor(name);
  const validation = validateScheduleDoc(doc);
  if (!validation.ok) {
    throw new Error(`夹具 ${name} 未通过 schema：${validation.errors.join('; ')}`);
  }
  const invariantErrors = assertScheduleInvariants(doc);
  if (invariantErrors.length > 0) {
    throw new Error(`夹具 ${name} 不满足不变量：${invariantErrors.join('; ')}`);
  }
  return doc;
}

/**
 * 把存储文档包装成 GET /api/schedule 的 200 运行时响应体 `{meta, items, serverNow}`：
 * - meta 附加 isStale/lastAttemptAt/lastError/refreshing/manualCooldownSec/manualRefreshAvailableAt/authRequired；
 * - meta.nextRefreshAt 按 nowIso 重算；serverNow 来自 nowIso；
 * - 不修改传入的 doc。
 * lastOk 仅为调用签名对齐保留（响应信封不暴露 lastOk，lastError 以传入值为准）。
 */
export function makeRuntimeBody(
  doc,
  {
    nowIso = FIXTURE_NOWS.ready,
    isStale = false,
    lastError = null,
    refreshing = false,
    manualCooldownSec = 0,
    manualRefreshAvailableAt = null,
    authRequired = false,
    lastAttemptAt = null,
    lastOk = true,
  } = {},
) {
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.items) || !isPlainObject(doc.meta)) {
    throw new TypeError('makeRuntimeBody 需要有效的 schedule 文档');
  }
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) throw new RangeError(`无效的 nowIso：${String(nowIso)}`);
  void lastOk;

  const clone = structuredClone(doc);
  const meta = clone.meta;
  meta.nextRefreshAt = new Date(getNextRefreshAt(nowMs)).toISOString();
  meta.isStale = Boolean(isStale);
  meta.lastAttemptAt = lastAttemptAt ?? null;
  meta.lastError = lastError === null || lastError === undefined ? null : structuredClone(lastError);
  meta.refreshing = Boolean(refreshing);
  meta.manualCooldownSec = manualCooldownSec;
  meta.manualRefreshAvailableAt = manualRefreshAvailableAt ?? null;
  meta.authRequired = Boolean(authRequired);

  return {
    meta,
    items: clone.items,
    serverNow: new Date(nowMs).toISOString(),
  };
}

export const FIXTURE_META = Object.freeze({
  marker: TEST_DATA_MARKER,
  bangumiVersion: BANGUMI_VERSION,
  anilistEndpoint: ANILIST_ENDPOINT,
  sourceNotice: FIXTURE_MARK,
  longTitle: LONG_TITLE,
});
