export interface DetailLinkItem {
  siteUrl?: string | null;
  mediaId?: number | null;
  title?: string | null;
  bangumiUrl?: string | null;
  officialSite?: string | null;
}

export interface DetailLinks {
  /** http/https 的 siteUrl，或按 mediaId 生成的固定模板；否则 null */
  anilist: string | null;
  /** 真实 Bangumi 条目 URL 或 Bangumi 搜索 URL；无标题且无条目时为 null */
  bangumi: string | null;
  bangumiIsSearch: boolean;
  /** http/https 的 officialSite；否则 null */
  official: string | null;
}

export type DateTimeInput = string | number | Date;

export function formatEpisode(n: number | null | undefined): string;
export function formatScore(n: number | null | undefined): string;
/** 'YYYY-MM-DD' → 'YYYY.MM.DD'；无效返回 '' */
export function formatDateDot(date: string | null | undefined): string;
/** 'YYYY-MM-DD' → 'MM.DD'；无效返回 '' */
export function formatShortDate(date: string | null | undefined): string;
/** ISO 字符串或毫秒 → 北京时间 'YYYY.MM.DD HH:mm'；无效返回 '' */
export function formatDateTimeDot(value: DateTimeInput | null | undefined): string;
/** 北京时间时钟：默认 HH:mm:ss，withSeconds=false 为 HH:mm；无效返回 '' */
export function formatClock(ms: DateTimeInput | null | undefined, withSeconds?: boolean): string;
/** 如 (6, '2026-12-19') → '周六 12.19' */
export function formatWeekdayDate(weekday: number, date: string | null | undefined): string;
/** 去空、去重后取前 max 个（默认 3），以 ' / ' 连接 */
export function formatGenreList(
  genres: readonly string[] | null | undefined,
  max?: number,
): string;
/** 正整数 → “24 分钟”；其余 → “未标注” */
export function formatDuration(min: number | null | undefined): string;
/** 正整数 → “全 12 话”；其余 → “全话数未定” */
export function formatTotalEpisodes(n: number | null | undefined): string;
export function buildBangumiSearchUrl(title: string | null | undefined): string;
export function buildDetailLinks(item: DetailLinkItem | null | undefined): DetailLinks;
