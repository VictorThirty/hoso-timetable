/**
 * 放送状态、倒计时、排序、“下一部 / 正在播出”回退与看板进度的无依赖纯函数。
 *
 * - 时间基准：item.airingAt 为 Unix 秒；nowMs 为已校正服务器偏移的毫秒时间戳。
 * - 单集时长 duration 单位为分钟；缺失、非数值或非正数时回退 30 分钟（DEFAULT_DURATION_MIN）。
 * - 状态边界精确：now === start - 1h 进入“即将开始”；now === start 进入“正在播出”；
 *   now === end 进入“已播出”。倒计时秒数只影响显示，不参与边界判定。
 */

import { secondsToBeijingSlot } from './time.js';

export const DEFAULT_DURATION_MIN = 30;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const SOON_WINDOW_MS = HOUR_MS;
const DEFAULT_DURATION_MS = DEFAULT_DURATION_MIN * MINUTE_MS;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function startMsOf(item) {
  return Number(item && item.airingAt) * 1000;
}

function durationMsOf(item) {
  const minutes = Number(item && item.duration);
  return Number.isFinite(minutes) && minutes > 0 ? minutes * MINUTE_MS : DEFAULT_DURATION_MS;
}

function endMsOf(item) {
  return startMsOf(item) + durationMsOf(item);
}

function episodeRank(episode) {
  if (episode === null || episode === undefined) return Number.POSITIVE_INFINITY;
  const n = Number(episode);
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

function finiteNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** 稳定排序比较器：airingAt 升序 → mediaId 升序 → episode 升序（null 排后）→ airingId 升序。 */
function compareItems(a, b) {
  const air = finiteNumber(a && a.airingAt) - finiteNumber(b && b.airingAt);
  if (air !== 0) return air;
  const media = finiteNumber(a && a.mediaId) - finiteNumber(b && b.mediaId);
  if (media !== 0) return media;
  const ea = episodeRank(a && a.episode);
  const eb = episodeRank(b && b.episode);
  if (ea !== eb) return ea < eb ? -1 : 1;
  const ida = finiteNumber(a && a.airingId);
  const idb = finiteNumber(b && b.airingId);
  if (ida !== idb) return ida - idb;
  return 0;
}

/** 返回按稳定顺序排序的新数组，不修改输入。 */
export function sortItems(items) {
  if (!Array.isArray(items)) return [];
  return items.slice().sort(compareItems);
}

function formatClockSpan(totalSec) {
  const safe = Math.max(0, totalSec);
  // 规格 §2.4：「超过 24 小时」才显示 `N天 HH:mm:ss`；恰好 24h（86400s）仍显示 `24:00:00`，
  // 从 86401s 起进入天分支，避免 1 秒边界歧义。
  const days = safe > 86400 ? Math.floor(safe / 86400) : 0;
  const rem = days > 0 ? safe % 86400 : safe;
  const hh = Math.floor(rem / 3600);
  const mm = Math.floor((rem % 3600) / 60);
  const ss = rem % 60;
  const clock = `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
  return days > 0 ? `${days}天 ${clock}` : clock;
}

function formatMinuteSecond(totalSec) {
  const safe = Math.max(0, totalSec);
  return `${pad2(Math.floor(safe / 60))}:${pad2(safe % 60)}`;
}

/**
 * 放送状态：
 * - upcoming（now < start - 1h）：label 未播，countdown 为 HH:mm:ss，超过 24h（>86400s）为 `N天 HH:mm:ss`
 * - soon（start - 1h <= now < start）：即将开始，countdown 为 HH:mm:ss，alert=true
 * - airing（start <= now < end）：正在播出，countdown 为“剩余 mm:ss”，alert=true
 * - ended（now >= end）：已播出，countdown=null，draft=true
 * 倒计时按秒向上取整，保证开播前 1ms 仍显示 00:00:01；ariaText 只给粗粒度文本（不含秒）。
 */
export function getAiringStatus(item, nowMs) {
  const now = Number(nowMs);
  const start = startMsOf(item);
  const end = endMsOf(item);

  if (now < start - SOON_WINDOW_MS) {
    const totalSec = Math.max(0, Math.ceil((start - now) / 1000));
    return {
      kind: 'upcoming',
      label: '未播',
      countdown: formatClockSpan(totalSec),
      ariaText: `将于 ${secondsToBeijingSlot(Number(item && item.airingAt)).time} 播出`,
      alert: false,
      draft: false,
    };
  }
  if (now < start) {
    const totalSec = Math.max(0, Math.ceil((start - now) / 1000));
    return {
      kind: 'soon',
      label: '即将开始',
      countdown: formatClockSpan(totalSec),
      ariaText: '即将开始',
      alert: true,
      draft: false,
    };
  }
  if (now < end) {
    const totalSec = Math.max(0, Math.ceil((end - now) / 1000));
    return {
      kind: 'airing',
      label: '正在播出',
      countdown: formatMinuteSecond(totalSec),
      ariaText: '正在播出',
      alert: true,
      draft: false,
    };
  }
  return {
    kind: 'ended',
    label: '已播出',
    countdown: null,
    ariaText: '已播出',
    alert: false,
    draft: true,
  };
}

function airingItemsSorted(list, now) {
  return list
    .filter((it) => startMsOf(it) <= now && now < endMsOf(it))
    .sort((a, b) => endMsOf(a) - endMsOf(b) || compareItems(a, b));
}

/**
 * 选择“下一部 / 正在播出”：
 * - 有未来场次（start > now）：取最早开播的一条 → kind 'next'
 * - 否则有正在播出（start <= now < end）：取最早结束的一条 → kind 'airing'
 * - 否则：本周有记录但全部已播 → 'all-aired'；本周无任何记录 → 'empty-week'
 */
export function pickNextUp(items, nowMs) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return { kind: 'empty-week', item: null, remainingMs: null };
  const now = Number(nowMs);
  const sorted = list.slice().sort(compareItems);

  const next = sorted.find((it) => startMsOf(it) > now);
  if (next) return { kind: 'next', item: next, remainingMs: startMsOf(next) - now };

  const airing = airingItemsSorted(sorted, now);
  if (airing.length > 0) {
    const first = airing[0];
    return { kind: 'airing', item: first, remainingMs: endMsOf(first) - now };
  }
  return { kind: 'all-aired', item: null, remainingMs: null };
}

/**
 * 看板与侧栏“接下来播出”共用的视图（两者共用 pickNextUp 的选择）：
 * - mode 'next'：primary = 最近一条未来场次，more = 其后最多 4 条（共 5 条），futureCount = 全周未来场次总数
 * - mode 'airing'：primary = 最早结束的正在播出，more = 次早 1 条（共 2 条），futureCount = 0
 * - mode 'all-aired' | 'empty-week'：primary = null，more = []，futureCount = 0
 */
export function buildNextUpView(items, nowMs) {
  const list = Array.isArray(items) ? items : [];
  const now = Number(nowMs);
  const pick = pickNextUp(list, now);
  const sorted = list.slice().sort(compareItems);

  if (pick.kind === 'next') {
    const future = sorted.filter((it) => startMsOf(it) > now);
    return {
      mode: 'next',
      primary: future[0] ?? null,
      more: future.slice(1, 5),
      futureCount: future.length,
    };
  }
  if (pick.kind === 'airing') {
    const airing = airingItemsSorted(sorted, now);
    return {
      mode: 'airing',
      primary: airing[0] ?? null,
      more: airing.slice(1, 2),
      futureCount: 0,
    };
  }
  return { mode: pick.kind, primary: null, more: [], futureCount: 0 };
}

/** 侧栏“接下来”紧凑队列：跳过主项（状态带已展示）之后的接下来 count 条。 */
export function buildNextQueue(items, nowMs, count = 5) {
  const limit = Math.max(0, Math.floor(Number(count)) || 0);
  const list = Array.isArray(items) ? items : [];
  const now = Number(nowMs);
  const pick = pickNextUp(list, now);
  const sorted = sortItems(list);

  if (pick.kind === 'next') {
    const future = sorted.filter((it) => startMsOf(it) > now);
    return {
      mode: 'next',
      primary: future[0] ?? null,
      queue: future.slice(1, 1 + limit),
      futureCount: future.length,
    };
  }
  if (pick.kind === 'airing') {
    const airing = airingItemsSorted(sorted, now);
    return {
      mode: 'airing',
      primary: airing[0] ?? null,
      queue: airing.slice(1, 1 + limit),
      futureCount: 0,
    };
  }
  return { mode: pick.kind, primary: null, queue: [], futureCount: 0 };
}

/** 看板真实进度：已开播（airingAt * 1000 <= now）条数、总数与比例。 */
export function getBoardProgress(items, nowMs) {
  const list = Array.isArray(items) ? items : [];
  const total = list.length;
  if (total === 0) return { pastCount: 0, total: 0, ratio: 0 };
  const now = Number(nowMs);
  const pastCount = list.filter((it) => startMsOf(it) <= now).length;
  return { pastCount, total, ratio: pastCount / total };
}
