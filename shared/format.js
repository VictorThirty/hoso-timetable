/**
 * 展示格式化与详情外链回退的纯函数（无依赖，除北京时间格式化复用 shared/time.js）。
 * 无效或缺失输入返回空串 / 规格指定的空态文案，不抛错。
 */

import { formatBeijingDateTime, getBeijingParts } from './time.js';

const DATE_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const WEEKDAY_ZH = { 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日' };

function toTimeMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Date.parse(value);
  return Number.NaN;
}

/** 话数：null/undefined/非数值 → “集数未定”；0 → “第 0 话”；8 → “第 8 话”。 */
export function formatEpisode(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '集数未定';
  return `第 ${Math.trunc(n)} 话`;
}

/** 评分：null/非数值 → “暂无评分”；84 → “84 / 100”（不换算十分制）。 */
export function formatScore(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '暂无评分';
  return `${Math.trunc(n)} / 100`;
}

/** 'YYYY-MM-DD' → 'YYYY.MM.DD'；无效返回 ''。 */
export function formatDateDot(date) {
  if (typeof date !== 'string') return '';
  const match = DATE_RE.exec(date.trim());
  if (!match) return '';
  return `${match[1]}.${match[2]}.${match[3]}`;
}

/** 'YYYY-MM-DD' → 'MM.DD'；无效返回 ''。 */
export function formatShortDate(date) {
  if (typeof date !== 'string') return '';
  const match = DATE_RE.exec(date.trim());
  if (!match) return '';
  return `${match[2]}.${match[3]}`;
}

/** ISO 字符串或毫秒时间戳 → 北京时间 'YYYY.MM.DD HH:mm'；无效返回 ''。 */
export function formatDateTimeDot(value) {
  const t = toTimeMs(value);
  if (!Number.isFinite(t)) return '';
  return formatBeijingDateTime(t);
}

/** 北京时间时钟：默认 HH:mm:ss，withSeconds=false 时 HH:mm；无效返回 ''。 */
export function formatClock(ms, withSeconds = true) {
  const t = toTimeMs(ms);
  if (!Number.isFinite(t)) return '';
  const parts = getBeijingParts(t);
  return withSeconds ? parts.timeWithSeconds : parts.time;
}

/** 如 (6, '2026-12-19') → '周六 12.19'；缺失部分自动省略。 */
export function formatWeekdayDate(weekday, date) {
  const zh = WEEKDAY_ZH[weekday] ?? '';
  const short = formatShortDate(date);
  return [zh, short].filter(Boolean).join(' ');
}

/** 去空、去重后取前 max 个（默认 3），以 ' / ' 连接；空 → ''。 */
export function formatGenreList(genres, max = 3) {
  if (!Array.isArray(genres)) return '';
  const unique = [];
  for (const raw of genres) {
    if (typeof raw !== 'string') continue;
    const label = raw.trim();
    if (label && !unique.includes(label)) unique.push(label);
  }
  let limit = 3;
  if (typeof max === 'number' && !Number.isNaN(max)) limit = Math.max(0, Math.floor(max));
  return unique.slice(0, limit).join(' / ');
}

/** 单集时长：正整数 → “24 分钟”；其余 → “未标注”。 */
export function formatDuration(min) {
  if (typeof min !== 'number' || !Number.isFinite(min) || min <= 0) return '未标注';
  return `${Math.trunc(min)} 分钟`;
}

/** 总话数：正整数 → “全 12 话”；其余 → “全话数未定”。 */
export function formatTotalEpisodes(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '全话数未定';
  return `全 ${Math.trunc(n)} 话`;
}

/** Bangumi 搜索链接：https://bgm.tv/subject_search/<encodeURIComponent(title)>?cat=2 */
export function buildBangumiSearchUrl(title) {
  const text = title === null || title === undefined ? '' : String(title);
  return `https://bgm.tv/subject_search/${encodeURIComponent(text)}?cat=2`;
}

function sanitizeHttpUrl(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return value;
}

/**
 * 详情外链：
 * - anilist：siteUrl（仅 http/https），否则按 mediaId 固定模板 https://anilist.co/anime/<id>
 * - bangumi：真实 bangumiUrl（仅 http/https）优先，否则回退为 Bangumi 搜索（bangumiIsSearch=true）
 * - official：officialSite（仅 http/https），否则 null
 */
export function buildDetailLinks(item) {
  if (!item || typeof item !== 'object') {
    return { anilist: null, bangumi: null, bangumiIsSearch: false, official: null };
  }
  const mediaId = Number(item.mediaId);
  const anilist =
    sanitizeHttpUrl(item.siteUrl) ??
    (Number.isInteger(mediaId) && mediaId > 0 ? `https://anilist.co/anime/${mediaId}` : null);

  const realBangumi = sanitizeHttpUrl(item.bangumiUrl);
  const title = typeof item.title === 'string' ? item.title.trim() : '';
  let bangumi = null;
  let bangumiIsSearch = false;
  if (realBangumi) {
    bangumi = realBangumi;
  } else if (title) {
    bangumi = buildBangumiSearchUrl(title);
    bangumiIsSearch = true;
  }

  return {
    anilist,
    bangumi,
    bangumiIsSearch,
    official: sanitizeHttpUrl(item.officialSite),
  };
}
