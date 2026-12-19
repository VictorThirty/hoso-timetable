export interface SearchItemLike {
  title?: string | null;
  titleNative?: string | null;
  titleRomaji?: string | null;
  titleEnglish?: string | null;
  aliases?: readonly string[] | null;
}

export interface GenreItemLike {
  genres?: readonly string[] | null;
}

export interface GenreCount {
  label: string;
  count: number;
}

/** NFKC + 小写 + 去首尾空白；null/undefined → ''。 */
export function foldText(text: unknown): string;
/** 折叠后去掉空白、标点（\p{P}）与符号（\p{S}）。 */
export function compactText(text: unknown): string;
/** 仅匹配 title/titleNative/titleRomaji/titleEnglish/aliases；空查询匹配全部。 */
export function matchesItem(item: SearchItemLike | null | undefined, query: string): boolean;
/** 保持输入顺序；空查询返回输入副本。 */
export function filterSearch<T extends SearchItemLike>(
  items: readonly T[] | null | undefined,
  query: string,
): T[];
/** 全周出现条数降序；并列按中文标签 Unicode 码点升序（字典序）。 */
export function countGenres(items: readonly GenreItemLike[] | null | undefined): GenreCount[];
