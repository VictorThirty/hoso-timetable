import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createAniListProvider, ANILIST_ENDPOINT } from '../providers/anilist.js';
import {
  createBangumiDataProvider,
  readBangumiVersion,
  validateBangumiPayload,
} from '../providers/bangumi-data.js';
import { createRefreshBudget } from '../lib/fetch-json.js';
import { RefreshError } from '../lib/errors.js';

const NOW = Date.parse('2026-12-19T04:00:05.000Z');
const DATE_HEADER = 'Sat, 19 Dec 2026 04:00:00 GMT';

function makeStub(responses) {
  const calls = [];
  const fetchJson = async (req) => {
    calls.push(req);
    const next = responses[calls.length - 1];
    if (next === undefined) throw new Error(`unexpected fetchJson call #${calls.length}`);
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next(req, calls.length);
    return next;
  };
  return { calls, fetchJson };
}

function anilistResponse(json, { attempts = 1, dateHeader = DATE_HEADER } = {}) {
  return {
    json,
    status: 200,
    headers: new Headers(dateHeader ? { date: dateHeader } : {}),
    attempts,
    dateHeader,
  };
}

function weekPage({ rows = [], hasNext = false }) {
  return anilistResponse({
    data: { Page: { pageInfo: { hasNextPage: hasNext }, airingSchedules: rows } },
  });
}

function seasonPage({ ids = [], hasNext = false }) {
  return anilistResponse({
    data: { Page: { pageInfo: { hasNextPage: hasNext }, media: ids.map((id) => ({ id })) } },
  });
}

function seasonMediaPage({ media = [], hasNext = false, attempts = 1 } = {}) {
  return anilistResponse(
    { data: { Page: { pageInfo: { hasNextPage: hasNext }, media } } },
    { attempts },
  );
}

function mediaFieldLines(query) {
  const match = /media(?:\([^)]*\))?\s*\{([\s\S]*?)\n\s*\}/.exec(query);
  assert.ok(match, '查询缺少 media 字段集');
  return match[1].split('\n').map((line) => line.trim()).filter(Boolean);
}

function makeWeek() {
  return { weekStartEpoch: 1000, weekEndEpoch: 2000 };
}

// ---------- AniList ----------

test('AniList 周查询传 airingAt_greater=weekStartEpoch-1，50/页，最多 10 页', async () => {
  const row1 = { id: 1, mediaId: 10, episode: 1, airingAt: 1500, media: { id: 10 } };
  const row2 = { id: 2, mediaId: 11, episode: 2, airingAt: 1600, media: { id: 11 } };
  const stub = makeStub([
    weekPage({ rows: [row1], hasNext: true }),
    weekPage({ rows: [row2], hasNext: false }),
  ]);
  const provider = createAniListProvider({ fetchJson: stub.fetchJson, now: () => NOW });
  const budget = createRefreshBudget(55_000, () => NOW);

  const res = await provider.fetchWeekSchedule({ week: makeWeek(), budget });

  assert.equal(stub.calls.length, 2);
  const first = stub.calls[0];
  assert.equal(first.url, ANILIST_ENDPOINT);
  assert.equal(ANILIST_ENDPOINT, 'https://graphql.anilist.co');
  assert.equal(first.method, 'POST');
  assert.equal(first.graphql, true);
  assert.equal(first.maxBytes, 2 * 1024 * 1024);
  assert.equal(first.budget, budget);
  assert.equal(first.headers['Content-Type'], 'application/json');

  const body1 = JSON.parse(first.body);
  assert.deepEqual(body1.variables, { page: 1, from: 999, to: 2000 });
  for (const fragment of [
    'Page(page: $page, perPage: 50)',
    'pageInfo { hasNextPage }',
    'airingSchedules(airingAt_greater: $from, airingAt_lesser: $to, sort: TIME)',
    'mediaId',
    'episode',
    'airingAt',
    'description(asHtml: false)',
    'coverImage { extraLarge large }',
    'studios(isMain: true) { nodes { name } }',
    'startDate { year month day }',
    'title { romaji native english }',
  ]) {
    assert.ok(body1.query.includes(fragment), `周查询缺少片段：${fragment}`);
  }

  const body2 = JSON.parse(stub.calls[1].body);
  assert.deepEqual(body2.variables, { page: 2, from: 999, to: 2000 });

  assert.deepEqual(res.rawSchedules, [row1, row2]);
  assert.equal(res.requests, 2);
  assert.equal(res.fetchedAt, new Date(NOW).toISOString());
  assert.equal(res.dateHeader, DATE_HEADER);
  assert.equal(res.clockSkewMs, Date.parse(DATE_HEADER) - NOW);

  // 第 10 页仍有下一页 → payload_too_large
  const overflow = makeStub(
    Array.from({ length: 10 }, () => weekPage({ rows: [], hasNext: true })),
  );
  const provider2 = createAniListProvider({ fetchJson: overflow.fetchJson, now: () => NOW });
  await assert.rejects(
    provider2.fetchWeekSchedule({ week: makeWeek(), budget: createRefreshBudget(55_000, () => NOW) }),
    (err) => err instanceof RefreshError && err.code === 'payload_too_large',
  );
  assert.equal(overflow.calls.length, 10);
  assert.equal(JSON.parse(overflow.calls[9].body).variables.page, 10);
});

test('AniList 请求数按 attempts 累计（含重试），无 Date 头时 clockSkewMs 为 null', async () => {
  const stub = makeStub([
    weekPage({ rows: [{ id: 1, mediaId: 10, airingAt: 1500, media: { id: 10 } }], hasNext: false }),
  ]);
  stub.calls.length; // no-op
  const fetchJson = async (req) => {
    stub.calls.push(req);
    return { ...weekPage({ rows: [{ id: 1, mediaId: 10, airingAt: 1500, media: { id: 10 } }] }), attempts: 2, dateHeader: null };
  };
  const provider = createAniListProvider({ fetchJson, now: () => NOW });
  const res = await provider.fetchWeekSchedule({
    week: makeWeek(),
    budget: createRefreshBudget(55_000, () => NOW),
  });
  assert.equal(res.requests, 2);
  assert.equal(res.dateHeader, null);
  assert.equal(res.clockSkewMs, null);
});

test('AniList seasons 各自分页、按 ID 去重合并、不改 item 集合', async () => {
  const seasons = [
    { season: 'FALL', seasonYear: 2026 },
    { season: 'WINTER', seasonYear: 2027 },
  ];
  const seasonsSnapshot = JSON.parse(JSON.stringify(seasons));
  const stub = makeStub([
    seasonPage({ ids: [1, 2], hasNext: true }),
    seasonPage({ ids: [2, 3], hasNext: false }),
    seasonPage({ ids: [3, 4], hasNext: true }),
    seasonPage({ ids: [5], hasNext: false }),
  ]);
  const provider = createAniListProvider({ fetchJson: stub.fetchJson, now: () => NOW });

  const res = await provider.fetchSeasonMediaIds({
    seasons,
    budget: createRefreshBudget(55_000, () => NOW),
  });

  assert.equal(stub.calls.length, 4);
  const vars = stub.calls.map((c) => JSON.parse(c.body).variables);
  assert.deepEqual(vars, [
    { page: 1, season: 'FALL', seasonYear: 2026 },
    { page: 2, season: 'FALL', seasonYear: 2026 },
    { page: 1, season: 'WINTER', seasonYear: 2027 },
    { page: 2, season: 'WINTER', seasonYear: 2027 },
  ]);
  const query = JSON.parse(stub.calls[0].body).query;
  for (const fragment of [
    'Page(page: $page, perPage: 50)',
    'media(season: $season, seasonYear: $seasonYear, type: ANIME, isAdult: false, sort: [POPULARITY_DESC])',
  ]) {
    assert.ok(query.includes(fragment), `当季查询缺少片段：${fragment}`);
  }
  assert.match(
    query,
    /media\(season: \$season, seasonYear: \$seasonYear, type: ANIME, isAdult: false, sort: \[POPULARITY_DESC\]\)\s*\{\s*id\b/,
  );
  assert.equal(stub.calls[0].graphql, true);
  assert.equal(stub.calls[0].maxBytes, 2 * 1024 * 1024);

  assert.deepEqual(res.mediaIds, [1, 2, 3, 4, 5]);
  assert.equal(res.requests, 4);
  assert.deepEqual(seasons, seasonsSnapshot);

  // 当季查询第 10 页仍有下一页同样 payload_too_large
  const overflow = makeStub(
    Array.from({ length: 10 }, () => seasonPage({ ids: [1], hasNext: true })),
  );
  const provider2 = createAniListProvider({ fetchJson: overflow.fetchJson, now: () => NOW });
  await assert.rejects(
    provider2.fetchSeasonMediaIds({
      seasons: [{ season: 'FALL', seasonYear: 2026 }],
      budget: createRefreshBudget(55_000, () => NOW),
    }),
    (err) => err instanceof RefreshError && err.code === 'payload_too_large',
  );
  assert.equal(overflow.calls.length, 10);
});

test('SEASON_QUERY 的 media 字段集与周查询一致，包含标题/评分/简介等元数据', async () => {
  const stub = makeStub([weekPage({ rows: [], hasNext: false }), seasonPage({ ids: [1], hasNext: false })]);
  const provider = createAniListProvider({ fetchJson: stub.fetchJson, now: () => NOW });
  const budget = createRefreshBudget(55_000, () => NOW);

  await provider.fetchWeekSchedule({ week: makeWeek(), budget });
  await provider.fetchSeasonMediaIds({ seasons: [{ season: 'FALL', seasonYear: 2026 }], budget });

  const weekQuery = JSON.parse(stub.calls[0].body).query;
  const seasonQuery = JSON.parse(stub.calls[1].body).query;
  assert.deepEqual(mediaFieldLines(seasonQuery), mediaFieldLines(weekQuery));
  for (const fragment of [
    'media(season: $season, seasonYear: $seasonYear, type: ANIME, isAdult: false, sort: [POPULARITY_DESC])',
    'title { romaji native english }',
    'averageScore',
    'description(asHtml: false)',
    'coverImage { extraLarge large }',
    'studios(isMain: true) { nodes { name } }',
    'startDate { year month day }',
  ]) {
    assert.ok(seasonQuery.includes(fragment), `当季目录查询缺少片段：${fragment}`);
  }
});

test('fetchSeasonCatalog 逐季分页、过滤非 ANIME/成人、按 ID 去重并按 attempts 累加请求数', async () => {
  const seasons = [
    { season: 'FALL', seasonYear: 2026 },
    { season: 'WINTER', seasonYear: 2027 },
  ];
  const seasonsSnapshot = JSON.parse(JSON.stringify(seasons));
  const m1 = { id: 1, type: 'ANIME', isAdult: false, title: { native: '作品一' } };
  const m2 = { id: 2, type: 'ANIME', isAdult: false, title: { native: '作品二' } };
  const m3 = { id: 3, type: 'ANIME', isAdult: false, title: { native: '作品三' } };
  const m4 = { id: 4, type: 'ANIME', isAdult: false, title: { native: '作品四' } };
  const stub = makeStub([
    seasonMediaPage({
      media: [
        m1,
        { id: 10, type: 'MANGA', isAdult: false },
        { id: 11, type: 'ANIME', isAdult: true },
        { id: 12, type: 'ANIME' },
        { id: 'bad', type: 'ANIME', isAdult: false },
      ],
      hasNext: true,
      attempts: 2,
    }),
    seasonMediaPage({ media: [m2, m1], hasNext: false }),
    seasonMediaPage({ media: [m3], hasNext: true }),
    seasonMediaPage({ media: [m4, m2], hasNext: false, attempts: 3 }),
  ]);
  const provider = createAniListProvider({ fetchJson: stub.fetchJson, now: () => NOW });

  const res = await provider.fetchSeasonCatalog({
    seasons,
    budget: createRefreshBudget(55_000, () => NOW),
  });

  assert.equal(stub.calls.length, 4);
  assert.deepEqual(
    stub.calls.map((c) => JSON.parse(c.body).variables),
    [
      { page: 1, season: 'FALL', seasonYear: 2026 },
      { page: 2, season: 'FALL', seasonYear: 2026 },
      { page: 1, season: 'WINTER', seasonYear: 2027 },
      { page: 2, season: 'WINTER', seasonYear: 2027 },
    ],
  );
  assert.equal(stub.calls[0].graphql, true);
  assert.equal(stub.calls[0].maxBytes, 2 * 1024 * 1024);
  assert.deepEqual(res.media, [m1, m2, m3, m4]);
  assert.equal(res.requests, 7);
  assert.deepEqual(seasons, seasonsSnapshot);

  const overflow = makeStub(
    Array.from({ length: 10 }, () => seasonMediaPage({ media: [m1], hasNext: true })),
  );
  const provider2 = createAniListProvider({ fetchJson: overflow.fetchJson, now: () => NOW });
  await assert.rejects(
    provider2.fetchSeasonCatalog({
      seasons: [{ season: 'FALL', seasonYear: 2026 }],
      budget: createRefreshBudget(55_000, () => NOW),
    }),
    (err) => err instanceof RefreshError && err.code === 'payload_too_large',
  );
  assert.equal(overflow.calls.length, 10);
});

test('fetchSeasonCatalog 的 hasNextPage 非布尔或 media 非数组一律 bad_payload', async () => {
  const budget = () => createRefreshBudget(55_000, () => NOW);
  const seasons = [{ season: 'FALL', seasonYear: 2026 }];
  const cases = [
    { label: 'hasNextPage 缺失', pageInfo: {} },
    { label: 'hasNextPage 为字符串', pageInfo: { hasNextPage: 'false' } },
    { label: 'hasNextPage 为 null', pageInfo: { hasNextPage: null } },
    { label: 'pageInfo 为 null', pageInfo: null },
  ];

  for (const { label, pageInfo } of cases) {
    const badPageInfo = makeStub([
      anilistResponse({ data: { Page: { pageInfo, media: [{ id: 1, type: 'ANIME', isAdult: false }] } } }),
    ]);
    const p1 = createAniListProvider({ fetchJson: badPageInfo.fetchJson, now: () => NOW });
    await assert.rejects(
      p1.fetchSeasonCatalog({ seasons, budget: budget() }),
      (err) => err instanceof RefreshError && err.code === 'bad_payload',
      `目录查询应拒绝：${label}`,
    );
    assert.equal(badPageInfo.calls.length, 1, `目录查询不应继续翻页：${label}`);

    const badMedia = makeStub([
      anilistResponse({ data: { Page: { pageInfo: { hasNextPage: false }, media: 'nope' } } }),
    ]);
    const p2 = createAniListProvider({ fetchJson: badMedia.fetchJson, now: () => NOW });
    await assert.rejects(
      p2.fetchSeasonCatalog({ seasons, budget: budget() }),
      (err) => err instanceof RefreshError && err.code === 'bad_payload',
      'media 非数组应拒绝',
    );
    assert.equal(badMedia.calls.length, 1);
  }
});

test('AniList 缺 data.Page 或 GraphQL errors 失败，绝不当作空周', async () => {
  const budget = () => createRefreshBudget(55_000, () => NOW);
  const week = makeWeek();

  // 缺 data.Page
  const missingPage = makeStub([anilistResponse({ data: {} })]);
  const p1 = createAniListProvider({ fetchJson: missingPage.fetchJson, now: () => NOW });
  await assert.rejects(
    p1.fetchWeekSchedule({ week, budget: budget() }),
    (err) => err instanceof RefreshError && err.code === 'bad_payload',
  );

  // 缺 airingSchedules 数组
  const missingList = makeStub([
    anilistResponse({ data: { Page: { pageInfo: { hasNextPage: false } } } }),
  ]);
  const p2 = createAniListProvider({ fetchJson: missingList.fetchJson, now: () => NOW });
  await assert.rejects(
    p2.fetchWeekSchedule({ week, budget: budget() }),
    (err) => err instanceof RefreshError && err.code === 'bad_payload',
  );

  // 缺 pageInfo
  const missingPageInfo = makeStub([
    anilistResponse({ data: { Page: { airingSchedules: [] } } }),
  ]);
  const p3 = createAniListProvider({ fetchJson: missingPageInfo.fetchJson, now: () => NOW });
  await assert.rejects(
    p3.fetchWeekSchedule({ week, budget: budget() }),
    (err) => err instanceof RefreshError && err.code === 'bad_payload',
  );

  // 200 且 errors 非空（即使 fetchJson 未拦截，提供者也不当作空周）
  const gqlErrors = makeStub([
    anilistResponse({ data: null, errors: [{ message: 'boom' }] }),
  ]);
  const p4 = createAniListProvider({ fetchJson: gqlErrors.fetchJson, now: () => NOW });
  await assert.rejects(
    p4.fetchWeekSchedule({ week, budget: budget() }),
    (err) => err instanceof RefreshError && err.code === 'graphql_errors',
  );

  // fetchJson 直接抛 graphql_errors 时原样传播
  const thrown = makeStub([new RefreshError('graphql_errors')]);
  const p5 = createAniListProvider({ fetchJson: thrown.fetchJson, now: () => NOW });
  await assert.rejects(
    p5.fetchWeekSchedule({ week, budget: budget() }),
    (err) => err instanceof RefreshError && err.code === 'graphql_errors',
  );

  // seasons 缺 data.Page 也是 bad_payload
  const seasonBad = makeStub([anilistResponse({ data: {} })]);
  const p6 = createAniListProvider({ fetchJson: seasonBad.fetchJson, now: () => NOW });
  await assert.rejects(
    p6.fetchSeasonMediaIds({ seasons: [{ season: 'FALL', seasonYear: 2026 }], budget: budget() }),
    (err) => err instanceof RefreshError && err.code === 'bad_payload',
  );
});

test('AniList 分页 hasNextPage 缺失或非布尔一律 bad_payload，不静默截断', async () => {
  const budget = () => createRefreshBudget(55_000, () => NOW);
  const week = makeWeek();
  const cases = [
    { label: 'hasNextPage 缺失', pageInfo: {} },
    { label: 'hasNextPage 为字符串', pageInfo: { hasNextPage: 'false' } },
    { label: 'hasNextPage 为 null', pageInfo: { hasNextPage: null } },
    { label: 'hasNextPage 为 0', pageInfo: { hasNextPage: 0 } },
    { label: 'pageInfo 为 null', pageInfo: null },
  ];

  for (const { label, pageInfo } of cases) {
    // 周查询：即使本页带有数据，也绝不当作“没有下一页”而静默截断
    const weekStub = makeStub([
      anilistResponse({
        data: {
          Page: {
            pageInfo,
            airingSchedules: [{ id: 1, mediaId: 10, airingAt: 1500, media: { id: 10 } }],
          },
        },
      }),
    ]);
    const weekProvider = createAniListProvider({ fetchJson: weekStub.fetchJson, now: () => NOW });
    await assert.rejects(
      weekProvider.fetchWeekSchedule({ week, budget: budget() }),
      (err) => err instanceof RefreshError && err.code === 'bad_payload',
      `周查询应拒绝：${label}`,
    );
    assert.equal(weekStub.calls.length, 1, `周查询不应继续翻页：${label}`);

    // 当季查询
    const seasonStub = makeStub([
      anilistResponse({ data: { Page: { pageInfo, media: [{ id: 1 }] } } }),
    ]);
    const seasonProvider = createAniListProvider({ fetchJson: seasonStub.fetchJson, now: () => NOW });
    await assert.rejects(
      seasonProvider.fetchSeasonMediaIds({
        seasons: [{ season: 'FALL', seasonYear: 2026 }],
        budget: budget(),
      }),
      (err) => err instanceof RefreshError && err.code === 'bad_payload',
      `当季查询应拒绝：${label}`,
    );
    assert.equal(seasonStub.calls.length, 1, `当季查询不应继续翻页：${label}`);
  }
});

test('AniList probe 使用极简查询并返回延迟与时钟偏差', async () => {
  const probeBody = { data: { Page: { media: [{ id: 1 }] } } };
  const stub = makeStub([anilistResponse(probeBody, { attempts: 1 })]);
  const provider = createAniListProvider({ fetchJson: stub.fetchJson, now: () => NOW });
  const res = await provider.probe({ budget: createRefreshBudget(55_000, () => NOW) });

  assert.equal(stub.calls.length, 1);
  const body = JSON.parse(stub.calls[0].body);
  assert.match(body.query, /Page\(perPage:\s*1\)/);
  assert.match(body.query, /media\(id:\s*1\)/);
  assert.equal(stub.calls[0].graphql, true);
  assert.equal(res.ok, true);
  assert.equal(res.latencyMs, 0);
  assert.equal(res.dateHeader, DATE_HEADER);
  assert.equal(res.clockSkewMs, Date.parse(DATE_HEADER) - NOW);
  assert.equal(res.requests, 1);

  // 缺 data.Page 的 probe 也判 bad_payload
  const bad = makeStub([anilistResponse({ data: null, errors: [] })]);
  const provider2 = createAniListProvider({ fetchJson: bad.fetchJson, now: () => NOW });
  await assert.rejects(
    provider2.probe({ budget: createRefreshBudget(55_000, () => NOW) }),
    (err) => err instanceof RefreshError && err.code === 'bad_payload',
  );
});

// ---------- bangumi-data ----------

const VERSION = '0.3.241';
const REMOTE_URL = `https://cdn.jsdelivr.net/npm/bangumi-data@${VERSION}/dist/data.json`;
const CACHE_PATH = path.join('/data', 'cache', `bangumi-data-${VERSION}.json`);
const META_PATH = path.join('/data', 'cache', 'bangumi-data.meta.json');
const BUNDLED_PATH = path.join('/bundled', 'data.json');
const HOUR = 60 * 60 * 1000;

const validPayload = (tag = 'A') => ({
  items: [
    {
      title: `测试数据 ${tag}`,
      titleTranslate: { 'zh-Hans': [`测试数据中文 ${tag}`] },
      sites: [{ site: 'aniList', id: '1' }],
    },
  ],
});

function createFakeFs(initial = {}) {
  const files = new Map(Object.entries(initial));
  const state = { files, opens: [], syncs: 0, renames: [], unlinks: [], failOpen: false };
  const fsImpl = {
    async mkdir() {},
    async readFile(p) {
      if (!files.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return files.get(p);
    },
    async open(p) {
      if (state.failOpen) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      state.opens.push(p);
      let data = '';
      return {
        async writeFile(chunk) {
          data = String(chunk);
        },
        async sync() {
          state.syncs += 1;
        },
        async close() {
          files.set(p, data);
        },
      };
    },
    async rename(from, to) {
      state.renames.push({ from, to });
      if (!files.has(from)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      files.set(to, files.get(from));
      files.delete(from);
    },
    async unlink(p) {
      state.unlinks.push(p);
      files.delete(p);
    },
  };
  return { fsImpl, state };
}

function remoteOk(payload, etag, { attempts = 1 } = {}) {
  return {
    json: payload,
    status: 200,
    headers: new Headers({ etag, date: DATE_HEADER }),
    attempts,
    dateHeader: DATE_HEADER,
  };
}

function remoteNotModified(etag) {
  return {
    json: null,
    status: 304,
    headers: new Headers({ etag }),
    attempts: 1,
    dateHeader: DATE_HEADER,
  };
}

test('bangumi 24h 缓存、If-None-Match 304 续期、200 校验后替换', async () => {
  let current = NOW;
  const now = () => current;
  const { fsImpl, state } = createFakeFs();
  const stub = makeStub([
    remoteOk(validPayload('v1'), 'W/"v1"'),
    remoteNotModified('W/"v1"'),
    remoteOk(validPayload('v2'), 'W/"v2"'),
  ]);
  const provider = createBangumiDataProvider({
    fetchJson: stub.fetchJson,
    dataDir: '/data',
    version: VERSION,
    bundledPath: BUNDLED_PATH,
    now,
    fsImpl,
  });

  // 1) 首次：远端 200 → 写 cache + meta
  const r1 = await provider.load({ budget: createRefreshBudget(55_000, now) });
  assert.equal(stub.calls.length, 1);
  const req1 = stub.calls[0];
  assert.equal(req1.url, REMOTE_URL);
  assert.equal(req1.maxBytes, 12 * 1024 * 1024);
  assert.equal(req1.allowNotModified, true);
  assert.ok(req1.budget);
  assert.notEqual(req1.budget, undefined);
  assert.equal(req1.budget.limitMs, 20_000);
  assert.equal(req1.budget.deadline, NOW + 20_000);
  assert.equal(req1.headers['If-None-Match'], undefined);
  assert.equal(r1.meta.mode, 'cache');
  assert.equal(r1.meta.version, VERSION);
  assert.equal(r1.meta.fetchedAt, new Date(NOW).toISOString());
  assert.deepEqual(r1.meta.fallbacks, { remote: false, cache: false, bundled: false });
  assert.deepEqual(r1.payload, validPayload('v1'));
  assert.equal(state.files.has(CACHE_PATH), true);
  assert.deepEqual(JSON.parse(state.files.get(CACHE_PATH)), validPayload('v1'));
  const meta1 = JSON.parse(state.files.get(META_PATH));
  assert.equal(meta1.etag, 'W/"v1"');
  assert.equal(meta1.fetchedAt, new Date(NOW).toISOString());
  assert.equal(meta1.version, VERSION);

  // 2) 1 小时后：缓存未满 24h，不发请求
  current = NOW + HOUR;
  const r2 = await provider.load({ budget: createRefreshBudget(55_000, now) });
  assert.equal(stub.calls.length, 1);
  assert.equal(r2.meta.mode, 'cache');
  assert.equal(r2.meta.fetchedAt, new Date(NOW).toISOString());
  assert.deepEqual(r2.meta.fallbacks, { remote: false, cache: false, bundled: false });
  assert.deepEqual(r2.payload, validPayload('v1'));

  // 3) 25 小时后：带 If-None-Match，304 续期
  current = NOW + 25 * HOUR;
  const r3 = await provider.load({ budget: createRefreshBudget(55_000, now) });
  assert.equal(stub.calls.length, 2);
  assert.equal(stub.calls[1].headers['If-None-Match'], 'W/"v1"');
  assert.equal(r3.meta.mode, 'cache');
  assert.equal(r3.meta.fetchedAt, new Date(current).toISOString());
  assert.deepEqual(r3.meta.fallbacks, { remote: false, cache: false, bundled: false });
  assert.deepEqual(r3.payload, validPayload('v1'));
  assert.equal(JSON.parse(state.files.get(META_PATH)).fetchedAt, new Date(current).toISOString());
  assert.equal(JSON.parse(state.files.get(CACHE_PATH)).items[0].title, '测试数据 v1');

  // 4) 再过 25 小时：200 校验后替换
  current = NOW + 50 * HOUR;
  const r4 = await provider.load({ budget: createRefreshBudget(55_000, now) });
  assert.equal(stub.calls.length, 3);
  assert.equal(stub.calls[2].headers['If-None-Match'], 'W/"v1"');
  assert.equal(r4.meta.mode, 'cache');
  assert.equal(r4.meta.fetchedAt, new Date(current).toISOString());
  assert.deepEqual(r4.meta.fallbacks, { remote: false, cache: false, bundled: false });
  assert.deepEqual(r4.payload, validPayload('v2'));
  assert.deepEqual(JSON.parse(state.files.get(CACHE_PATH)), validPayload('v2'));
  assert.equal(JSON.parse(state.files.get(META_PATH)).etag, 'W/"v2"');
});

test('bangumi 子预算取 min(20s, 父预算剩余)；父预算为 0 时不发请求并回退', async () => {
  let current = NOW;
  const now = () => current;

  // 父预算剩余 5000ms → 子预算 5000ms
  {
    const { fsImpl } = createFakeFs();
    const stub = makeStub([remoteOk(validPayload('v1'), 'W/"v1"')]);
    const provider = createBangumiDataProvider({
      fetchJson: stub.fetchJson,
      dataDir: '/data',
      version: VERSION,
      bundledPath: BUNDLED_PATH,
      now,
      fsImpl,
    });
    const parent = createRefreshBudget(55_000, now);
    current = NOW + 50_000;
    await provider.load({ budget: parent });
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].budget.limitMs, 5000);
    assert.equal(stub.calls[0].budget.deadline, current + 5000);
  }

  // 父预算为 0 → 不发远端请求，回退 bundled
  {
    const { fsImpl } = createFakeFs({ [BUNDLED_PATH]: JSON.stringify(validPayload('bundled')) });
    const stub = makeStub([]);
    const provider = createBangumiDataProvider({
      fetchJson: stub.fetchJson,
      dataDir: '/data',
      version: VERSION,
      bundledPath: BUNDLED_PATH,
      now,
      fsImpl,
    });
    const parent = createRefreshBudget(0, now);
    const res = await provider.load({ budget: parent });
    assert.equal(stub.calls.length, 0);
    assert.equal(res.meta.mode, 'bundled');
    assert.deepEqual(res.payload, validPayload('bundled'));
    assert.equal(res.meta.fetchedAt, null);
    assert.deepEqual(res.meta.fallbacks, { remote: true, cache: false, bundled: true });
  }
});

test('bangumi 远端失败回退旧缓存→bundled→none，且请求/结果上限 12MB', async () => {
  const oldFetchedAt = new Date(NOW - 48 * HOUR).toISOString();
  const expiredCacheFiles = {
    [CACHE_PATH]: JSON.stringify(validPayload('old')),
    [META_PATH]: JSON.stringify({ etag: 'W/"old"', fetchedAt: oldFetchedAt, version: VERSION }),
  };

  // (a) 过期旧缓存 + 远端失败 → 用旧缓存
  {
    const { fsImpl, state } = createFakeFs({ ...expiredCacheFiles });
    const stub = makeStub([new RefreshError('network_unreachable')]);
    const provider = createBangumiDataProvider({
      fetchJson: stub.fetchJson,
      dataDir: '/data',
      version: VERSION,
      bundledPath: BUNDLED_PATH,
      now: () => NOW,
      fsImpl,
    });
    const res = await provider.load({ budget: createRefreshBudget(55_000, () => NOW) });
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].url, REMOTE_URL);
    assert.equal(stub.calls[0].maxBytes, 12 * 1024 * 1024);
    assert.equal(stub.calls[0].allowNotModified, true);
    assert.equal(stub.calls[0].headers['If-None-Match'], 'W/"old"');
    assert.equal(res.meta.mode, 'cache');
    assert.equal(res.meta.fetchedAt, oldFetchedAt);
    assert.deepEqual(res.payload, validPayload('old'));
    assert.deepEqual(res.meta.fallbacks, { remote: true, cache: true, bundled: false });
    // 失败不覆盖旧缓存
    assert.equal(JSON.parse(state.files.get(CACHE_PATH)).items[0].title, '测试数据 old');
    assert.equal(JSON.parse(state.files.get(META_PATH)).fetchedAt, oldFetchedAt);
  }

  // (b) 无缓存 + 远端失败 + bundled 有效 → bundled
  {
    const { fsImpl, state } = createFakeFs({
      [BUNDLED_PATH]: JSON.stringify(validPayload('bundled')),
    });
    const stub = makeStub([new RefreshError('dns_error')]);
    const provider = createBangumiDataProvider({
      fetchJson: stub.fetchJson,
      dataDir: '/data',
      version: VERSION,
      bundledPath: BUNDLED_PATH,
      now: () => NOW,
      fsImpl,
    });
    const res = await provider.load({ budget: createRefreshBudget(55_000, () => NOW) });
    assert.equal(stub.calls.length, 1);
    assert.equal(res.meta.mode, 'bundled');
    assert.equal(res.meta.version, VERSION);
    assert.equal(res.meta.fetchedAt, null);
    assert.deepEqual(res.payload, validPayload('bundled'));
    assert.deepEqual(res.meta.fallbacks, { remote: true, cache: false, bundled: true });
    assert.equal(state.files.has(CACHE_PATH), false);
  }

  // (c) 无缓存 + 远端失败 + bundled 缺失 → none
  {
    const { fsImpl } = createFakeFs();
    const stub = makeStub([new RefreshError('tls_error')]);
    const provider = createBangumiDataProvider({
      fetchJson: stub.fetchJson,
      dataDir: '/data',
      version: VERSION,
      bundledPath: BUNDLED_PATH,
      now: () => NOW,
      fsImpl,
    });
    const res = await provider.load({ budget: createRefreshBudget(55_000, () => NOW) });
    assert.equal(stub.calls.length, 1);
    assert.equal(res.meta.mode, 'none');
    assert.equal(res.meta.fetchedAt, null);
    assert.equal(res.payload, null);
    assert.deepEqual(res.meta.fallbacks, { remote: true, cache: false, bundled: false });
  }

  // (d) 远端 200 但顶层 items 无效 → 判坏并回退旧缓存
  {
    const { fsImpl, state } = createFakeFs({ ...expiredCacheFiles });
    const stub = makeStub([remoteOk({ items: 'nope' }, 'W/"bad"')]);
    const provider = createBangumiDataProvider({
      fetchJson: stub.fetchJson,
      dataDir: '/data',
      version: VERSION,
      bundledPath: BUNDLED_PATH,
      now: () => NOW,
      fsImpl,
    });
    const res = await provider.load({ budget: createRefreshBudget(55_000, () => NOW) });
    assert.equal(res.meta.mode, 'cache');
    assert.equal(res.meta.fetchedAt, oldFetchedAt);
    assert.deepEqual(res.payload, validPayload('old'));
    assert.deepEqual(res.meta.fallbacks, { remote: true, cache: true, bundled: false });
    assert.equal(JSON.parse(state.files.get(CACHE_PATH)).items[0].title, '测试数据 old');
  }

  // (e) 远端 200 无效 + 无缓存 + bundled 有效 → bundled
  {
    const { fsImpl } = createFakeFs({ [BUNDLED_PATH]: JSON.stringify(validPayload('bundled')) });
    const stub = makeStub([remoteOk({ items: [{ title: 1, sites: [] }] }, 'W/"bad"')]);
    const provider = createBangumiDataProvider({
      fetchJson: stub.fetchJson,
      dataDir: '/data',
      version: VERSION,
      bundledPath: BUNDLED_PATH,
      now: () => NOW,
      fsImpl,
    });
    const res = await provider.load({ budget: createRefreshBudget(55_000, () => NOW) });
    assert.equal(res.meta.mode, 'bundled');
    assert.deepEqual(res.meta.fallbacks, { remote: true, cache: false, bundled: true });
  }
});

test('bangumi 远端成功但写缓存失败仍可用内存 payload 且不致命', async () => {
  const { fsImpl, state } = createFakeFs();
  state.failOpen = true;
  const stub = makeStub([remoteOk(validPayload('mem'), 'W/"mem"')]);
  const provider = createBangumiDataProvider({
    fetchJson: stub.fetchJson,
    dataDir: '/data',
    version: VERSION,
    bundledPath: BUNDLED_PATH,
    now: () => NOW,
    fsImpl,
  });
  const res = await provider.load({ budget: createRefreshBudget(55_000, () => NOW) });
  assert.equal(res.meta.mode, 'cache');
  assert.equal(res.meta.fetchedAt, new Date(NOW).toISOString());
  assert.deepEqual(res.meta.fallbacks, { remote: false, cache: false, bundled: false });
  assert.deepEqual(res.payload, validPayload('mem'));
  assert.equal(state.files.has(CACHE_PATH), false);
  assert.equal(state.files.has(META_PATH), false);
});

test('bangumi 损坏缓存文件按无缓存处理，bundled 无效或缺失返回 none', async () => {
  // 损坏缓存 JSON + 远端失败 + bundled 缺失 → none
  {
    const { fsImpl } = createFakeFs({
      [CACHE_PATH]: '{broken json',
      [META_PATH]: '{broken meta',
    });
    const stub = makeStub([new RefreshError('timeout')]);
    const provider = createBangumiDataProvider({
      fetchJson: stub.fetchJson,
      dataDir: '/data',
      version: VERSION,
      bundledPath: BUNDLED_PATH,
      now: () => NOW,
      fsImpl,
    });
    const res = await provider.load({ budget: createRefreshBudget(55_000, () => NOW) });
    assert.equal(res.meta.mode, 'none');
    assert.equal(res.payload, null);
    assert.deepEqual(res.meta.fallbacks, { remote: true, cache: false, bundled: false });
  }

  // bundled 损坏 → none
  {
    const { fsImpl } = createFakeFs({ [BUNDLED_PATH]: '{"items": "bad"}' });
    const stub = makeStub([new RefreshError('timeout')]);
    const provider = createBangumiDataProvider({
      fetchJson: stub.fetchJson,
      dataDir: '/data',
      version: VERSION,
      bundledPath: BUNDLED_PATH,
      now: () => NOW,
      fsImpl,
    });
    const res = await provider.load({ budget: createRefreshBudget(55_000, () => NOW) });
    assert.equal(res.meta.mode, 'none');
    assert.equal(res.payload, null);
    assert.deepEqual(res.meta.fallbacks, { remote: true, cache: false, bundled: false });
  }
});

test('validateBangumiPayload 校验顶层 items 与每项 title/sites', () => {
  assert.equal(validateBangumiPayload({ items: [] }), true);
  assert.equal(validateBangumiPayload({ items: [{ title: '测试数据', sites: [] }] }), true);
  assert.equal(validateBangumiPayload(null), false);
  assert.equal(validateBangumiPayload(undefined), false);
  assert.equal(validateBangumiPayload([]), false);
  assert.equal(validateBangumiPayload('x'), false);
  assert.equal(validateBangumiPayload({}), false);
  assert.equal(validateBangumiPayload({ items: {} }), false);
  assert.equal(validateBangumiPayload({ items: [null] }), false);
  assert.equal(validateBangumiPayload({ items: [{ title: 1, sites: [] }] }), false);
  assert.equal(validateBangumiPayload({ items: [{ title: 'x', sites: {} }] }), false);
  assert.equal(validateBangumiPayload({ items: [{ title: 'x' }] }), false);
  assert.equal(validateBangumiPayload({ items: [{ sites: [] }] }), false);
});

test('readBangumiVersion 读取 node_modules 中的版本', () => {
  const pkg = JSON.parse(
    fs.readFileSync(new URL('../../node_modules/bangumi-data/package.json', import.meta.url), 'utf8'),
  );
  assert.equal(readBangumiVersion(), pkg.version);
  assert.equal(readBangumiVersion(process.cwd()), pkg.version);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoso-version-'));
  try {
    fs.mkdirSync(path.join(dir, 'node_modules', 'bangumi-data'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'node_modules', 'bangumi-data', 'package.json'),
      JSON.stringify({ version: '9.9.9' }),
    );
    assert.equal(readBangumiVersion(dir), '9.9.9');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
