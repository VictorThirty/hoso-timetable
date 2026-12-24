/**
 * 上游 AniList/bangumi-data → schedule.json（schemaVersion 1）的纯转换。
 *
 * 规则摘要：
 * - rawSchedules 为空（0 条）抛 RefreshError('empty_schedule_payload')；>0 但过滤后 0 条是合法空周。
 * - 先过滤（media 存在、type==='ANIME'、isAdult===false、airingAt 在 [weekStartEpoch, weekEndEpoch)），
 *   再按 airingId 去重（保留首条），再做强稳定排序与映射。
 * - bangumi 命中按最终去重后的不同 mediaId 计：先 AniList ID（忽略 sites.site 大小写），
 *   再规范化标题唯一命中（多候选/零候选不算）。
 * - titleNative 只取 media.title.native || ''；展示名 title 才走
 *   bangumi zh-Hans[0] → native → romaji → english → `未命名作品 #<mediaId>`。
 * - 所有 URL 走白名单：外部站点仅 http/https（拒绝凭据）；封面仅 https 且主机为 *.anilist.co。
 * - 中文简介从 descriptionLibrary[mediaId] 合并：descriptionZh 走 cleanDescription；
 *   来源不在 DESCRIPTION_SOURCES 或中文为空时 descriptionSource/descriptionSourceUrl 为 null；
 *   self 不输出 sourceUrl；英文 description 始终保留。
 * - 中文标题从 titleLibrary[mediaId] 合并：命中且 title 非空时直接覆盖展示标题 title 本身；
 *   titleNative / titleRomaji / titleEnglish / aliases / titleFromBangumi 保持原值。
 */

import { DESCRIPTION_SOURCES } from '../../shared/descriptions.js';
import {
  AUTO_REFRESH_TIME,
  BEIJING_TZ,
  getNextRefreshAt,
  secondsToBeijingSlot,
} from '../../shared/time.js';
import { RefreshError } from './errors.js';

const GENRE_MAP = Object.freeze({
  Action: '动作',
  Adventure: '冒险',
  Comedy: '喜剧',
  Drama: '剧情',
  Ecchi: '福利',
  Fantasy: '奇幻',
  Horror: '恐怖',
  'Mahou Shoujo': '魔法少女',
  Mecha: '机甲',
  Music: '音乐',
  Mystery: '悬疑',
  Psychological: '心理',
  Romance: '恋爱',
  'Sci-Fi': '科幻',
  'Slice of Life': '日常',
  Sports: '运动',
  Supernatural: '超自然',
  Thriller: '惊悚',
});
const GENRE_LOOKUP_LOWER = new Map(
  Object.entries(GENRE_MAP).map(([english, chinese]) => [english.toLowerCase(), chinese]),
);

const PREMIERE_SEASONS = new Set(['WINTER', 'SPRING', 'SUMMER', 'FALL']);
const DESCRIPTION_SOURCE_SET = new Set(DESCRIPTION_SOURCES);
const MAX_DESCRIPTION_CODE_POINTS = 2000;
const MAX_ALIASES = 20;
const MAX_SEASON_ITEMS = 2;

const NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  sbquo: '‚',
  bdquo: '„',
  laquo: '«',
  raquo: '»',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
  bull: '•',
  times: '×',
  divide: '÷',
  deg: '°',
  plusmn: '±',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  sup2: '²',
  sup3: '³',
  micro: 'µ',
  para: '¶',
  sect: '§',
  yen: '¥',
  pound: '£',
  cent: '¢',
  euro: '€',
  larr: '←',
  uarr: '↑',
  rarr: '→',
  darr: '↓',
  harr: '↔',
  hearts: '♥',
});

const ANILIST_COVER_HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+anilist\.co$/;
const TITLE_STRIP_RE = /[\s\p{P}\p{S}]+/gu;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function nonEmptyTrimmed(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function normalizeTitleKey(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').toLowerCase().replace(TITLE_STRIP_RE, '');
}

function normalizeIso(value, fallbackMs) {
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return new Date(fallbackMs).toISOString();
}

function normalizeIsoOrNull(value) {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString();
}

function toStringList(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

/** 只接受 http/https，拒绝凭据；返回规范化 href 或 null。 */
export function sanitizeExternalUrl(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  return url.href;
}

/** 封面仅允许 https 且主机属于 *.anilist.co（无凭据、无自定义端口）。 */
export function sanitizeAniListCoverUrl(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (url.port) return null;
  if (!ANILIST_COVER_HOST_RE.test(url.hostname)) return null;
  return url.href;
}

// x/X 都合法（decodeEntities 支持大小写），十六进制数字实体不得因大小写被漏解码。
const ENTITY_RE = /&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]+);/g;

function decodeEntities(text) {
  return text.replace(ENTITY_RE, (match, body) => {
    if (body[0] === '#') {
      const isHex = body[1] === 'x' || body[1] === 'X';
      const digits = isHex ? body.slice(2) : body.slice(1);
      const codePoint = Number.parseInt(digits, isHex ? 16 : 10);
      if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return match;
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) return match;
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return match;
      }
    }
    const named = NAMED_ENTITIES[body] ?? NAMED_ENTITIES[body.toLowerCase()];
    return named !== undefined ? named : match;
  });
}

/**
 * 简介清洗：先解码命名与十进制/十六进制数字实体（单次），再把标签替换为空格，
 * 压缩空白、trim，按 Unicode 码点截断至 2000 后加“…”（结果可为 2001 码点）。
 */
export function cleanDescription(raw) {
  if (typeof raw !== 'string') return '';
  let text = decodeEntities(raw);
  text = text.replace(/<[^>]*>/g, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  const codePoints = Array.from(text);
  if (codePoints.length > MAX_DESCRIPTION_CODE_POINTS) {
    return `${codePoints.slice(0, MAX_DESCRIPTION_CODE_POINTS).join('')}…`;
  }
  return text;
}

/** 类型映射为中文；未收录值原样保留；去空、去重、保序。 */
export function normalizeGenres(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const value of raw) {
    if (typeof value !== 'string') continue;
    const label = value.trim();
    if (!label) continue;
    const mapped =
      GENRE_MAP[label] ?? GENRE_LOOKUP_LOWER.get(label.toLowerCase()) ?? label;
    if (seen.has(mapped)) continue;
    seen.add(mapped);
    out.push(mapped);
  }
  return out;
}

/**
 * 构建 bangumi-data 索引：`{ byId: Map<string, entry>, byTitle: Map<string, entry[]>, size }`。
 * entry = `{ title, zhHans, zhHant, en, anilistId, bangumiId, officialSite }`。
 */
export function buildBangumiIndex(payload) {
  const byId = new Map();
  const byTitle = new Map();
  let size = 0;

  const items = isPlainObject(payload) && Array.isArray(payload.items) ? payload.items : [];
  for (const raw of items) {
    if (!isPlainObject(raw)) continue;
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!title) continue;

    const translate = isPlainObject(raw.titleTranslate) ? raw.titleTranslate : {};
    const zhHans = toStringList(translate['zh-Hans']);
    const zhHant = toStringList(translate['zh-Hant']);
    const en = toStringList(translate.en);

    let anilistId = null;
    let bangumiId = null;
    const sites = Array.isArray(raw.sites) ? raw.sites : [];
    for (const site of sites) {
      if (!isPlainObject(site)) continue;
      const name = typeof site.site === 'string' ? site.site.trim().toLowerCase() : '';
      const id =
        typeof site.id === 'string' || typeof site.id === 'number' ? String(site.id).trim() : '';
      if (!id) continue;
      if (name === 'anilist' && anilistId === null && /^[0-9]+$/.test(id)) anilistId = id;
      if (name === 'bangumi' && bangumiId === null && /^[0-9]+$/.test(id)) bangumiId = id;
    }

    const entry = {
      title,
      zhHans,
      zhHant,
      en,
      anilistId,
      bangumiId,
      officialSite: sanitizeExternalUrl(raw.officialSite),
    };
    size += 1;

    if (entry.anilistId !== null && !byId.has(entry.anilistId)) {
      byId.set(entry.anilistId, entry);
    }

    const keys = new Set();
    for (const candidate of [entry.title, ...entry.zhHans, ...entry.zhHant, ...entry.en]) {
      const key = normalizeTitleKey(candidate);
      if (key) keys.add(key);
    }
    for (const key of keys) {
      const list = byTitle.get(key);
      if (list) list.push(entry);
      else byTitle.set(key, [entry]);
    }
  }

  return { byId, byTitle, size };
}

function findBangumiMatch(index, mediaId, media) {
  if (index && index.byId instanceof Map) {
    const byIdMatch = index.byId.get(String(mediaId));
    if (byIdMatch) return { entry: byIdMatch, via: 'id' };
  }
  if (!index || !(index.byTitle instanceof Map)) return null;

  const title = isPlainObject(media.title) ? media.title : {};
  const queryKeys = new Set();
  for (const value of [title.native, title.romaji, title.english]) {
    const key = normalizeTitleKey(value);
    if (key) queryKeys.add(key);
  }
  const candidates = new Set();
  for (const key of queryKeys) {
    const list = index.byTitle.get(key);
    if (!list) continue;
    for (const entry of list) candidates.add(entry);
  }
  if (candidates.size === 1) {
    const [entry] = candidates;
    return { entry, via: 'title' };
  }
  // 多候选（同名歧义）或零候选都视为未命中
  return null;
}

function buildStartDate(raw) {
  if (!isPlainObject(raw)) return null;
  const { year, month, day } = raw;
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

function normalizeStudios(raw) {
  const nodes = isPlainObject(raw) && Array.isArray(raw.nodes) ? raw.nodes : [];
  const out = [];
  const seen = new Set();
  for (const node of nodes) {
    if (!isPlainObject(node) || typeof node.name !== 'string') continue;
    const name = node.name.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

function normalizeEpisode(raw) {
  if (Number.isInteger(raw) && raw >= 0) return raw;
  return null;
}

function episodeRank(episode) {
  return episode === null ? Number.POSITIVE_INFINITY : episode;
}

function countSeasonMedia(seasonMediaIds) {
  const ids = new Set();
  if (!Array.isArray(seasonMediaIds) && !(seasonMediaIds instanceof Set)) return 0;
  for (const raw of seasonMediaIds) {
    const candidate = isPlainObject(raw) ? (raw.id ?? raw.mediaId) : raw;
    if (Number.isInteger(candidate) && candidate > 0) ids.add(candidate);
  }
  return ids.size;
}

function buildMediaFields(media, mediaId, match, descriptionLibrary = {}, titleLibrary = {}) {
  const titleRaw = isPlainObject(media.title) ? media.title : {};
  const titleNative = typeof titleRaw.native === 'string' ? titleRaw.native : '';
  const titleRomaji = typeof titleRaw.romaji === 'string' ? titleRaw.romaji : '';
  const titleEnglish =
    typeof titleRaw.english === 'string' && titleRaw.english.length > 0 ? titleRaw.english : null;

  const entry = match ? match.entry : null;
  const zhHans = entry ? entry.zhHans : [];
  const zhHant = entry ? entry.zhHant : [];
  const zhPrimary = zhHans[0] ?? null;

  const title =
    zhPrimary ??
    nonEmptyTrimmed(titleRaw.native) ??
    nonEmptyTrimmed(titleRaw.romaji) ??
    nonEmptyTrimmed(titleRaw.english) ??
    `未命名作品 #${mediaId}`;

  // 中文标题库命中时仅覆盖展示标题 title；aliases 等其余字段仍按原标题计算，保持原值。
  const rawTitleEntry = isPlainObject(titleLibrary) ? titleLibrary[String(mediaId)] : undefined;
  const titleEntry = isPlainObject(rawTitleEntry) ? rawTitleEntry : null;
  const finalTitle =
    titleEntry && typeof titleEntry.title === 'string' && titleEntry.title.trim() !== ''
      ? titleEntry.title.trim()
      : title;

  const aliases = [];
  if (entry) {
    const seen = new Set();
    for (const candidate of [...zhHans, ...zhHant]) {
      const alias = candidate.trim();
      if (!alias || alias === title || seen.has(alias)) continue;
      seen.add(alias);
      aliases.push(alias);
      if (aliases.length >= MAX_ALIASES) break;
    }
  }

  const bangumiId = entry && typeof entry.bangumiId === 'string' ? entry.bangumiId : null;
  const bangumiUrl = bangumiId ? `https://bgm.tv/subject/${bangumiId}` : null;

  const coverImage = isPlainObject(media.coverImage) ? media.coverImage : {};
  const cover =
    sanitizeAniListCoverUrl(coverImage.extraLarge) ??
    sanitizeAniListCoverUrl(coverImage.large) ??
    null;

  const averageScore =
    Number.isInteger(media.averageScore) && media.averageScore >= 0 && media.averageScore <= 100
      ? media.averageScore
      : null;
  const episodes = Number.isInteger(media.episodes) && media.episodes > 0 ? media.episodes : null;
  const duration = Number.isInteger(media.duration) && media.duration > 0 ? media.duration : null;
  const idMal = Number.isInteger(media.idMal) && media.idMal > 0 ? media.idMal : null;
  const premiereSeason = PREMIERE_SEASONS.has(media.season) ? media.season : null;
  const premiereYear = Number.isInteger(media.seasonYear) ? media.seasonYear : null;

  // 中文简介：按 mediaId 查本地简介库；清洗规则同英文 description。
  const rawDescriptionEntry = isPlainObject(descriptionLibrary)
    ? descriptionLibrary[String(mediaId)]
    : undefined;
  const descriptionEntry = isPlainObject(rawDescriptionEntry) ? rawDescriptionEntry : null;
  const descriptionZh = descriptionEntry ? cleanDescription(descriptionEntry.zh) : '';
  const descriptionSource =
    descriptionZh !== '' &&
    typeof descriptionEntry.source === 'string' &&
    DESCRIPTION_SOURCE_SET.has(descriptionEntry.source)
      ? descriptionEntry.source
      : null;
  const descriptionSourceUrl =
    descriptionSource !== null && descriptionSource !== 'self'
      ? sanitizeExternalUrl(descriptionEntry.sourceUrl)
      : null;

  return {
    mediaId,
    idMal,
    title: finalTitle,
    titleNative,
    titleRomaji,
    titleEnglish,
    aliases,
    titleFromBangumi: zhPrimary !== null,
    cover,
    siteUrl: `https://anilist.co/anime/${mediaId}`,
    bangumiId,
    bangumiUrl,
    officialSite: entry ? entry.officialSite ?? null : null,
    genres: normalizeGenres(media.genres),
    averageScore,
    episodes,
    duration,
    format: nonEmptyTrimmed(media.format),
    status: nonEmptyTrimmed(media.status),
    premiereSeason,
    premiereYear,
    startDate: buildStartDate(media.startDate),
    studios: normalizeStudios(media.studios),
    description: cleanDescription(media.description),
    descriptionZh,
    descriptionSource,
    descriptionSourceUrl,
  };
}

function buildItem(row, media, mediaId, match, descriptionLibrary = {}, titleLibrary = {}) {
  const airingAt = row.airingAt;
  const slot = secondsToBeijingSlot(airingAt);
  return {
    airingId: row.id,
    ...buildMediaFields(media, mediaId, match, descriptionLibrary, titleLibrary),
    airingAt,
    episode: normalizeEpisode(row.episode),
    weekday: slot.weekday,
    date: slot.date,
    time: slot.time,
  };
}

function normalizeBangumiSource(bangumiSource) {
  const src = isPlainObject(bangumiSource) ? bangumiSource : {};
  const mode = ['cache', 'bundled', 'none'].includes(src.mode) ? src.mode : 'none';
  const version = typeof src.version === 'string' && src.version.length > 0 ? src.version : null;
  const fetchedAt = normalizeIsoOrNull(src.fetchedAt);
  const rawFallbacks = isPlainObject(src.fallbacks) ? src.fallbacks : {};
  return {
    mode,
    version,
    fetchedAt,
    fallbacks: {
      remote: rawFallbacks.remote === true,
      cache: rawFallbacks.cache === true,
      bundled: rawFallbacks.bundled === true,
    },
  };
}

export function transformSchedule({
  rawSchedules,
  seasonMediaIds,
  seasonMedia = [],
  week,
  bangumiIndex,
  bangumiSource,
  nowMs,
  fetchedAt,
  requests,
  endpoint = 'https://graphql.anilist.co',
  descriptionLibrary = {},
  titleLibrary = {},
} = {}) {
  const rawList = Array.isArray(rawSchedules) ? rawSchedules : [];
  if (rawList.length === 0) {
    throw new RefreshError('empty_schedule_payload');
  }

  const weekStartEpoch = week.weekStartEpoch;
  const weekEndEpoch = week.weekEndEpoch;

  // 先过滤（成人/非 ANIME/空 media/窗口外/非法键），过滤前不计数；再按 airingId 去重。
  const seenAiringIds = new Set();
  const kept = [];
  for (const row of rawList) {
    if (!isPlainObject(row)) continue;
    const media = row.media;
    if (!isPlainObject(media)) continue;
    if (media.type !== 'ANIME') continue;
    if (media.isAdult !== false) continue;
    if (!Number.isInteger(row.airingAt)) continue;
    if (!(weekStartEpoch <= row.airingAt && row.airingAt < weekEndEpoch)) continue;
    if (!Number.isInteger(row.id) || row.id <= 0) continue;

    const mediaId = Number.isInteger(row.mediaId) ? row.mediaId : media.id;
    if (!Number.isInteger(mediaId) || mediaId <= 0) continue;

    if (seenAiringIds.has(row.id)) continue;
    seenAiringIds.add(row.id);

    kept.push({
      row,
      media,
      mediaId,
      airingAt: row.airingAt,
      episode: normalizeEpisode(row.episode),
    });
  }

  // 稳定排序：airingAt → mediaId → episode(null 在后) → airingId
  kept.sort((a, b) => {
    if (a.airingAt !== b.airingAt) return a.airingAt - b.airingAt;
    if (a.mediaId !== b.mediaId) return a.mediaId - b.mediaId;
    const ea = episodeRank(a.episode);
    const eb = episodeRank(b.episode);
    if (ea !== eb) return ea < eb ? -1 : 1;
    return a.row.id - b.row.id;
  });

  // bangumi 命中按最终去重后的不同 mediaId 计
  const matchByMediaId = new Map();
  let idHits = 0;
  let titleHits = 0;
  let unmatched = 0;
  for (const entry of kept) {
    if (matchByMediaId.has(entry.mediaId)) continue;
    const match = findBangumiMatch(bangumiIndex, entry.mediaId, entry.media);
    matchByMediaId.set(entry.mediaId, match);
    if (!match) unmatched += 1;
    else if (match.via === 'id') idHits += 1;
    else titleHits += 1;
  }
  const matchedBy =
    idHits > 0 && titleHits > 0
      ? 'mixed'
      : idHits > 0
        ? 'id'
        : titleHits > 0
          ? 'title'
          : 'none';
  const stats = { idHits, titleHits, unmatched, matchedBy };

  const items = kept.map((entry) =>
    buildItem(
      entry.row,
      entry.media,
      entry.mediaId,
      matchByMediaId.get(entry.mediaId),
      descriptionLibrary,
      titleLibrary,
    ),
  );

  // 当季作品目录：保持输入热度顺序、按 ID 去重，仅走作品级字段构造，不参与本周排期统计。
  const catalog = [];
  const seenCatalogIds = new Set();
  for (const media of Array.isArray(seasonMedia) ? seasonMedia : []) {
    if (!isPlainObject(media)) continue;
    if (media.type !== 'ANIME' || media.isAdult !== false) continue;
    if (!Number.isInteger(media.id) || media.id <= 0) continue;
    if (seenCatalogIds.has(media.id)) continue;
    seenCatalogIds.add(media.id);
    const match = findBangumiMatch(bangumiIndex, media.id, media);
    catalog.push(buildMediaFields(media, media.id, match, descriptionLibrary, titleLibrary));
  }

  const dayCounts = [0, 0, 0, 0, 0, 0, 0];
  const mediaIds = new Set();
  for (const item of items) {
    dayCounts[item.weekday - 1] += 1;
    mediaIds.add(item.mediaId);
  }

  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const generatedAt = normalizeIso(fetchedAt, now);
  const nextRefreshAt = new Date(getNextRefreshAt(now)).toISOString();
  const weekDays = Array.isArray(week.weekDays)
    ? week.weekDays.map((day) => ({
        weekday: day.weekday,
        en: day.en,
        zh: day.zh,
        short: day.short,
        date: day.date,
        label: day.label,
      }))
    : [];
  const seasons = Array.isArray(week.seasons)
    ? week.seasons.slice(0, MAX_SEASON_ITEMS).map((season) => ({
        season: season.season,
        seasonYear: season.seasonYear,
      }))
    : [];
  const weekStartMs = Number.isFinite(week.weekStartMs)
    ? week.weekStartMs
    : week.weekStartEpoch * 1000;
  const weekEndMs = Number.isFinite(week.weekEndMs) ? week.weekEndMs : week.weekEndEpoch * 1000;

  const bg = normalizeBangumiSource(bangumiSource);
  const requestCount = Number.isInteger(requests) && requests >= 0 ? requests : 0;

  const doc = {
    schemaVersion: 1,
    meta: {
      generatedAt,
      nextRefreshAt,
      seasonLabel: week.seasonLabel,
      seasonLabelEn: week.seasonLabelEn,
      seasons,
      weekStartDate: week.weekStartDate,
      weekEndDate: week.weekEndDate,
      weekStart: new Date(weekStartMs).toISOString(),
      weekEnd: new Date(weekEndMs).toISOString(),
      isoWeekYear: week.isoWeekYear,
      weekNumber: week.weekNumber,
      weekDays,
      dayCounts,
      seasonTotal: countSeasonMedia(seasonMediaIds),
      weekTotal: items.length,
      weekMediaTotal: mediaIds.size,
      refreshTimezone: BEIJING_TZ,
      autoRefreshTime: AUTO_REFRESH_TIME,
      sources: {
        anilist: {
          endpoint,
          fetchedAt: generatedAt,
          requests: requestCount,
        },
        bangumiData: {
          mode: bg.mode,
          version: bg.version,
          fetchedAt: bg.fetchedAt,
          matchedBy,
          idHits,
          titleHits,
          unmatched,
          fallbacks: bg.fallbacks,
        },
      },
    },
    items,
    catalog,
  };

  return { doc, stats };
}
