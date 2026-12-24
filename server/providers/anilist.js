/**
 * AniList GraphQL 提供者：本周放送分页、当季作品目录分页、极简连通性探针。
 *
 * - 周查询传 airingAt_greater = weekStartEpoch - 1、airingAt_lesser = weekEndEpoch；
 *   每页 50 条，最多 10 页；第 10 页仍 hasNextPage === true → payload_too_large。
 * - 当季查询逐季分页，按 ID 去重合并，不修改传入 seasons。
 * - 缺 data.Page / pageInfo / 列表字段 → bad_payload；GraphQL errors → graphql_errors。
 * - 所有请求 graphql:true、maxBytes 2 MB，经统一 fetchJson（含预算与重试）。
 */

import { RefreshError } from '../lib/errors.js';

export const ANILIST_ENDPOINT = 'https://graphql.anilist.co';

const MAX_PAGES = 10;
const MAX_BYTES = 2 * 1024 * 1024;
const PROBE_MAX_BYTES = 64 * 1024;

const MEDIA_FIELDS = `id
        idMal
        type
        isAdult
        title { romaji native english }
        coverImage { extraLarge large }
        siteUrl
        description(asHtml: false)
        genres
        episodes
        duration
        format
        status
        averageScore
        popularity
        season
        seasonYear
        startDate { year month day }
        studios(isMain: true) { nodes { name } }`;

const WEEK_QUERY = `query ($page: Int, $from: Int, $to: Int) {
  Page(page: $page, perPage: 50) {
    pageInfo { hasNextPage }
    airingSchedules(airingAt_greater: $from, airingAt_lesser: $to, sort: TIME) {
      id
      mediaId
      episode
      airingAt
      media {
${MEDIA_FIELDS}
      }
    }
  }
}`;

const SEASON_QUERY = `query ($page: Int, $season: MediaSeason, $seasonYear: Int) {
  Page(page: $page, perPage: 50) {
    pageInfo { hasNextPage }
    media(season: $season, seasonYear: $seasonYear, type: ANIME, isAdult: false, sort: [POPULARITY_DESC]) {
${MEDIA_FIELDS}
    }
  }
}`;

const PROBE_QUERY = `query {
  Page(perPage: 1) {
    media(id: 1) {
      id
    }
  }
}`;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 分页查询必须返回布尔 hasNextPage；缺失或非布尔一律 bad_payload，避免静默截断。 */
function readHasNextPage(pageData) {
  const pageInfo = pageData.pageInfo;
  if (!isPlainObject(pageInfo) || typeof pageInfo.hasNextPage !== 'boolean') {
    throw new RefreshError('bad_payload');
  }
  return pageInfo.hasNextPage;
}

function skewFromDateHeader(dateHeader, nowMs) {
  if (typeof dateHeader !== 'string' || dateHeader === '') return null;
  const parsed = Date.parse(dateHeader);
  if (!Number.isFinite(parsed)) return null;
  return parsed - nowMs;
}

export function createAniListProvider({
  fetchJson,
  endpoint = ANILIST_ENDPOINT,
  now = Date.now,
} = {}) {
  const nowFn = typeof now === 'function' ? now : () => Number(now);

  async function postGraphql({ query, variables, budget, maxBytes = MAX_BYTES }) {
    return fetchJson({
      url: endpoint,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
      graphql: true,
      maxBytes,
      budget,
      timeoutMs: 15_000,
      retries: 3,
    });
  }

  function extractPage(json, { requirePageInfo = true } = {}) {
    if (!isPlainObject(json)) throw new RefreshError('bad_payload');
    const errors = json.errors;
    const hasErrors =
      errors !== null &&
      errors !== undefined &&
      (Array.isArray(errors) ? errors.length > 0 : typeof errors === 'string' ? errors.length > 0 : Boolean(errors));
    if (hasErrors) {
      throw new RefreshError('graphql_errors');
    }
    const page = isPlainObject(json.data) ? json.data.Page : null;
    if (!isPlainObject(page)) throw new RefreshError('bad_payload');
    if (requirePageInfo && !isPlainObject(page.pageInfo)) {
      throw new RefreshError('bad_payload');
    }
    return page;
  }

  async function fetchWeekSchedule({ week, budget } = {}) {
    if (!isPlainObject(week)) throw new RefreshError('bad_payload');
    const from = week.weekStartEpoch - 1;
    const to = week.weekEndEpoch;

    const rawSchedules = [];
    let requests = 0;
    let dateHeader = null;

    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const res = await postGraphql({
        query: WEEK_QUERY,
        variables: { page, from, to },
        budget,
      });
      requests += Number.isInteger(res?.attempts) && res.attempts > 0 ? res.attempts : 1;
      if (typeof res?.dateHeader === 'string' && res.dateHeader !== '') {
        dateHeader = res.dateHeader;
      }
      const pageData = extractPage(res?.json);
      if (!Array.isArray(pageData.airingSchedules)) {
        throw new RefreshError('bad_payload');
      }
      rawSchedules.push(...pageData.airingSchedules);
      const hasNext = readHasNextPage(pageData);
      if (!hasNext) break;
      if (page === MAX_PAGES) {
        throw new RefreshError('payload_too_large');
      }
    }

    const fetchedAtMs = nowFn();
    return {
      rawSchedules,
      requests,
      fetchedAt: new Date(fetchedAtMs).toISOString(),
      dateHeader,
      clockSkewMs: skewFromDateHeader(dateHeader, fetchedAtMs),
    };
  }

  async function fetchSeasonMediaIds({ seasons, budget } = {}) {
    const list = Array.isArray(seasons) ? seasons : [];
    const ids = new Set();
    let requests = 0;

    for (const item of list) {
      if (!isPlainObject(item)) continue;
      const { season, seasonYear } = item;
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const res = await postGraphql({
          query: SEASON_QUERY,
          variables: { page, season, seasonYear },
          budget,
        });
        requests += Number.isInteger(res?.attempts) && res.attempts > 0 ? res.attempts : 1;
        const pageData = extractPage(res?.json);
        if (!Array.isArray(pageData.media)) {
          throw new RefreshError('bad_payload');
        }
        for (const media of pageData.media) {
          if (isPlainObject(media) && Number.isInteger(media.id) && media.id > 0) {
            ids.add(media.id);
          }
        }
        const hasNext = readHasNextPage(pageData);
        if (!hasNext) break;
        if (page === MAX_PAGES) {
          throw new RefreshError('payload_too_large');
        }
      }
    }

    return { mediaIds: [...ids], requests };
  }

  async function fetchSeasonCatalog({ seasons, budget } = {}) {
    const list = Array.isArray(seasons) ? seasons : [];
    const mediaById = new Map();
    let requests = 0;

    for (const item of list) {
      if (!isPlainObject(item)) continue;
      const { season, seasonYear } = item;
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const res = await postGraphql({
          query: SEASON_QUERY,
          variables: { page, season, seasonYear },
          budget,
        });
        requests += Number.isInteger(res?.attempts) && res.attempts > 0 ? res.attempts : 1;
        const pageData = extractPage(res?.json);
        if (!Array.isArray(pageData.media)) {
          throw new RefreshError('bad_payload');
        }
        for (const media of pageData.media) {
          if (!isPlainObject(media)) continue;
          if (media.type !== 'ANIME' || media.isAdult !== false) continue;
          if (!Number.isInteger(media.id) || media.id <= 0) continue;
          if (!mediaById.has(media.id)) mediaById.set(media.id, media);
        }
        const hasNext = readHasNextPage(pageData);
        if (!hasNext) break;
        if (page === MAX_PAGES) {
          throw new RefreshError('payload_too_large');
        }
      }
    }

    return { media: [...mediaById.values()], requests };
  }

  async function probe({ budget } = {}) {
    const startedAt = nowFn();
    const res = await postGraphql({
      query: PROBE_QUERY,
      variables: {},
      budget,
      maxBytes: PROBE_MAX_BYTES,
    });
    const pageData = extractPage(res?.json, { requirePageInfo: false });
    if (!Array.isArray(pageData.media)) {
      throw new RefreshError('bad_payload');
    }
    const finishedAt = nowFn();
    const dateHeader =
      typeof res?.dateHeader === 'string' && res.dateHeader !== '' ? res.dateHeader : null;
    return {
      ok: true,
      latencyMs: Math.max(0, finishedAt - startedAt),
      dateHeader,
      clockSkewMs: skewFromDateHeader(dateHeader, finishedAt),
      requests: Number.isInteger(res?.attempts) && res.attempts > 0 ? res.attempts : 1,
    };
  }

  return { fetchWeekSchedule, fetchSeasonMediaIds, fetchSeasonCatalog, probe };
}
