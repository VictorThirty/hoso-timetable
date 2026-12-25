/**
 * 追番清单的存储解析与视图派生纯函数（浏览器与 Node 共用，无依赖除 shared/airing.js）。
 * 本模块不读写 localStorage：实际读写与 storage 事件监听在 src/hooks/useFollows.ts。
 *
 * - localStorage 键固定为 FOLLOWS_STORAGE_KEY，值为正整数 mediaId 去重升序数组的 JSON 字符串。
 * - 所有解析失败静默降级，不抛错；函数均返回新数组，不修改输入。
 * - 未播放送判定复用 getAiringStatus(item, nowMs).kind !== 'ended'，不另写时间逻辑。
 */

import { getAiringStatus } from './airing.js';

export const FOLLOWS_STORAGE_KEY = 'hoso-follows';
export const FOLLOWS_QUEUE_STORAGE_KEY = 'hoso-follows-pending-v1';
export const FOLLOWS_IMPORT_FLAG_KEY = 'hoso-follows-imported-v1';

function isPositiveId(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function isValidFollowMediaId(value) {
  return isPositiveId(value);
}

/** 规范化 ID 列表：只保留正整数、去重、升序返回。 */
function normalizeIds(ids) {
  if (!Array.isArray(ids)) return [];
  const seen = new Set();
  for (const id of ids) {
    if (isPositiveId(id)) seen.add(id);
  }
  return [...seen].sort((a, b) => a - b);
}

/** 解析 localStorage 原始字符串；非 JSON、非数组或非法元素静默降级。 */
export function parseFollowIds(raw) {
  if (typeof raw !== 'string' || raw === '') return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  return normalizeIds(parsed);
}

/** 序列化为规范化的 JSON 字符串（正整数、去重、升序）。 */
export function serializeFollowIds(ids) {
  return JSON.stringify(normalizeIds(ids));
}

/** 切换单个 mediaId 的追番状态：已追则移除，未追则添加；返回新数组。 */
export function toggleFollowId(ids, mediaId) {
  const current = normalizeIds(ids);
  if (!isPositiveId(mediaId)) return current;
  const index = current.indexOf(mediaId);
  if (index >= 0) {
    return current.slice(0, index).concat(current.slice(index + 1));
  }
  return current.concat(mediaId).sort((a, b) => a - b);
}

function dedupeOps(list) {
  const byId = new Map();
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (!isPositiveId(entry.mediaId) || typeof entry.followed !== 'boolean') continue;
    byId.set(entry.mediaId, { mediaId: entry.mediaId, followed: entry.followed });
  }
  return [...byId.values()].sort((a, b) => a.mediaId - b.mediaId);
}

/** 解析离线待同步队列 JSON 字符串；非法项静默剔除。 */
export function parseFollowQueue(raw) {
  if (typeof raw !== 'string' || raw === '') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? dedupeOps(parsed) : [];
  } catch {
    return [];
  }
}

export function serializeFollowQueue(ops) {
  return JSON.stringify(dedupeOps(Array.isArray(ops) ? ops : []));
}

/** 严格校验并规范化批量赋值操作；任一元素非法或超量返回 null。 */
export function normalizeFollowBatchOps(input, max = 100) {
  if (!Array.isArray(input) || input.length === 0 || input.length > max) return null;
  for (const entry of input) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !isPositiveId(entry.mediaId) ||
      typeof entry.followed !== 'boolean'
    ) {
      return null;
    }
  }
  return dedupeOps(input);
}

/** 在 baseIds 上按绝对赋值 ops 增删，返回排序去重后的新数组。 */
export function applyFollowOverlay(baseIds, ops) {
  const set = new Set(normalizeIds(baseIds));
  for (const op of dedupeOps(Array.isArray(ops) ? ops : [])) {
    if (op.followed) set.add(op.mediaId);
    else set.delete(op.mediaId);
  }
  return [...set].sort((a, b) => a - b);
}

/** 校验 GET/写接口返回的 {mediaIds, revision, serverNow} 包络，非法返回 null。 */
export function parseFollowsEnvelope(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (!Array.isArray(value.mediaIds) || !value.mediaIds.every(isPositiveId)) return null;
  if (!Number.isInteger(value.revision) || value.revision < 0) return null;
  if (typeof value.serverNow !== 'string' || value.serverNow === '') return null;
  return { mediaIds: normalizeIds(value.mediaIds), revision: value.revision };
}

/**
 * 派生「我的追番」视图：
 * - 为每个已追 mediaId 保留一条记录（本周无排期时 title 为空串、nextItem 为 null），
 *   保证已追但本周无排期或全部已播的作品仍留在列表末尾且可取消。
 * - title 优先取本周 items 中首次出现的非空字符串标题；缺失时补扫 catalog 取标题，
 *   仍无则留空串由面板兜底；仅当本周 items 无该 mediaId 且无 nextItem 时带出 catalogItem
 *   （供面板打开目录详情，避免本周已有已播条目的作品被显示成「本周无排期」）。
 * - nextItem 仍只来自 items：同 mediaId 中 getAiringStatus(it, nowMs).kind !== 'ended'
 *   且 airingAt 最小者（并列时保留首次出现者）。
 * - 有 nextItem 者按 airingAt → mediaId 升序，无待播者按 mediaId 升序排最后。
 */
export function buildFollowView(items, followedIds, nowMs, catalog = []) {
  const entries = new Map();
  for (const id of normalizeIds(followedIds)) {
    entries.set(id, { mediaId: id, title: '', hasTitle: false, nextItem: null, catalogItem: null });
  }
  if (entries.size === 0) return [];

  const list = Array.isArray(items) ? items : [];
  const weekMediaIds = new Set();
  for (const it of list) {
    if (!it || typeof it !== 'object') continue;
    const mediaId = it.mediaId;
    if (!isPositiveId(mediaId)) continue;
    weekMediaIds.add(mediaId);
    const entry = entries.get(mediaId);
    if (!entry) continue;
    if (!entry.hasTitle && typeof it.title === 'string' && it.title !== '') {
      entry.title = it.title;
      entry.hasTitle = true;
    }
    if (getAiringStatus(it, nowMs).kind === 'ended') continue;
    const airingAt = Number(it.airingAt);
    if (!Number.isFinite(airingAt)) continue;
    if (entry.nextItem === null || airingAt < Number(entry.nextItem.airingAt)) {
      entry.nextItem = it;
    }
  }

  const catalogList = Array.isArray(catalog) ? catalog : [];
  for (const it of catalogList) {
    if (!it || typeof it !== 'object') continue;
    const mediaId = it.mediaId;
    if (!isPositiveId(mediaId)) continue;
    const entry = entries.get(mediaId);
    if (!entry || typeof it.title !== 'string' || it.title.trim() === '') continue;
    if (entry.nextItem === null && !weekMediaIds.has(mediaId) && entry.catalogItem === null) {
      entry.catalogItem = it;
    }
    if (!entry.hasTitle) {
      entry.title = it.title;
      entry.hasTitle = true;
    }
  }

  const upcoming = [];
  const noNext = [];
  for (const entry of entries.values()) {
    if (entry.nextItem === null) noNext.push(entry);
    else upcoming.push(entry);
  }
  upcoming.sort(
    (a, b) => Number(a.nextItem.airingAt) - Number(b.nextItem.airingAt) || a.mediaId - b.mediaId,
  );
  noNext.sort((a, b) => a.mediaId - b.mediaId);

  return upcoming.concat(noNext).map(({ mediaId, title, nextItem, catalogItem }) => {
    const view = { mediaId, title, nextItem };
    if (catalogItem !== null) view.catalogItem = catalogItem;
    return view;
  });
}
