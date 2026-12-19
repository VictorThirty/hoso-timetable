export const BEIJING_TZ: 'Asia/Shanghai';
export const AUTO_REFRESH_TIME: '04:00';
export const MAX_AUTO_ATTEMPTS: 5;

export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type SeasonName = 'WINTER' | 'SPRING' | 'SUMMER' | 'FALL';
export type WeekdayEn = 'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT' | 'SUN';
export type WeekdayZh = '周一' | '周二' | '周三' | '周四' | '周五' | '周六' | '周日';
export type WeekdayShort = '一' | '二' | '三' | '四' | '五' | '六' | '日';
export type TimeInput = number | string | Date;

export interface SeasonRef {
  season: SeasonName;
  seasonYear: number;
}

export interface WeekDay {
  weekday: Weekday;
  en: WeekdayEn;
  zh: WeekdayZh;
  short: WeekdayShort;
  /** YYYY-MM-DD（北京时间） */
  date: string;
  /** MM.DD */
  label: string;
}

export interface WeekInfo {
  /** 周一 YYYY-MM-DD */
  weekStartDate: string;
  /** 周日 YYYY-MM-DD（展示用） */
  weekEndDate: string;
  /** 周一 00:00 北京时间对应的 Unix 秒 */
  weekStartEpoch: number;
  /** 下周一 00:00 北京时间对应的 Unix 秒（半开上界） */
  weekEndEpoch: number;
  /** 周一 00:00 北京时间对应的 UTC 毫秒 */
  weekStartMs: number;
  /** 下周一 00:00 北京时间对应的 UTC 毫秒（半开上界） */
  weekEndMs: number;
  isoWeekYear: number;
  weekNumber: number;
  weekDays: WeekDay[];
  seasons: SeasonRef[];
  /** 如 "2026 秋" 或 "2026 秋 → 2027 冬" */
  seasonLabel: string;
  /** 如 "FALL 2026" 或 "FALL 2026 → WINTER 2027" */
  seasonLabelEn: string;
}

export interface BeijingParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
  /** 1=周一..7=周日 */
  weekday: Weekday;
  /** YYYY-MM-DD */
  date: string;
  /** HH:mm */
  time: string;
  /** HH:mm:ss */
  timeWithSeconds: string;
}

export interface BeijingSlot {
  weekday: Weekday;
  date: string;
  time: string;
  /** 如 "周六 12.19" */
  label: string;
}

export interface CacheMetaLike {
  weekStartDate?: string | null;
  generatedAt?: string | null;
}

export function getBeijingParts(ms: TimeInput): BeijingParts;
export function getWeekStartDate(nowMs: TimeInput): string;
export function getBeijingWeekday(nowMs: TimeInput): Weekday;
export function getWeekInfo(nowMs: TimeInput): WeekInfo;
export function getLatestBoundaryMs(nowMs: TimeInput): number;
export function getNextRefreshAt(nowMs: TimeInput): number;
export function isBoundarySatisfied(generatedAtMs: TimeInput, nowMs: TimeInput): boolean;
export function computeIsStale(
  cacheMeta: CacheMetaLike | null | undefined,
  nowMs: TimeInput,
): boolean;
export function getTargetKey(
  cacheMeta: CacheMetaLike | null | undefined,
  nowMs: TimeInput,
): string;
export function secondsToBeijingSlot(epochSec: number): BeijingSlot;
export function formatBeijingDateTime(ms: TimeInput | null | undefined): string;
/** attempt 1→+2m、2→+15m、3→+1h、4→+4h；第 5 次或其他值 → null。 */
export function getAutoBackoffAt(attempt: number, nowMs: TimeInput): number | null;
