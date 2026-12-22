/** 中文简介来源枚举值。 */
export type DescriptionSource = 'bangumi' | 'moegirl' | 'zhwiki' | 'official' | 'web' | 'self';

/** 只读来源枚举列表（与 DESCRIPTION_SOURCE_LABELS 的键一致）。 */
export const DESCRIPTION_SOURCES: readonly DescriptionSource[];

/** 来源值 → 固定中文展示名称。 */
export const DESCRIPTION_SOURCE_LABELS: Readonly<Record<DescriptionSource, string>>;

/** 未知/非法来源返回空串。 */
export function descriptionSourceLabel(source: unknown): string;
