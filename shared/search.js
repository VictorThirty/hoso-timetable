/**
 * 搜索匹配与类型频次统计的纯函数。
 *
 * 匹配字段仅为 title / titleNative / titleRomaji / titleEnglish / aliases（不搜简介、制作公司、类型）。
 * 折叠形式 = NFKC + 小写 + 去首尾空白；紧凑形式 = 折叠后再去掉空白、标点（\p{P}）与符号（\p{S}）。
 * 命中条件：任一字段的折叠形式包含关键词折叠形式，或（关键词紧凑形式非空时）紧凑形式包含关键词紧凑形式。
 */

const SEARCH_FIELDS = ['title', 'titleNative', 'titleRomaji', 'titleEnglish'];
const COMPACT_STRIP_RE = /[\s\p{P}\p{S}]+/gu;

/** NFKC 归一化 + 小写 + 去首尾空白；null/undefined → ''。 */
export function foldText(text) {
  if (text === null || text === undefined) return '';
  return String(text).normalize('NFKC').toLowerCase().trim();
}

/** 折叠后再去掉空白、标点与符号，用于跨标点/空格匹配。 */
export function compactText(text) {
  return foldText(text).replace(COMPACT_STRIP_RE, '');
}

/** 查询词是否命中条目；空查询（trim 后为空）视为匹配全部。 */
export function matchesItem(item, query) {
  if (!item || typeof item !== 'object') return false;
  const qFold = foldText(query);
  if (qFold === '') return true;
  const qCompact = compactText(query);

  const fields = [];
  for (const key of SEARCH_FIELDS) {
    const value = item[key];
    if (typeof value === 'string' && value !== '') fields.push(value);
  }
  if (Array.isArray(item.aliases)) {
    for (const alias of item.aliases) {
      if (typeof alias === 'string' && alias !== '') fields.push(alias);
    }
  }

  for (const field of fields) {
    if (foldText(field).includes(qFold)) return true;
    if (qCompact !== '' && compactText(field).includes(qCompact)) return true;
  }
  return false;
}

/** 过滤并保持输入顺序（返回新数组）；空查询返回输入顺序的副本。 */
export function filterSearch(items, query) {
  if (!Array.isArray(items)) return [];
  if (foldText(query) === '') return items.slice();
  return items.filter((item) => matchesItem(item, query));
}

/**
 * 全周 genres 出现条数：按条计数（同一 item 内重复的同一类型只计一次），
 * 频次降序；并列按中文标签 Unicode 码点升序（字典序，不依赖本机 locale）。
 * 返回 [{label, count}] 新数组。
 */
export function countGenres(items) {
  if (!Array.isArray(items)) return [];
  const counter = new Map();
  for (const item of items) {
    const genres = item && Array.isArray(item.genres) ? item.genres : null;
    if (!genres) continue;
    const seenInItem = new Set();
    for (const raw of genres) {
      if (typeof raw !== 'string') continue;
      const label = raw.trim();
      if (!label || seenInItem.has(label)) continue;
      seenInItem.add(label);
      counter.set(label, (counter.get(label) ?? 0) + 1);
    }
  }
  return Array.from(counter, ([label, count]) => ({ label, count })).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    if (a.label < b.label) return -1;
    if (a.label > b.label) return 1;
    return 0;
  });
}
