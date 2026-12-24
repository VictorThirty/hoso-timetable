/**
 * 当季目录条目合并与去重：供两个补译收集函数与两个覆盖率脚本共用同一口径。
 */

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 合并 doc.items 与 doc.catalog ?? []，按 mediaId 去重（items 优先，catalog 内首次出现优先），
 * 仅保留非数组普通对象且 mediaId 为正整数的条目，按 mediaId 升序返回。
 */
export function mergeSeasonEntries(doc) {
  const items = isPlainObject(doc) && Array.isArray(doc.items) ? doc.items : [];
  const catalog = isPlainObject(doc) && Array.isArray(doc.catalog) ? doc.catalog : [];
  const byMediaId = new Map();
  for (const item of [...items, ...catalog]) {
    if (!isPlainObject(item) || !Number.isInteger(item.mediaId) || item.mediaId <= 0) continue;
    if (!byMediaId.has(item.mediaId)) byMediaId.set(item.mediaId, item);
  }
  return [...byMediaId.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, item]) => item);
}
