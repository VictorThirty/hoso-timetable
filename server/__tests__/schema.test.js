import test from 'node:test';
import assert from 'node:assert/strict';

import {
  validateScheduleDoc,
  assertScheduleInvariants,
} from '../lib/schema.js';
import {
  RefreshError,
  ERROR_MESSAGES,
  isRetryableCode,
  toErrorObject,
} from '../lib/errors.js';
import {
  FIXTURE_NOWS,
  makeBaseWeek,
  makeRawAiring,
  makeScheduleDoc,
  makeRuntimeBody,
} from '../../test/fixtures/schedule-fixtures.js';
import { filterSearch } from '../../shared/search.js';
import { getAiringStatus, pickNextUp, sortItems } from '../../shared/airing.js';

test('schema 拒绝缺失字段、错误类型与额外字段', () => {
  const doc = makeScheduleDoc({ name: 'ready' });
  assert.deepEqual(validateScheduleDoc(doc), { ok: true, errors: [] });

  const missingItems = structuredClone(doc);
  delete missingItems.items;
  let res = validateScheduleDoc(missingItems);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('items')));

  const missingMetaField = structuredClone(doc);
  delete missingMetaField.meta.seasonLabel;
  res = validateScheduleDoc(missingMetaField);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('seasonLabel')));

  const badDayCounts = structuredClone(doc);
  badDayCounts.meta.dayCounts = [12, 9, 13, 11, 15, 12];
  res = validateScheduleDoc(badDayCounts);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('dayCounts')));

  // 运行期字段不得混入存储文档
  const runtimeLeak = structuredClone(doc);
  runtimeLeak.meta.isStale = false;
  res = validateScheduleDoc(runtimeLeak);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('isStale')));
  for (const key of [
    'lastAttemptAt',
    'lastError',
    'refreshing',
    'manualCooldownSec',
    'manualRefreshAvailableAt',
    'authRequired',
  ]) {
    const leak = structuredClone(doc);
    leak.meta[key] = key === 'refreshing' ? true : null;
    assert.equal(validateScheduleDoc(leak).ok, false, key);
  }

  const topLeak = structuredClone(doc);
  topLeak.serverNow = '2026-12-19T11:00:00.000Z';
  res = validateScheduleDoc(topLeak);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('serverNow')));

  const badAiringAt = structuredClone(doc);
  badAiringAt.items[0].airingAt = badAiringAt.items[0].airingAt + 0.5;
  res = validateScheduleDoc(badAiringAt);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('airingAt')));

  const badScore = structuredClone(doc);
  badScore.items[0].averageScore = 101;
  res = validateScheduleDoc(badScore);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('averageScore')));

  const coverColor = structuredClone(doc);
  coverColor.items[0].coverColor = '#000';
  res = validateScheduleDoc(coverColor);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('coverColor')));

  const badEpisode = structuredClone(doc);
  badEpisode.items[0].episode = -1;
  res = validateScheduleDoc(badEpisode);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('episode')));

  const badEpisodes = structuredClone(doc);
  badEpisodes.items[0].episodes = 0;
  assert.equal(validateScheduleDoc(badEpisodes).ok, false);

  const badDuration = structuredClone(doc);
  badDuration.items[0].duration = 0;
  assert.equal(validateScheduleDoc(badDuration).ok, false);

  const badTitle = structuredClone(doc);
  badTitle.items[0].title = '';
  assert.equal(validateScheduleDoc(badTitle).ok, false);

  const badAliases = structuredClone(doc);
  badAliases.items[0].aliases = Array.from({ length: 21 }, (_, i) => `别名${i}`);
  assert.equal(validateScheduleDoc(badAliases).ok, false);

  const badTypes = structuredClone(doc);
  badTypes.meta.weekNumber = '51';
  badTypes.meta.refreshTimezone = 'UTC';
  badTypes.meta.sources.bangumiData.mode = 'remote';
  badTypes.items[0].weekday = 8;
  badTypes.items[0].date = '2026/12/19';
  badTypes.items[0].time = '7:30';
  badTypes.items[0].cover = 'http://s4.anilist.co/a.jpg';
  badTypes.items[0].officialSite = 'javascript:alert(1)';
  badTypes.items[0].premiereSeason = 'SUMMER?';
  res = validateScheduleDoc(badTypes);
  assert.equal(res.ok, false);
  for (const pathPart of [
    'weekNumber',
    'refreshTimezone',
    'bangumiData',
    'weekday',
    'date',
    'time',
    'cover',
    'officialSite',
    'premiereSeason',
  ]) {
    assert.ok(
      res.errors.some((e) => e.includes(pathPart)),
      `expected error mentioning ${pathPart}: ${res.errors.join('; ')}`,
    );
  }

  assert.equal(validateScheduleDoc(null).ok, false);
  assert.equal(validateScheduleDoc([]).ok, false);
  assert.equal(validateScheduleDoc({}).ok, false);
  assert.equal(validateScheduleDoc('x').ok, false);
});

test('不变量拒绝计数不符、跨周边界、重复 airingId、北京时间派生字段错位', () => {
  const doc = makeScheduleDoc({ name: 'ready' });
  assert.deepEqual(assertScheduleInvariants(doc), []);

  const badCounts = structuredClone(doc);
  badCounts.meta.dayCounts[0] += 1;
  assert.ok(assertScheduleInvariants(badCounts).length > 0);

  const out = structuredClone(doc);
  out.items[0].airingAt = Date.parse(doc.meta.weekEnd) / 1000;
  assert.ok(assertScheduleInvariants(out).length > 0);

  const before = structuredClone(doc);
  before.items[0].airingAt = Date.parse(doc.meta.weekStart) / 1000 - 1;
  assert.ok(assertScheduleInvariants(before).length > 0);

  const wrongWeekTotal = structuredClone(doc);
  wrongWeekTotal.meta.weekTotal += 1;
  assert.ok(assertScheduleInvariants(wrongWeekTotal).length > 0);

  const wrongMediaTotal = structuredClone(doc);
  wrongMediaTotal.meta.weekMediaTotal += 1;
  assert.ok(assertScheduleInvariants(wrongMediaTotal).length > 0);

  const duplicate = structuredClone(doc);
  duplicate.items[1].airingId = duplicate.items[0].airingId;
  assert.ok(assertScheduleInvariants(duplicate).length > 0);

  const unsorted = structuredClone(doc);
  assert.notEqual(unsorted.items[0].airingAt, unsorted.items[1].airingAt);
  [unsorted.items[0], unsorted.items[1]] = [unsorted.items[1], unsorted.items[0]];
  assert.ok(assertScheduleInvariants(unsorted).length > 0);

  const wrongWeekday = structuredClone(doc);
  wrongWeekday.items[0].weekday = (wrongWeekday.items[0].weekday % 7) + 1;
  assert.ok(assertScheduleInvariants(wrongWeekday).length > 0);

  const wrongDate = structuredClone(doc);
  wrongDate.items[0].date = '2026-01-01';
  assert.ok(assertScheduleInvariants(wrongDate).length > 0);

  const wrongTime = structuredClone(doc);
  wrongTime.items[0].time = '00:00';
  assert.ok(assertScheduleInvariants(wrongTime).length > 0);

  const weekEndDate = structuredClone(doc);
  weekEndDate.meta.weekEndDate = '2026-12-21';
  assert.ok(assertScheduleInvariants(weekEndDate).length > 0);

  const weekStartOffset = structuredClone(doc);
  weekStartOffset.meta.weekStart = new Date(Date.parse(doc.meta.weekStart) + 86400000).toISOString();
  assert.ok(assertScheduleInvariants(weekStartOffset).length > 0);

  const weekEndOffset = structuredClone(doc);
  weekEndOffset.meta.weekEnd = new Date(Date.parse(doc.meta.weekEnd) + 1000).toISOString();
  assert.ok(assertScheduleInvariants(weekEndOffset).length > 0);

  const badWeekDay = structuredClone(doc);
  badWeekDay.meta.weekDays[0].date = '2026-12-15';
  assert.ok(assertScheduleInvariants(badWeekDay).length > 0);

  const badSeasons = structuredClone(doc);
  badSeasons.meta.seasons = [{ season: 'WINTER', seasonYear: 2027 }];
  assert.ok(assertScheduleInvariants(badSeasons).length > 0);

  const badLabel = structuredClone(doc);
  badLabel.meta.seasonLabelEn = 'WINTER 2027';
  assert.ok(assertScheduleInvariants(badLabel).length > 0);

  const badIsoYear = structuredClone(doc);
  badIsoYear.meta.isoWeekYear = 2025;
  assert.ok(assertScheduleInvariants(badIsoYear).length > 0);

  const badIsoWeek = structuredClone(doc);
  badIsoWeek.meta.weekNumber = 52;
  assert.ok(assertScheduleInvariants(badIsoWeek).length > 0);

  const negative = structuredClone(doc);
  negative.meta.seasonTotal = -1;
  assert.ok(assertScheduleInvariants(negative).length > 0);

  const badDerivedAiringAt = structuredClone(doc);
  badDerivedAiringAt.items[0].airingAt += 60;
  assert.ok(assertScheduleInvariants(badDerivedAiringAt).length > 0);
});

const CATALOG_SCHEDULE_KEYS = ['airingId', 'airingAt', 'episode', 'weekday', 'date', 'time'];

function makeCatalogEntry(item, mediaId) {
  const entry = structuredClone(item);
  entry.mediaId = mediaId;
  entry.siteUrl = `https://anilist.co/anime/${mediaId}`;
  for (const key of CATALOG_SCHEDULE_KEYS) delete entry[key];
  return entry;
}

test('catalog 可选数组：通过 schema 与不变量，拒绝重复 mediaId 与排期字段，旧缓存仍合法', () => {
  const legacy = makeScheduleDoc({ name: 'ready' });
  delete legacy.catalog;
  assert.equal('catalog' in legacy, false);
  assert.deepEqual(validateScheduleDoc(legacy), { ok: true, errors: [] });
  assert.deepEqual(assertScheduleInvariants(legacy), []);

  const doc = structuredClone(legacy);
  doc.catalog = [
    makeCatalogEntry(legacy.items[0], 910001),
    makeCatalogEntry(legacy.items[1], 910002),
    makeCatalogEntry(legacy.items[2], 910003),
  ];
  assert.deepEqual(validateScheduleDoc(doc), { ok: true, errors: [] });
  assert.deepEqual(assertScheduleInvariants(doc), []);

  const emptyCatalog = structuredClone(legacy);
  emptyCatalog.catalog = [];
  assert.deepEqual(validateScheduleDoc(emptyCatalog), { ok: true, errors: [] });
  assert.deepEqual(assertScheduleInvariants(emptyCatalog), []);

  const duplicate = structuredClone(doc);
  duplicate.catalog[2].mediaId = duplicate.catalog[0].mediaId;
  assert.equal(validateScheduleDoc(duplicate).ok, true);
  assert.ok(
    assertScheduleInvariants(duplicate).some((e) => e.includes('catalog') && e.includes('mediaId')),
  );

  const tooLarge = structuredClone(doc);
  tooLarge.meta.seasonTotal = 1;
  assert.ok(
    assertScheduleInvariants(tooLarge).some((e) => e.includes('seasonTotal') && e.includes('catalog')),
  );

  for (const key of CATALOG_SCHEDULE_KEYS) {
    const withScheduleField = structuredClone(doc);
    withScheduleField.catalog[0][key] = legacy.items[0][key];
    const result = validateScheduleDoc(withScheduleField);
    assert.equal(result.ok, false, `catalog 不应允许排期字段 ${key}`);
    assert.ok(result.errors.some((e) => e.includes('/catalog/0') && e.includes(key)));
  }

  const notArray = structuredClone(legacy);
  notArray.catalog = {};
  assert.equal(validateScheduleDoc(notArray).ok, false);

  const missingWorkField = structuredClone(doc);
  delete missingWorkField.catalog[0].title;
  assert.equal(validateScheduleDoc(missingWorkField).ok, false);
});

test('夹具 ready 固定规模与特征（通过 schema 与不变量）', () => {
  const doc = makeScheduleDoc({ name: 'ready' });
  assert.equal(doc.schemaVersion, 1);
  assert.deepEqual(validateScheduleDoc(doc), { ok: true, errors: [] });
  assert.deepEqual(assertScheduleInvariants(doc), []);

  const { meta, items } = doc;
  assert.equal(items.length, 81);
  assert.equal(meta.weekTotal, 81);
  assert.equal(meta.seasonTotal, 122);
  assert.equal(meta.weekMediaTotal, 76);
  assert.deepEqual(meta.dayCounts, [12, 9, 13, 11, 15, 12, 9]);
  assert.equal(meta.weekStartDate, '2026-12-14');
  assert.equal(meta.weekEndDate, '2026-12-20');
  assert.equal(meta.isoWeekYear, 2026);
  assert.equal(meta.weekNumber, 51);
  assert.equal(meta.seasonLabel, '2026 秋');
  assert.equal(meta.seasonLabelEn, 'FALL 2026');
  assert.equal(meta.refreshTimezone, 'Asia/Shanghai');
  assert.equal(meta.autoRefreshTime, '04:00');

  const today = items.filter((it) => it.weekday === 6 && it.date === '2026-12-19');
  assert.equal(today.length, 12);
  const byMedia = new Map();
  for (const it of items) byMedia.set(it.mediaId, (byMedia.get(it.mediaId) ?? 0) + 1);
  assert.equal(byMedia.size, 76);
  assert.equal([...byMedia.values()].filter((n) => n === 2).length, 5);
  assert.ok(
    sortItems(items).every((it, i) => it.airingId === items[i].airingId),
    'items must be in stable order',
  );

  const nowMs = Date.parse(FIXTURE_NOWS.ready);
  const pick = pickNextUp(items, nowMs);
  assert.equal(pick.kind, 'next');
  assert.equal(pick.item.weekday, 6);
  assert.equal(pick.item.date, '2026-12-19');
  assert.equal(pick.item.time, '19:30');
  assert.equal(pick.remainingMs, 30 * 60 * 1000);

  const longItem = items.find((it) => Array.from(it.title).length >= 70);
  assert.ok(longItem, 'expected a 70+ code point Chinese title');
  assert.equal(longItem.cover, null);
  assert.equal(longItem.averageScore, null);
  assert.equal(longItem.description, '');
  assert.equal(longItem.episodes, null);
  assert.equal(longItem.duration, null);
  assert.equal(longItem.date, '2026-12-19');
  assert.equal(longItem.time, '09:00');
  assert.ok(items.filter((it) => it.cover === null).length >= 1);
  assert.ok(items.filter((it) => it.averageScore === null).length >= 1);
  assert.ok(items.filter((it) => it.description === '').length >= 1);

  const hits = filterSearch(items, '药屋');
  assert.equal(hits.length, 3);
  assert.equal(new Set(hits.map((h) => h.mediaId)).size, 3);
  const titleHit = hits.find((h) => h.title.includes('药屋'));
  const nativeHit = hits.find(
    (h) => !h.title.includes('药屋') && h.titleNative.includes('药屋'),
  );
  const aliasHit = hits.find(
    (h) =>
      !h.title.includes('药屋') &&
      !h.titleNative.includes('药屋') &&
      h.aliases.some((a) => a.includes('药屋')),
  );
  assert.ok(titleHit && nativeHit && aliasHit);
  assert.equal(new Set([titleHit.mediaId, nativeHit.mediaId, aliasHit.mediaId]).size, 3);
  assert.equal(titleHit.titleFromBangumi, true);
  for (const hit of hits) assert.ok(!hit.genres.includes('奇幻'));
  assert.ok(!hits.some((h) => h.mediaId === longItem.mediaId));
  assert.ok(items.some((it) => it.genres.includes('奇幻')));
  assert.ok(items.some((it) => it.genres.includes('机甲')));

  assert.equal(meta.sources.anilist.endpoint, 'https://graphql.anilist.co');
  assert.equal(meta.sources.anilist.fetchedAt, meta.generatedAt);
  assert.equal(meta.sources.anilist.requests, 6);
  assert.equal(meta.sources.bangumiData.mode, 'cache');
  assert.equal(meta.sources.bangumiData.matchedBy, 'id');
  assert.equal(meta.sources.bangumiData.idHits, 76);
  assert.equal(meta.sources.bangumiData.titleHits, 0);
  assert.equal(meta.sources.bangumiData.unmatched, 0);
  assert.deepEqual(meta.sources.bangumiData.fallbacks, {
    remote: false,
    cache: false,
    bundled: false,
  });
});

test('夹具其它名称、makeRawAiring 与运行时响应体', () => {
  const names = ['ready', 'empty-today', 'empty-week', 'multi-edge', 'stale', 'new-week'];
  for (const name of names) {
    const doc = makeScheduleDoc({ name });
    assert.equal(doc.schemaVersion, 1, name);
    assert.deepEqual(validateScheduleDoc(doc), { ok: true, errors: [] }, name);
    assert.deepEqual(assertScheduleInvariants(doc), [], name);
  }
  assert.throws(() => makeScheduleDoc({ name: 'unknown-name' }));

  const emptyToday = makeScheduleDoc({ name: 'empty-today' });
  assert.equal(emptyToday.meta.weekStartDate, '2026-12-14');
  assert.equal(emptyToday.items.filter((it) => it.date === '2026-12-14').length, 0);
  assert.equal(emptyToday.meta.dayCounts[0], 0);
  const nextEmpty = pickNextUp(emptyToday.items, Date.parse(FIXTURE_NOWS['empty-today']));
  assert.equal(nextEmpty.kind, 'next');
  assert.equal(nextEmpty.item.weekday, 3);
  assert.equal(nextEmpty.item.date, '2026-12-16');
  assert.equal(nextEmpty.item.time, '19:30');

  const emptyWeek = makeScheduleDoc({ name: 'empty-week' });
  assert.deepEqual(emptyWeek.items, []);
  assert.equal(emptyWeek.meta.weekTotal, 0);
  assert.equal(emptyWeek.meta.weekMediaTotal, 0);
  assert.deepEqual(emptyWeek.meta.dayCounts, [0, 0, 0, 0, 0, 0, 0]);
  assert.equal(emptyWeek.meta.sources.bangumiData.matchedBy, 'none');
  assert.equal(emptyWeek.meta.sources.bangumiData.unmatched, 0);

  const multi = makeScheduleDoc({ name: 'multi-edge' });
  assert.equal(multi.meta.weekStartDate, '2026-12-14');
  const multiByMedia = new Map();
  for (const it of multi.items) multiByMedia.set(it.mediaId, (multiByMedia.get(it.mediaId) ?? 0) + 1);
  const twoSession = [...multiByMedia.entries()].find(([, count]) => count === 2);
  assert.ok(twoSession, 'same work should have two sessions');
  const sessions = multi.items.filter((it) => it.mediaId === twoSession[0]);
  assert.equal(new Set(sessions.map((s) => s.airingId)).size, 2);
  assert.ok(sessions.some((s) => s.duration === null));
  assert.ok(multi.items.some((it) => it.episode === null));
  assert.ok(multi.items.some((it) => it.episode === 0));
  const nullDuration = multi.items.find((it) => it.duration === null);
  const startMs = nullDuration.airingAt * 1000;
  assert.equal(getAiringStatus(nullDuration, startMs + 30 * 60 * 1000 - 1).kind, 'airing');
  assert.equal(getAiringStatus(nullDuration, startMs + 30 * 60 * 1000).kind, 'ended');

  const stale = makeScheduleDoc({ name: 'stale' });
  assert.equal(stale.meta.weekStartDate, '2026-12-14');
  assert.equal(stale.meta.weekEndDate, '2026-12-20');
  assert.equal(stale.meta.weekEnd, '2026-12-20T16:00:00.000Z');

  const newWeek = makeScheduleDoc({ name: 'new-week' });
  assert.equal(newWeek.meta.weekStartDate, '2026-12-21');
  assert.equal(newWeek.meta.weekEndDate, '2026-12-27');
  assert.equal(newWeek.meta.weekStart, '2026-12-20T16:00:00.000Z');
  assert.equal(newWeek.meta.isoWeekYear, 2026);
  assert.equal(newWeek.meta.weekNumber, 52);
  assert.ok(newWeek.items.every((it) => it.date >= '2026-12-21' && it.date <= '2026-12-27'));

  const week = makeBaseWeek();
  assert.equal(week.weekStartDate, '2026-12-14');
  assert.equal(week.weekEndDate, '2026-12-20');
  assert.equal(week.weekEndEpoch - week.weekStartEpoch, 7 * 86400);
  assert.equal(makeBaseWeek(FIXTURE_NOWS['new-week']).weekStartDate, '2026-12-21');

  const raw = makeRawAiring({
    id: 12,
    mediaId: 34,
    episode: 5,
    media: { title: { native: '改' } },
  });
  assert.equal(raw.id, 12);
  assert.equal(raw.mediaId, 34);
  assert.equal(raw.media.id, 34);
  assert.equal(raw.episode, 5);
  assert.equal(raw.media.title.native, '改');
  assert.equal(typeof raw.media.title.romaji, 'string');
  const fresh = makeRawAiring();
  fresh.media.title.native = 'mutated';
  assert.notEqual(makeRawAiring().media.title.native, 'mutated');

  const doc = makeScheduleDoc({ name: 'ready' });
  const body = makeRuntimeBody(doc, { nowIso: FIXTURE_NOWS.ready });
  assert.deepEqual(Object.keys(body).sort(), ['items', 'meta', 'serverNow']);
  assert.equal(body.serverNow, '2026-12-19T11:00:00.000Z');
  assert.equal(body.meta.nextRefreshAt, '2026-12-19T20:00:00.000Z');
  assert.equal(body.meta.weekTotal, 81);
  assert.equal(body.items.length, 81);
  assert.equal(body.meta.isStale, false);
  assert.equal(body.meta.lastAttemptAt, null);
  assert.equal(body.meta.lastError, null);
  assert.equal(body.meta.refreshing, false);
  assert.equal(body.meta.manualCooldownSec, 0);
  assert.equal(body.meta.manualRefreshAvailableAt, null);
  assert.equal(body.meta.authRequired, false);
  assert.equal('lastOk' in body.meta, false);
  assert.equal('serverNow' in doc, false);
  assert.equal('isStale' in doc.meta, false);
  assert.equal(body.meta.weekStartDate, doc.meta.weekStartDate);
  assert.deepEqual(validateScheduleDoc(doc), { ok: true, errors: [] });

  const lastError = { code: 'upstream_5xx', message: ERROR_MESSAGES.upstream_5xx };
  const staleBody = makeRuntimeBody(doc, {
    nowIso: '2026-12-21T00:00:05+08:00',
    isStale: true,
    lastAttemptAt: '2026-12-20T20:00:03.000Z',
    lastError,
    refreshing: true,
    manualCooldownSec: 7,
    manualRefreshAvailableAt: '2026-12-20T16:00:12.000Z',
    authRequired: true,
    lastOk: false,
  });
  assert.equal(staleBody.serverNow, '2026-12-20T16:00:05.000Z');
  assert.equal(staleBody.meta.nextRefreshAt, '2026-12-20T20:00:00.000Z');
  assert.equal(staleBody.meta.isStale, true);
  assert.equal(staleBody.meta.lastAttemptAt, '2026-12-20T20:00:03.000Z');
  assert.deepEqual(staleBody.meta.lastError, lastError);
  assert.equal(staleBody.meta.refreshing, true);
  assert.equal(staleBody.meta.manualCooldownSec, 7);
  assert.equal(staleBody.meta.manualRefreshAvailableAt, '2026-12-20T16:00:12.000Z');
  assert.equal(staleBody.meta.authRequired, true);
  assert.equal(staleBody.meta.isoWeekYear, 2026);
  assert.equal(staleBody.meta.weekNumber, 51);

  // 传入的 lastError 在默认 lastOk=true 时仍原样透出（信封无 lastOk 字段）
  const withError = makeRuntimeBody(doc, { nowIso: FIXTURE_NOWS.ready, lastError });
  assert.deepEqual(withError.meta.lastError, lastError);
});

test('错误分类默认消息、可重试判定与错误响应对象', () => {
  const required = [
    'network_unreachable',
    'dns_error',
    'tls_error',
    'timeout',
    'budget_exceeded',
    'rate_limited',
    'upstream_5xx',
    'graphql_errors',
    'bad_payload',
    'payload_too_large',
    'empty_schedule_payload',
    'cache_io',
    'lock_busy',
    'auth_failed',
  ];
  for (const code of required) {
    assert.equal(typeof ERROR_MESSAGES[code], 'string', code);
    assert.ok(ERROR_MESSAGES[code].length > 0, code);
    assert.ok(ERROR_MESSAGES[code].endsWith('。'), code);
  }
  assert.equal(ERROR_MESSAGES.network_unreachable, '无法连接数据源，请检查网络或代理。');
  assert.equal(ERROR_MESSAGES.dns_error, '无法连接数据源，请检查网络或代理。');
  assert.equal(ERROR_MESSAGES.tls_error, '无法连接数据源，请检查网络或代理。');
  assert.equal(ERROR_MESSAGES.timeout, '数据源响应超时，已保留上次缓存。');
  assert.equal(ERROR_MESSAGES.budget_exceeded, '数据源响应超时，已保留上次缓存。');
  assert.equal(ERROR_MESSAGES.rate_limited, '数据源限流，请稍后再试。');
  assert.equal(ERROR_MESSAGES.upstream_5xx, '数据源暂时不可用，请稍后再试。');
  assert.equal(ERROR_MESSAGES.graphql_errors, '数据源返回错误，已保留上次缓存。');
  assert.equal(ERROR_MESSAGES.bad_payload, '数据源返回了无法识别的数据，已保留上次缓存。');
  assert.equal(ERROR_MESSAGES.payload_too_large, '数据源返回了无法识别的数据，已保留上次缓存。');
  assert.equal(ERROR_MESSAGES.empty_schedule_payload, '数据源返回了空的排期，已保留上次缓存。');
  assert.equal(ERROR_MESSAGES.cache_io, '无法写入本机数据目录，请运行诊断。');
  assert.equal(ERROR_MESSAGES.lock_busy, '已有另一个更新正在进行。');
  assert.equal(ERROR_MESSAGES.auth_failed, '管理口令不正确。');

  for (const code of [
    'network_unreachable',
    'dns_error',
    'tls_error',
    'timeout',
    'rate_limited',
    'upstream_5xx',
  ]) {
    assert.equal(isRetryableCode(code), true, code);
  }
  for (const code of [
    'budget_exceeded',
    'graphql_errors',
    'bad_payload',
    'payload_too_large',
    'empty_schedule_payload',
    'cache_io',
    'lock_busy',
    'auth_failed',
    'cooldown',
    'unknown_code',
    '',
    null,
    undefined,
  ]) {
    assert.equal(isRetryableCode(code), false, String(code));
  }

  const cause = new Error('boom');
  const err = new RefreshError('upstream_5xx', undefined, {
    runId: 'run-1',
    attemptedAt: '2026-12-19T11:00:00.000Z',
    status: 503,
    cause,
  });
  assert.ok(err instanceof Error);
  assert.ok(err instanceof RefreshError);
  assert.equal(err.name, 'RefreshError');
  assert.equal(err.code, 'upstream_5xx');
  assert.equal(err.message, ERROR_MESSAGES.upstream_5xx);
  assert.equal(err.runId, 'run-1');
  assert.equal(err.attemptedAt, '2026-12-19T11:00:00.000Z');
  assert.equal(err.retryAfterSec, null);
  assert.equal(err.status, 503);
  assert.equal(err.cause, cause);

  const custom = new RefreshError('cooldown', '操作太频繁，请稍后再试。', { retryAfterSec: 10 });
  assert.equal(custom.message, '操作太频繁，请稍后再试。');
  assert.equal(custom.retryAfterSec, 10);
  assert.equal(custom.runId, null);

  const unknown = new RefreshError('brand_new_code');
  assert.equal(unknown.code, 'brand_new_code');
  assert.equal(typeof unknown.message, 'string');
  assert.ok(unknown.message.length > 0);

  assert.deepEqual(toErrorObject(err), {
    error: {
      code: 'upstream_5xx',
      message: ERROR_MESSAGES.upstream_5xx,
      runId: 'run-1',
      attemptedAt: '2026-12-19T11:00:00.000Z',
    },
  });
  assert.deepEqual(toErrorObject(custom, { attemptedAt: '2026-12-19T11:00:00.000Z' }), {
    error: {
      code: 'cooldown',
      message: '操作太频繁，请稍后再试。',
      runId: null,
      retryAfterSec: 10,
      attemptedAt: '2026-12-19T11:00:00.000Z',
    },
  });
  const noExtra = toErrorObject(custom);
  assert.equal('attemptedAt' in noExtra.error, false);
  assert.equal('retryAfterSec' in noExtra.error, true);

  const generic = toErrorObject(new Error('内部细节不应泄漏'));
  assert.equal(generic.error.code, 'internal_error');
  assert.equal(generic.error.runId, null);
  assert.ok(!String(generic.error.message).includes('内部细节'));

  // 纯错误描述对象可直接转为信封（系统 Error 仍走 internal_error 不泄漏）
  const fsError = Object.assign(new Error('ENOENT: C:\\secret\\path'), { code: 'ENOENT' });
  assert.equal(toErrorObject(fsError).error.code, 'internal_error');
  assert.ok(!toErrorObject(fsError).error.message.includes('secret'));
  assert.deepEqual(
    toErrorObject({ code: 'invalid_request', message: '请求体必须为空对象。' }),
    { error: { code: 'invalid_request', message: '请求体必须为空对象。', runId: null } },
  );
});
