/**
 * bangumi-data 提供者（可降级依赖）：中文名/链接数据。
 *
 * - 版本由 lockfile 钉住；远端固定 `https://cdn.jsdelivr.net/npm/bangumi-data@<version>/dist/data.json`。
 * - 缓存：`<dataDir>/cache/bangumi-data-<version>.json` + `bangumi-data.meta.json`（etag/fetchedAt/version）。
 *   未满 24h 且有效直接用；过期带 If-None-Match 条件请求，304 续期、200 校验后替换。
 * - 独立子预算 min(20s, 父预算剩余)；响应上限 12 MB。
 * - 任何失败依次回退 远端旧缓存 → 本地快照 → none；load 永不抛致命错误。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { atomicWriteFile } from '../lib/atomic-file.js';
import { createRefreshBudget } from '../lib/fetch-json.js';

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const SUB_BUDGET_LIMIT_MS = 20_000;
const MAX_BYTES = 12 * 1024 * 1024;
const DEFAULT_BUNDLED_PATH = fileURLToPath(
  new URL('../../node_modules/bangumi-data/dist/data.json', import.meta.url),
);
const REMOTE_URL_TEMPLATE = (version) =>
  `https://cdn.jsdelivr.net/npm/bangumi-data@${version}/dist/data.json`;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function headerGet(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  if (typeof headers === 'object') {
    const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? headers[key] : null;
  }
  return null;
}

/**
 * 读取已安装的 bangumi-data 版本：优先 cwd 下 node_modules，回退到本仓库依赖。
 */
export function readBangumiVersion(cwd = process.cwd()) {
  const candidates = [];
  if (typeof cwd === 'string' && cwd.trim() !== '') {
    candidates.push(path.join(cwd, 'node_modules', 'bangumi-data', 'package.json'));
  }
  candidates.push(
    fileURLToPath(new URL('../../node_modules/bangumi-data/package.json', import.meta.url)),
  );
  for (const candidate of candidates) {
    try {
      const pkg = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      if (pkg && typeof pkg.version === 'string' && pkg.version.trim() !== '') {
        return pkg.version.trim();
      }
    } catch {
      // 尝试下一个候选
    }
  }
  return 'unknown';
}

/**
 * 校验 bangumi-data 顶层形状：对象且 items 为数组，每项有字符串 title 与数组 sites。
 */
export function validateBangumiPayload(payload) {
  if (!isPlainObject(payload) || !Array.isArray(payload.items)) return false;
  for (const item of payload.items) {
    if (!isPlainObject(item)) return false;
    if (typeof item.title !== 'string') return false;
    if (!Array.isArray(item.sites)) return false;
  }
  return true;
}

export function createBangumiDataProvider({
  fetchJson,
  dataDir,
  version,
  bundledPath = DEFAULT_BUNDLED_PATH,
  now = Date.now,
  fsImpl = fs.promises,
} = {}) {
  const nowFn = typeof now === 'function' ? now : () => Number(now);
  let resolvedVersion = version;
  if (resolvedVersion === undefined || resolvedVersion === null || resolvedVersion === '') {
    try {
      resolvedVersion = readBangumiVersion();
    } catch {
      resolvedVersion = null;
    }
  }
  const versionString =
    typeof resolvedVersion === 'string' && resolvedVersion.trim() !== ''
      ? resolvedVersion.trim()
      : null;

  const cacheDir = typeof dataDir === 'string' && dataDir !== '' ? path.join(dataDir, 'cache') : null;
  const cachePath =
    cacheDir && versionString ? path.join(cacheDir, `bangumi-data-${versionString}.json`) : null;
  const metaPath = cacheDir ? path.join(cacheDir, 'bangumi-data.meta.json') : null;

  async function readJsonFile(filePath) {
    if (!filePath) return null;
    try {
      const text = await fsImpl.readFile(filePath, 'utf8');
      return JSON.parse(typeof text === 'string' ? text : String(text));
    } catch {
      return null;
    }
  }

  async function readBundled() {
    if (typeof bundledPath !== 'string' || bundledPath === '') return null;
    const payload = await readJsonFile(bundledPath);
    return validateBangumiPayload(payload) ? payload : null;
  }

  async function writeCache(payload, etag, fetchedAtIso) {
    if (!cachePath || !metaPath) return;
    try {
      await atomicWriteFile(cachePath, JSON.stringify(payload), { fsImpl });
      await atomicWriteFile(
        metaPath,
        JSON.stringify({
          etag: typeof etag === 'string' && etag !== '' ? etag : null,
          fetchedAt: fetchedAtIso,
          version: versionString,
        }),
        { fsImpl },
      );
    } catch {
      // 写入失败不致命：仍可使用内存 payload
    }
  }

  async function writeMeta(etag, fetchedAtIso) {
    if (!metaPath) return;
    try {
      await atomicWriteFile(
        metaPath,
        JSON.stringify({
          etag: typeof etag === 'string' && etag !== '' ? etag : null,
          fetchedAt: fetchedAtIso,
          version: versionString,
        }),
        { fsImpl },
      );
    } catch {
      // 续期写入失败不致命
    }
  }

  async function loadInternal({ budget } = {}) {
    const nowMs = nowFn();
    const fetchedAtIso = new Date(nowMs).toISOString();
    const fallbacks = { remote: false, cache: false, bundled: false };
    const makeResult = (payload, mode, fetchedAt) => ({
      payload,
      meta: {
        mode,
        version: versionString,
        fetchedAt,
        fallbacks: { ...fallbacks },
      },
    });

    // 读取现有缓存与元数据（损坏按不存在处理）
    const rawMeta = await readJsonFile(metaPath);
    const cachedMeta =
      isPlainObject(rawMeta) && rawMeta.version === versionString ? rawMeta : null;
    const rawCached = await readJsonFile(cachePath);
    const cachedPayload = validateBangumiPayload(rawCached) ? rawCached : null;

    // 未满 24h 且有效：直接命中，不发请求
    const metaFetchedAtMs =
      cachedMeta && typeof cachedMeta.fetchedAt === 'string'
        ? Date.parse(cachedMeta.fetchedAt)
        : Number.NaN;
    if (
      cachedPayload !== null &&
      Number.isFinite(metaFetchedAtMs) &&
      nowMs - metaFetchedAtMs < CACHE_TTL_MS
    ) {
      return makeResult(cachedPayload, 'cache', cachedMeta.fetchedAt);
    }

    // 尝试远端（独立子预算）
    let remoteFailed = false;
    if (typeof fetchJson === 'function' && versionString) {
      const parentRemaining =
        budget && typeof budget.remainingMs === 'function'
          ? budget.remainingMs()
          : SUB_BUDGET_LIMIT_MS;
      const subLimit = Math.max(
        0,
        Math.min(
          SUB_BUDGET_LIMIT_MS,
          Number.isFinite(parentRemaining) ? parentRemaining : SUB_BUDGET_LIMIT_MS,
        ),
      );
      if (subLimit > 0) {
        try {
          const headers = {};
          if (cachedMeta && typeof cachedMeta.etag === 'string' && cachedMeta.etag !== '') {
            headers['If-None-Match'] = cachedMeta.etag;
          }
          const subBudget = createRefreshBudget(subLimit, nowFn);
          const res = await fetchJson({
            url: REMOTE_URL_TEMPLATE(versionString),
            method: 'GET',
            headers,
            maxBytes: MAX_BYTES,
            budget: subBudget,
            allowNotModified: true,
          });

          if (res && res.status === 304) {
            if (cachedPayload !== null) {
              const etag =
                headerGet(res.headers, 'etag') ??
                (cachedMeta && typeof cachedMeta.etag === 'string' ? cachedMeta.etag : null);
              await writeMeta(etag, fetchedAtIso);
              return makeResult(cachedPayload, 'cache', fetchedAtIso);
            }
            remoteFailed = true;
          } else if (res && res.status === 200 && validateBangumiPayload(res.json)) {
            const etag = headerGet(res.headers, 'etag');
            await writeCache(res.json, etag, fetchedAtIso);
            return makeResult(res.json, 'cache', fetchedAtIso);
          } else {
            remoteFailed = true;
          }
        } catch {
          remoteFailed = true;
        }
      } else {
        remoteFailed = true;
      }
    } else {
      remoteFailed = true;
    }

    if (remoteFailed) fallbacks.remote = true;

    // 回退 1：远端旧缓存（即使过期）
    if (cachedPayload !== null) {
      fallbacks.cache = true;
      const fetchedAt =
        cachedMeta && typeof cachedMeta.fetchedAt === 'string' ? cachedMeta.fetchedAt : null;
      return makeResult(cachedPayload, 'cache', fetchedAt);
    }

    // 回退 2：本地快照
    const bundledPayload = await readBundled();
    if (bundledPayload !== null) {
      fallbacks.bundled = true;
      return makeResult(bundledPayload, 'bundled', null);
    }

    // 回退 3：不补充中文名
    return makeResult(null, 'none', null);
  }

  async function load(options = {}) {
    try {
      return await loadInternal(options);
    } catch {
      // 兜底：绝不向刷新抛致命错误
      try {
        const bundledPayload = await readBundled();
        if (bundledPayload !== null) {
          return {
            payload: bundledPayload,
            meta: {
              mode: 'bundled',
              version: versionString,
              fetchedAt: null,
              fallbacks: { remote: true, cache: false, bundled: true },
            },
          };
        }
      } catch {
        // 忽略
      }
      return {
        payload: null,
        meta: {
          mode: 'none',
          version: versionString,
          fetchedAt: null,
          fallbacks: { remote: true, cache: false, bundled: false },
        },
      };
    }
  }

  return { load };
}
