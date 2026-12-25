import type { AiringItemLike } from './airing.js';

/** localStorage 键（值为正整数 mediaId 去重升序数组的 JSON 字符串）。 */
export const FOLLOWS_STORAGE_KEY: 'hoso-follows';
export const FOLLOWS_QUEUE_STORAGE_KEY: 'hoso-follows-pending-v1';
export const FOLLOWS_IMPORT_FLAG_KEY: 'hoso-follows-imported-v1';

export interface FollowOp {
  mediaId: number;
  followed: boolean;
}

export function isValidFollowMediaId(value: unknown): value is number;
export function parseFollowQueue(raw: string | null | undefined): FollowOp[];
export function serializeFollowQueue(ops: readonly FollowOp[] | null | undefined): string;
export function normalizeFollowBatchOps(input: unknown, max?: number): FollowOp[] | null;
export function applyFollowOverlay(baseIds: readonly number[] | null | undefined, ops: readonly FollowOp[] | null | undefined): number[];
export function parseFollowsEnvelope(value: unknown): { mediaIds: number[]; revision: number } | null;

/** 追番条目对应的排期条目形状。 */
export interface FollowItemLike extends AiringItemLike {
  mediaId: number;
  title: string;
}

/** 「我的追番」视图中的单个作品条目。 */
export interface FollowViewEntry<T extends FollowItemLike = FollowItemLike, C = unknown> {
  mediaId: number;
  /** 同 mediaId 首次出现的标题；本周与目录均无排期/标题时为空串 */
  title: string;
  /** 同 mediaId 中最早未播条目；已播或无排期时为 null */
  nextItem: T | null;
  /** 标题由目录补足且无 nextItem 时携带的目录条目 */
  catalogItem?: C;
}

/** 解析 localStorage 原始字符串；只保留正整数并去重升序，失败返回空数组。 */
export function parseFollowIds(raw: string | null | undefined): number[];

/** 序列化为规范化的 JSON 字符串（正整数、去重、升序）。 */
export function serializeFollowIds(ids: readonly number[] | null | undefined): string;

/** 切换单个 mediaId 的追番状态；返回新数组，不修改输入。 */
export function toggleFollowId(ids: readonly number[] | null | undefined, mediaId: number): number[];

/** 派生「我的追番」视图：有 nextItem 者按 airingAt → mediaId 升序，无待播者按 mediaId 升序排最后。 */
export function buildFollowView<T extends FollowItemLike, C extends { mediaId: number; title?: string } = T>(
  items: readonly T[] | null | undefined,
  followedIds: readonly number[] | null | undefined,
  nowMs: number,
  catalog?: readonly C[] | null,
): Array<FollowViewEntry<T, C>>;
