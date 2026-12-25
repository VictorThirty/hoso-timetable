/**
 * 运行时装配：把 logger、storage、providers、refresh manager、scheduler 与 Express app
 * 组合为可启动的运行时（尚未 listen，由 server/index.js 负责 init 与监听）。
 *
 * - buildFetchSchedule({anilist,bangumi,version,now,loadDescriptions,loadTitles})：周排期 → 当季作品目录 → bangumi
 *   子预算 min(20s, 父剩余) → transformSchedule；每次刷新都调用 loadDescriptions / loadTitles 重新读取中文简介库
 *   与中文标题库（失败/非对象回退空库，绝不致命）；bangumi 永不致命，任何 AniList 失败原样外抛，
 *   当季目录 media 非数组抛 RefreshError('bad_payload') 以保留旧缓存、不静默发布空目录。
 * - createRuntime(config,{fetchImpl,now,logger})：顺序 logger → storage → providers → manager
 *   → scheduler → app；serviceInfo 使用真实 pid/port/host/dataDir/version/startedAtMs。
 */

import fs from 'node:fs';
import path from 'node:path';

import { getWeekInfo } from '../shared/time.js';
import { createApp } from './app.js';
import { createLogger } from './logger.js';
import { loadDescriptionEntries } from './lib/descriptions.js';
import { loadTitleEntries } from './lib/titles.js';
import { RefreshError } from './lib/errors.js';
import { createRefreshBudget, createFetchJson } from './lib/fetch-json.js';
import { createProxyDispatcher } from './lib/proxy.js';
import { createSqliteStorage } from './lib/sqlite-storage.js';
import { buildBangumiIndex, transformSchedule } from './lib/transform.js';
import { createAniListProvider, ANILIST_ENDPOINT } from './providers/anilist.js';
import { createBangumiDataProvider, readBangumiVersion } from './providers/bangumi-data.js';
import { createPresence } from './presence.js';
import { createRefreshManager } from './refresh.js';
import { createScheduler } from './scheduler.js';
import { updateStandaloneSnapshot } from './lib/standalone.js';

const BANGUMI_SUB_BUDGET_MS = 20_000;

function readAppVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return typeof pkg.version === 'string' && pkg.version !== '' ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export const APP_VERSION = readAppVersion();

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function defaultBangumiMeta(version) {
  return {
    mode: 'none',
    version: typeof version === 'string' && version !== '' ? version : null,
    fetchedAt: null,
    fallbacks: { remote: true, cache: false, bundled: false },
  };
}

/**
 * 创建刷新回调：组装 AniList 周排期 + 当季目录 + bangumi-data（可降级）并转换为 schedule 文档。
 * @returns {(args:{week?:object, nowMs?:number, budget?:object, runId?:string}) => Promise<{doc:object, clockSkewMs:number|null}>}
 */
export function buildFetchSchedule({
  anilist,
  bangumi,
  version = null,
  now = Date.now,
  endpoint = ANILIST_ENDPOINT,
  loadDescriptions = () => ({}),
  loadTitles = () => ({}),
} = {}) {
  if (
    !anilist ||
    typeof anilist.fetchWeekSchedule !== 'function' ||
    (typeof anilist.fetchSeasonCatalog !== 'function' && typeof anilist.fetchSeasonMediaIds !== 'function')
  ) {
    throw new TypeError('buildFetchSchedule 需要 anilist 提供者');
  }
  if (!bangumi || typeof bangumi.load !== 'function') {
    throw new TypeError('buildFetchSchedule 需要 bangumi 提供者');
  }
  const nowFn = typeof now === 'function' ? now : () => Number(now);

  return async function fetchSchedule({ week, nowMs, budget } = {}) {
    const nowValue = nowFn();
    const baseMs = Number.isFinite(nowMs) ? nowMs : nowValue;
    const weekInfo = week && typeof week === 'object' ? week : getWeekInfo(baseMs);

    // 1) AniList 周排期（任何失败原样外抛）
    const weekResult = await anilist.fetchWeekSchedule({ week: weekInfo, budget });
    const rawSchedules = Array.isArray(weekResult?.rawSchedules) ? weekResult.rawSchedules : [];
    const weekRequests = Number.isInteger(weekResult?.requests) && weekResult.requests > 0 ? weekResult.requests : 0;

    // 2) AniList 当季作品目录（兼容仅提供 fetchSeasonMediaIds 的桩）
    let seasonMedia = [];
    let seasonMediaIds = [];
    let seasonRequests = 0;
    let seasonResult = null;
    if (typeof anilist.fetchSeasonCatalog === 'function') {
      seasonResult = await anilist.fetchSeasonCatalog({ seasons: weekInfo.seasons, budget });
      if (!Array.isArray(seasonResult?.media)) {
        throw new RefreshError('bad_payload');
      }
      seasonMedia = seasonResult.media;
      seasonMediaIds = seasonMedia.map((media) => media?.id);
    } else {
      seasonResult = await anilist.fetchSeasonMediaIds({ seasons: weekInfo.seasons, budget });
      seasonMediaIds = Array.isArray(seasonResult?.mediaIds) ? seasonResult.mediaIds : [];
    }
    seasonRequests =
      Number.isInteger(seasonResult?.requests) && seasonResult.requests > 0 ? seasonResult.requests : 0;

    // 3) bangumi-data（独立子预算，永不致命）
    const remaining =
      budget && typeof budget.remainingMs === 'function' ? budget.remainingMs() : BANGUMI_SUB_BUDGET_MS;
    const subLimit = Math.max(
      0,
      Math.min(BANGUMI_SUB_BUDGET_MS, Number.isFinite(remaining) ? remaining : BANGUMI_SUB_BUDGET_MS),
    );
    const subBudget = createRefreshBudget(subLimit, nowFn);
    let bangumiResult = null;
    try {
      bangumiResult = await bangumi.load({ budget: subBudget });
    } catch {
      bangumiResult = null;
    }
    const payload = bangumiResult && typeof bangumiResult === 'object' ? bangumiResult.payload ?? null : null;
    const sourceMeta =
      bangumiResult && typeof bangumiResult === 'object' && bangumiResult.meta && typeof bangumiResult.meta === 'object'
        ? bangumiResult.meta
        : defaultBangumiMeta(version);
    const bangumiIndex = buildBangumiIndex(payload);

    // 3.5) 中文简介库：每次刷新重新读取；加载异常/返回非对象回退空库，绝不拖垮刷新
    let descriptionLibrary = {};
    try {
      const loaded = typeof loadDescriptions === 'function' ? loadDescriptions() : null;
      if (isPlainObject(loaded)) descriptionLibrary = loaded;
    } catch {
      descriptionLibrary = {};
    }

    // 3.6) 中文标题库：每次刷新重新读取；加载异常/返回非对象回退空库，绝不拖垮刷新
    let titleLibrary = {};
    try {
      const loaded = typeof loadTitles === 'function' ? loadTitles() : null;
      if (isPlainObject(loaded)) titleLibrary = loaded;
    } catch {
      titleLibrary = {};
    }

    // 4) 转换为 schedule 文档
    const { doc } = transformSchedule({
      rawSchedules,
      seasonMediaIds,
      seasonMedia,
      week: weekInfo,
      bangumiIndex,
      bangumiSource: sourceMeta,
      nowMs: baseMs,
      fetchedAt: new Date(nowValue).toISOString(),
      requests: weekRequests + seasonRequests,
      endpoint,
      descriptionLibrary,
      titleLibrary,
    });

    const clockSkewMs =
      typeof weekResult?.clockSkewMs === 'number' && Number.isFinite(weekResult.clockSkewMs)
        ? weekResult.clockSkewMs
        : null;
    return { doc, clockSkewMs };
  };
}

/**
 * 组装运行时（不 listen）。
 * @returns {{ app: import('express').Express, manager: object, scheduler: object, logger: object, storage: object, init: () => Promise<any> }}
 */
export function createRuntime(config, { fetchImpl, now = Date.now, logger = null, storage: injectedStorage = null } = {}) {
  if (!config || typeof config !== 'object') throw new TypeError('createRuntime 需要 config');
  const nowFn = typeof now === 'function' ? now : () => Number(now);
  const version = APP_VERSION;

  // 1) logger
  const logDir = config.dataDir ? path.join(config.dataDir, 'logs') : '';
  const activeLogger = logger ?? createLogger({ logDir, now: nowFn });

  // 2) storage（SQLite 为唯一运行时业务数据源）
  const storage =
    injectedStorage ??
    createSqliteStorage({
      dataDir: config.dataDir,
      dbPath: config.dbPath,
      now: nowFn,
      logger: activeLogger,
    });

  // 3) providers
  const { dispatcher } = createProxyDispatcher(config.proxyUrl ?? '');
  const { fetchJson } = createFetchJson({
    fetchImpl,
    now: nowFn,
    ...(dispatcher ? { dispatcher } : {}),
  });
  const anilist = createAniListProvider({ fetchJson, now: nowFn });
  const bangumiVersion = readBangumiVersion();
  const bangumi = createBangumiDataProvider({
    fetchJson,
    dataDir: config.dataDir,
    version: bangumiVersion,
    now: nowFn,
  });
  const fetchSchedule = buildFetchSchedule({
    anilist,
    bangumi,
    version: bangumiVersion,
    now: nowFn,
    loadDescriptions: loadDescriptionEntries,
    loadTitles: loadTitleEntries,
  });

  // 4) refresh manager
  const manager = createRefreshManager({
    storage,
    fetchSchedule,
    logger: activeLogger,
    config,
    serviceInfo: {
      version,
      pid: process.pid,
      port: config.port,
      host: config.host,
      dataDir: config.dataDir,
      startedAtMs: nowFn(),
    },
    now: nowFn,
    onSuccess: (doc) => updateStandaloneSnapshot(doc),
  });

  // 5) scheduler
  const scheduler = createScheduler({ manager, logger: activeLogger, now: nowFn });

  // 5.5) presence：在线客户端登记与空闲自动停机（config.autoStop 关闭时为空操作）
  const presence = createPresence({
    enabled: Boolean(config.autoStop),
    dataDir: config.dataDir,
    logger: activeLogger,
    now: nowFn,
  });

  // 6) Express app
  const app = createApp({
    config,
    manager,
    scheduler,
    logger: activeLogger,
    version,
    distDir: config.distDir,
    presence,
    followsStore: storage,
  });

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    try {
      if (presence && typeof presence.stop === 'function') presence.stop();
    } catch {
      // 忽略停机清理异常
    }
    if (storage && typeof storage.close === 'function') storage.close();
  };

  return {
    app,
    manager,
    scheduler,
    presence,
    logger: activeLogger,
    storage,
    init: () => manager.init(),
    close,
  };
}
