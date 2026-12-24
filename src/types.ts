/**
 * 前端共享类型：与 shared/schedule.schema.json（§4.2）和 API 合同（§4.3）一一对应。
 * 时间一律为 UTC ISO 字符串或 Unix 秒；展示层用 shared/time.js 与 shared/format.js 转成北京时间。
 */

import type { DescriptionSource } from '../shared/descriptions.js';
import type { SeasonName, Weekday, WeekDay, WeekdayEn, WeekdayZh } from '../shared/time.js';

export type { SeasonName, Weekday, WeekDay, WeekdayEn, WeekdayZh };

/** 中文类型标签（未收录的类型保留英文原文）。 */
export type Genre = string;

export interface SeasonRef {
  season: SeasonName;
  seasonYear: number;
}

export interface AnilistSourceMeta {
  endpoint: string;
  fetchedAt: string;
  /** 本次刷新实际请求数（含重试） */
  requests: number;
}

export interface BangumiFallbacks {
  remote: boolean;
  cache: boolean;
  bundled: boolean;
}

export interface BangumiSourceMeta {
  mode: 'cache' | 'bundled' | 'none';
  version: string | null;
  fetchedAt: string | null;
  matchedBy: 'id' | 'title' | 'mixed' | 'none';
  idHits: number;
  titleHits: number;
  unmatched: number;
  fallbacks: BangumiFallbacks;
}

export interface ScheduleSources {
  anilist: AnilistSourceMeta;
  bangumiData: BangumiSourceMeta;
}

export interface ScheduleLastError {
  code: string;
  message: string;
}

/** 单条本周放送记录（§4.2 items[] 全部字段）。 */
export interface ScheduleItem {
  /** AniList AiringSchedule.id；列表 key */
  airingId: number;
  mediaId: number;
  idMal: number | null;
  title: string;
  titleNative: string;
  titleRomaji: string;
  titleEnglish: string | null;
  aliases: string[];
  titleFromBangumi: boolean;
  cover: string | null;
  siteUrl: string;
  bangumiId: string | null;
  bangumiUrl: string | null;
  officialSite: string | null;
  genres: Genre[];
  averageScore: number | null;
  episodes: number | null;
  duration: number | null;
  format: string | null;
  status: string | null;
  premiereSeason: SeasonName | null;
  premiereYear: number | null;
  /** YYYY-MM-DD */
  startDate: string | null;
  studios: string[];
  description: string;
  /** 中文简介（本地简介库合并；未收录时为空串） */
  descriptionZh?: string;
  /** 中文简介来源；无中文时为 null */
  descriptionSource?: DescriptionSource | null;
  /** 网页来源链接；自译或无效时为 null */
  descriptionSourceUrl?: string | null;
  /** 本周场次开播时刻（Unix 秒） */
  airingAt: number;
  episode: number | null;
  /** 1=周一..7=周日（北京时间） */
  weekday: Weekday;
  /** YYYY-MM-DD（北京时间） */
  date: string;
  /** HH:mm（北京时间） */
  time: string;
}

/** 当季目录条目（作品级字段，不带任何排期字段）。 */
export type CatalogItem = Omit<
  ScheduleItem,
  'airingId' | 'airingAt' | 'episode' | 'weekday' | 'date' | 'time'
>;

/** API 响应中的 meta：核心缓存 meta + 运行期字段。 */
export interface ScheduleMeta {
  generatedAt: string;
  /** 严格晚于当前时刻的下一个北京时间 04:00（API 每次重算） */
  nextRefreshAt: string;
  seasonLabel: string;
  seasonLabelEn: string;
  seasons: SeasonRef[];
  /** 周一 YYYY-MM-DD */
  weekStartDate: string;
  /** 周日 YYYY-MM-DD */
  weekEndDate: string;
  /** 周一 00:00 北京时间对应 UTC ISO */
  weekStart: string;
  /** 下周一 00:00 北京时间对应 UTC ISO（半开上界） */
  weekEnd: string;
  isoWeekYear: number;
  weekNumber: number;
  weekDays: WeekDay[];
  /** 周一到周日每日条数（和 = weekTotal） */
  dayCounts: number[];
  seasonTotal: number;
  weekTotal: number;
  weekMediaTotal: number;
  refreshTimezone: 'Asia/Shanghai';
  autoRefreshTime: '04:00';
  sources: ScheduleSources;
  /** 缓存周与当前北京时间周不一致 */
  isStale: boolean;
  lastAttemptAt: string | null;
  lastError: ScheduleLastError | null;
  refreshing: boolean;
  /** 手动刷新剩余冷却秒数（0 表示可点） */
  manualCooldownSec: number;
  manualRefreshAvailableAt: string | null;
  authRequired: boolean;
}

export interface ScheduleResponse {
  meta: ScheduleMeta;
  items: ScheduleItem[];
  /** 当季作品目录（旧缓存可缺省）；按热度顺序 */
  catalog?: CatalogItem[];
  serverNow: string;
}

/** GET /api/schedule 202 preparing 响应体 */
export interface PreparingBody {
  status: 'preparing';
  message: string;
  runId: string | null;
  serverNow: string;
}

export interface ErrorBody {
  error: {
    code: string;
    message: string;
    runId: string | null;
    attemptedAt?: string | null;
    retryAfterSec?: number;
  };
}

export interface HealthCache {
  state: 'ok' | 'missing' | 'corrupt';
  generatedAt: string | null;
  weekStartDate: string | null;
  isStale: boolean;
}

export interface HealthLastAttempt {
  at: string;
  ok: boolean;
  error: ScheduleLastError | null;
}

export interface HealthSourceMode {
  anilist: string;
  bangumiData: 'cache' | 'bundled' | 'none';
}

/** GET /api/health 响应字段（§4.3）。 */
export interface HealthResponse {
  app: 'hoso-timetable';
  version: string;
  pid: number;
  port: number | null;
  host: string;
  startedAt: string;
  uptimeSec: number;
  dataDir: string | null;
  cache: HealthCache;
  boundarySatisfied: boolean;
  refreshing: boolean;
  /** 正在刷新时的开始时刻 ISO；否则 null */
  refreshStartedAt: string | null;
  /** 正在刷新时的 runId；否则 null */
  refreshRunId: string | null;
  nextRefreshAt: string;
  lastAttempt: HealthLastAttempt | null;
  sourceMode: HealthSourceMode;
}

/** 前端统一错误形状（由 ApiError 字段映射而来）。 */
export interface UiError {
  code: string;
  message: string;
  runId: string | null;
  attemptedAt: string | null;
  retryAfterSec: number | null;
}

/** 全局黄旗提示（同一时刻只显示最高优先级一条）。 */
export interface GlobalNotice {
  priority: 3 | 4 | 5 | 6;
  flag: '注意' | '失败';
  text: string;
}
