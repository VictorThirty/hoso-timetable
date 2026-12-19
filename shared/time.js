/**
 * 北京时间（Asia/Shanghai，UTC+8，无夏令时）的时间、周、季度、04:00 刷新边界与退避纯函数。
 *
 * 规则：
 * - 全部计算用 UTC 毫秒算术（ms + 8h 后读取 UTC 字段），不使用任何本机时区 getter。
 * - 周窗口为半开区间 [周一 00:00, 下周一 00:00)。
 * - weekEndDate 是周日（展示用），weekEndMs / weekEndEpoch 是下周一 00:00（半开上界）。
 * - getNextRefreshAt 严格晚于当前时刻；isBoundarySatisfied 以最近一个 04:00 边界（含）为准。
 */

export const BEIJING_TZ = 'Asia/Shanghai';
export const AUTO_REFRESH_TIME = '04:00';
export const MAX_AUTO_ATTEMPTS = 5;

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const AUTO_REFRESH_HOUR = 4;

const WEEKDAY_EN = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
const WEEKDAY_ZH = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const WEEKDAY_SHORT = ['一', '二', '三', '四', '五', '六', '日'];

// 1-3 月 WINTER、4-6 月 SPRING、7-9 月 SUMMER、10-12 月 FALL
const SEASON_ORDER = ['WINTER', 'SPRING', 'SUMMER', 'FALL'];
const SEASON_ZH = { WINTER: '冬', SPRING: '春', SUMMER: '夏', FALL: '秋' };

// 自动单目标退避：第 1..4 次失败后的下次尝试延迟；第 5 次起停止（返回 null）
const AUTO_BACKOFF_DELAYS_MS = [0, 2 * MINUTE_MS, 15 * MINUTE_MS, HOUR_MS, 4 * HOUR_MS];

function toMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Date.parse(value);
  return Number.NaN;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function pad4(n) {
  return String(n).padStart(4, '0');
}

/** 北京时间当日 00:00 对应的 UTC 毫秒（向下取整到北京时间零点）。 */
function beijingMidnightMs(ms) {
  return Math.floor((ms + BEIJING_OFFSET_MS) / DAY_MS) * DAY_MS - BEIJING_OFFSET_MS;
}

function splitDate(dateStr) {
  if (typeof dateStr !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

/** 按 ISO 8601（周一开始，含该周周四的周年）从 YYYY-MM-DD 求周与周年。 */
function isoWeekOfDate(dateStr) {
  const split = splitDate(dateStr);
  if (!split) throw new RangeError(`无效的日期字符串：${String(dateStr)}`);
  const dateMs = Date.UTC(split.year, split.month - 1, split.day);
  const mondayIndex = (new Date(dateMs).getUTCDay() + 6) % 7; // 0=周一..6=周日
  const thursdayMs = dateMs + (3 - mondayIndex) * DAY_MS;
  const isoWeekYear = new Date(thursdayMs).getUTCFullYear();
  const jan1Ms = Date.UTC(isoWeekYear, 0, 1);
  const weekNumber = Math.floor((thursdayMs - jan1Ms) / DAY_MS / 7) + 1;
  return { isoWeekYear, weekNumber };
}

function seasonOfDate(dateStr) {
  const split = splitDate(dateStr);
  if (!split) throw new RangeError(`无效的日期字符串：${String(dateStr)}`);
  return {
    season: SEASON_ORDER[Math.floor((split.month - 1) / 3)],
    seasonYear: split.year,
  };
}

/**
 * 把毫秒时间戳拆成北京时间字段。
 * @param {number|string|Date} ms
 * @returns {{year:number,month:number,day:number,hour:number,minute:number,second:number,millisecond:number,weekday:number,date:string,time:string,timeWithSeconds:string}}
 */
export function getBeijingParts(ms) {
  const t = toMs(ms);
  if (!Number.isFinite(t)) throw new RangeError(`无效的时间戳：${String(ms)}`);
  const d = new Date(t + BEIJING_OFFSET_MS);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const second = d.getUTCSeconds();
  const millisecond = d.getUTCMilliseconds();
  const weekday = ((d.getUTCDay() + 6) % 7) + 1; // 1=周一..7=周日
  const date = `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
  const time = `${pad2(hour)}:${pad2(minute)}`;
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    millisecond,
    weekday,
    date,
    time,
    timeWithSeconds: `${time}:${pad2(second)}`,
  };
}

/** 当前北京时间所在周的周一日期（YYYY-MM-DD）。 */
export function getWeekStartDate(nowMs) {
  const t = toMs(nowMs);
  const parts = getBeijingParts(t);
  const weekStartMs = beijingMidnightMs(t) - (parts.weekday - 1) * DAY_MS;
  return getBeijingParts(weekStartMs).date;
}

/** 北京时间星期：1=周一..7=周日。 */
export function getBeijingWeekday(nowMs) {
  return getBeijingParts(toMs(nowMs)).weekday;
}

/**
 * 当前北京时间所在周（半开 [周一 00:00, 下周一 00:00)）的完整信息。
 * weekEndDate 为周日（展示用）；weekEndMs/weekEndEpoch 为下周一 00:00（半开上界）。
 */
export function getWeekInfo(nowMs) {
  const t = toMs(nowMs);
  const parts = getBeijingParts(t);
  const weekStartMs = beijingMidnightMs(t) - (parts.weekday - 1) * DAY_MS;
  const weekEndMs = weekStartMs + 7 * DAY_MS;
  const weekStartDate = getBeijingParts(weekStartMs).date;
  const weekEndDate = getBeijingParts(weekStartMs + 6 * DAY_MS).date;

  const weekDays = [];
  for (let i = 0; i < 7; i += 1) {
    const dayParts = getBeijingParts(weekStartMs + i * DAY_MS);
    weekDays.push({
      weekday: i + 1,
      en: WEEKDAY_EN[i],
      zh: WEEKDAY_ZH[i],
      short: WEEKDAY_SHORT[i],
      date: dayParts.date,
      label: `${pad2(dayParts.month)}.${pad2(dayParts.day)}`,
    });
  }

  const { isoWeekYear, weekNumber } = isoWeekOfDate(weekStartDate);

  const startSeason = seasonOfDate(weekStartDate);
  const endSeason = seasonOfDate(weekEndDate);
  const seasons = [startSeason];
  if (endSeason.season !== startSeason.season || endSeason.seasonYear !== startSeason.seasonYear) {
    seasons.push(endSeason);
  }
  const seasonLabel = seasons.map((s) => `${s.seasonYear} ${SEASON_ZH[s.season]}`).join(' → ');
  const seasonLabelEn = seasons.map((s) => `${s.season} ${s.seasonYear}`).join(' → ');

  return {
    weekStartDate,
    weekEndDate,
    weekStartEpoch: Math.floor(weekStartMs / 1000),
    weekEndEpoch: Math.floor(weekEndMs / 1000),
    weekStartMs,
    weekEndMs,
    isoWeekYear,
    weekNumber,
    weekDays,
    seasons,
    seasonLabel,
    seasonLabelEn,
  };
}

/** 不晚于 nowMs 的最近一个北京时间 04:00 边界（恰为 04:00:00.000 时取当天）。 */
export function getLatestBoundaryMs(nowMs) {
  const t = toMs(nowMs);
  const p = getBeijingParts(t);
  let boundaryMs =
    Date.UTC(p.year, p.month - 1, p.day, AUTO_REFRESH_HOUR, 0, 0, 0) - BEIJING_OFFSET_MS;
  if (boundaryMs > t) boundaryMs -= DAY_MS;
  return boundaryMs;
}

/** 严格晚于 nowMs 的下一个北京时间 04:00（恰为 04:00:00.000 时取次日 04:00）。 */
export function getNextRefreshAt(nowMs) {
  const t = toMs(nowMs);
  let next = getLatestBoundaryMs(t);
  if (next <= t) next += DAY_MS;
  return next;
}

/** 缓存生成时刻是否已覆盖最近一个 04:00 边界（generatedAt >= 最近边界）。 */
export function isBoundarySatisfied(generatedAtMs, nowMs) {
  const generated = toMs(generatedAtMs);
  const now = toMs(nowMs);
  if (!Number.isFinite(generated) || !Number.isFinite(now)) return false;
  return generated >= getLatestBoundaryMs(now);
}

/**
 * 缓存是否过期：无缓存或 cache.weekStartDate !== 当前北京时间周一日期。
 * （同周内是否跨过 04:00 边界由 isBoundarySatisfied 另行判定。）
 */
export function computeIsStale(cacheMeta, nowMs) {
  const now = toMs(nowMs);
  if (!Number.isFinite(now)) return true;
  if (!cacheMeta || typeof cacheMeta !== 'object') return true;
  const weekStartDate = typeof cacheMeta.weekStartDate === 'string' ? cacheMeta.weekStartDate : '';
  if (!weekStartDate) return true;
  return weekStartDate !== getWeekStartDate(now);
}

/**
 * 自动刷新目标的幂等键：
 * - 无缓存或周不一致：`${当前周一}|week-switch`
 * - 否则：`${当前周一}|boundary:${最近 04:00 边界的 ISO UTC}`
 */
export function getTargetKey(cacheMeta, nowMs) {
  const now = toMs(nowMs);
  const currentMonday = getWeekStartDate(now);
  const cacheWeek =
    cacheMeta && typeof cacheMeta === 'object' && typeof cacheMeta.weekStartDate === 'string'
      ? cacheMeta.weekStartDate
      : '';
  if (!cacheWeek || cacheWeek !== currentMonday) {
    return `${currentMonday}|week-switch`;
  }
  return `${currentMonday}|boundary:${new Date(getLatestBoundaryMs(now)).toISOString()}`;
}

/**
 * Unix 秒 → 北京时间槽位。label 形如 `周六 12.19`（周X MM.DD）。
 * @param {number} epochSec
 */
export function secondsToBeijingSlot(epochSec) {
  const p = getBeijingParts(Number(epochSec) * 1000);
  return {
    weekday: p.weekday,
    date: p.date,
    time: p.time,
    label: `${WEEKDAY_ZH[p.weekday - 1]} ${pad2(p.month)}.${pad2(p.day)}`,
  };
}

/**
 * 毫秒时间戳 → 北京时间 `YYYY.MM.DD HH:mm`；无效输入返回空串。
 * @param {number|string|Date} ms
 */
export function formatBeijingDateTime(ms) {
  const t = toMs(ms);
  if (!Number.isFinite(t)) return '';
  const p = getBeijingParts(t);
  return `${pad4(p.year)}.${pad2(p.month)}.${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}`;
}

/**
 * 自动刷新退避：attempt 1→+2m、2→+15m、3→+1h、4→+4h；第 5 次及其他值 → null（停止）。
 * @param {number} attempt
 * @param {number|string|Date} nowMs
 * @returns {number|null}
 */
export function getAutoBackoffAt(attempt, nowMs) {
  if (typeof attempt !== 'number' || !Number.isInteger(attempt)) return null;
  if (attempt < 1 || attempt > 4) return null;
  const now = toMs(nowMs);
  if (!Number.isFinite(now)) return null;
  return now + AUTO_BACKOFF_DELAYS_MS[attempt];
}
