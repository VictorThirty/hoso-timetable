/**
 * 中文简介来源枚举与固定中文名称映射（前后端与校验共用）。
 *
 * 枚举值写入 schedule.json item.descriptionSource；展示名称由
 * descriptionSourceLabel 统一映射，未知/非法来源返回空串。
 */

export const DESCRIPTION_SOURCES = Object.freeze([
  'bangumi',
  'moegirl',
  'zhwiki',
  'official',
  'web',
  'self',
]);

export const DESCRIPTION_SOURCE_LABELS = Object.freeze({
  bangumi: 'Bangumi',
  moegirl: '萌娘百科',
  zhwiki: '中文维基',
  official: '官方中文页',
  web: '中文网页',
  self: '自译',
});

export function descriptionSourceLabel(source) {
  return typeof source === 'string' && Object.prototype.hasOwnProperty.call(DESCRIPTION_SOURCE_LABELS, source)
    ? DESCRIPTION_SOURCE_LABELS[source]
    : '';
}
