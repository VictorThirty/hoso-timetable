/**
 * Express 应用装配（§4.3 / §6.4）：安全头 → Host 校验 → /api 路由 → 静态资源 → SPA 回退。
 *
 * - 无 CORS 中间件；OPTIONS 预检统一拒绝且不返回任何 Access-Control-Allow-* 头。
 * - POST /api/refresh：Content-Type application/json（415）→ Origin/Sec-Fetch-Site（403）→
 *   authRequired 时 Bearer（401）→ body 必须为空对象 {}（400）→ manager.refresh({trigger})。
 *   trigger 仅当 isCliTrigger 成立时为 'cli'，否则 'manual'。
 * - RefreshError 映射：cooldown→429（Retry-After 与 retryAfterSec 均钳制到 ≤10）、
 *   lock_busy→423、auth_failed→401、其余→502；未知异常→500 带新 runId，堆栈只进日志。
 * - GET /api/schedule 轻量调用 scheduler.check('request')（不 await、不阻塞），返回 manager 快照。
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import compression from 'compression';
import express from 'express';

import { isValidFollowMediaId, normalizeFollowBatchOps } from '../shared/follows.js';
import { verifyBearer } from './lib/auth.js';
import { ERROR_MESSAGES, RefreshError, toErrorObject } from './lib/errors.js';
import {
  createLocalSyncCors,
  isAllowedLocalSyncOrigin,
  isLocalSyncCorsEnabled,
} from './lib/local-cors.js';
import {
  isAllowedHost,
  isAllowedPostRequest,
  isApplicationJsonContentType,
  isCliTrigger,
  securityHeaders,
} from './lib/security.js';

const MAX_RETRY_AFTER_SEC = 10;

function safeLog(logger, level, event, fields) {
  if (!logger) return;
  try {
    const fn = logger[level];
    if (typeof fn === 'function') fn.call(logger, event, fields);
  } catch {
    // 日志失败不得影响响应
  }
}

function sendInternalError(res, logger, event = 'http.error') {
  const runId = randomUUID();
  safeLog(logger, 'error', event, {
    runId,
    code: 'internal_error',
    message: ERROR_MESSAGES.internal_error,
  });
  res.status(500).json({
    error: { code: 'internal_error', message: ERROR_MESSAGES.internal_error, runId },
  });
}

function clampRetryAfterSec(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 1;
  return Math.min(MAX_RETRY_AFTER_SEC, Math.max(1, Math.ceil(num)));
}

function handleRefreshError(res, error, logger) {
  const isRefresh = error instanceof RefreshError;
  const isDescriptor =
    !isRefresh &&
    error !== null &&
    typeof error === 'object' &&
    !(error instanceof Error) &&
    typeof error.code === 'string' &&
    Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, error.code);

  if (!isRefresh && !isDescriptor) {
    // 未知异常：不向调用方泄漏原始 message/stack
    sendInternalError(res, logger, 'http.error');
    return;
  }

  const code = error.code;
  if (code === 'cooldown') {
    const retryAfterSec = clampRetryAfterSec(error.retryAfterSec);
    res.setHeader('Retry-After', String(retryAfterSec));
    res.status(429).json(toErrorObject(error, { retryAfterSec }));
    return;
  }

  let status = 502;
  if (code === 'lock_busy') status = 423;
  else if (code === 'auth_failed') status = 401;

  // 非 429 一律不透传 retryAfterSec（避免上游无界 Retry-After 泄漏到错误体）
  const body = toErrorObject(error, { retryAfterSec: null });
  if (status >= 500) {
    safeLog(logger, 'error', 'http.error', {
      runId: body.error.runId ?? null,
      code: body.error.code,
      message: body.error.message,
    });
  }
  res.status(status).json(body);
}

export function createApp({
  config,
  manager,
  scheduler = null,
  logger = null,
  version = '0.0.0',
  distDir,
  presence = null,
  followsStore = null,
} = {}) {
  void version;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);

  const staticDir = typeof distDir === 'string' && distDir !== '' ? distDir : config?.distDir ?? '';
  const isDevApi = Boolean(config?.devApi);

  // 1) 安全响应头（所有响应，含错误）
  app.use((req, res, next) => {
    const headers = securityHeaders();
    for (const key of Object.keys(headers)) res.setHeader(key, headers[key]);
    next();
  });

  // 2) Host 白名单（所有请求，含静态与 API）→ 403 纯文本
  app.use((req, res, next) => {
    if (!isAllowedHost(req.headers.host, config)) {
      res.status(403).type('text/plain; charset=utf-8').send('禁止访问：Host 不在允许列表内。');
      return;
    }
    next();
  });

  // 本机追番同步受限 CORS（未启用或非覆盖路径时直接 next，行为与旧版一致）
  app.use(createLocalSyncCors({ config }));

  // 3) 拒绝其余预检请求，不返回任何 Access-Control-Allow-* 头
  app.use((req, res, next) => {
    if (req.method === 'OPTIONS') {
      res.status(403).type('text/plain; charset=utf-8').send('禁止跨站预检请求。');
      return;
    }
    next();
  });

  app.use(compression({ threshold: 1024 }));

  // ---------------------------------------------------------------------------
  // /api
  // ---------------------------------------------------------------------------

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.use('/api/presence', express.text({ type: 'text/plain', limit: '4kb' }));
  app.use('/api', express.json({ limit: '10kb', type: 'application/json', strict: true }));

  app.get('/api/schedule', (_req, res) => {
    if (scheduler && typeof scheduler.check === 'function') {
      try {
        const result = scheduler.check('request');
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch {
        safeLog(logger, 'warn', 'scheduler.check_failed', { message: '请求触发的调度检查失败。' });
      }
    }
    try {
      const snapshot = manager.getSnapshot();
      res.status(snapshot.status).json(snapshot.body);
    } catch (error) {
      safeLog(logger, 'error', 'http.error', {
        code: 'internal_error',
        message: '读取排期快照失败。',
      });
      sendInternalError(res, logger);
    }
  });

  app.get('/api/health', (_req, res) => {
    try {
      res.status(200).json(manager.getHealth());
    } catch (error) {
      sendInternalError(res, logger);
    }
  });

  app.post('/api/refresh', async (req, res) => {
    // Content-Type 媒体类型必须为 application/json
    const rawContentType = req.headers['content-type'];
    const mediaType =
      typeof rawContentType === 'string' ? rawContentType.split(';')[0].trim().toLowerCase() : '';
    if (mediaType !== 'application/json') {
      res.status(415).json({
        error: { code: 'invalid_request', message: '请求必须使用 application/json。', runId: null },
      });
      return;
    }

    // Origin 同 Host 或命中 allowedOrigins；Sec-Fetch-Site 仅 same-origin|none
    const origin = req.headers.origin;
    const secFetchSite = req.headers['sec-fetch-site'];
    if (!isAllowedPostRequest({ origin, secFetchSite, host: req.headers.host }, config)) {
      res.status(403).json({
        error: { code: 'forbidden', message: '请求来源不被允许。', runId: null },
      });
      return;
    }

    // authRequired 时校验 Bearer（口令绝不进日志）
    if (config?.authRequired && !verifyBearer(req.headers.authorization, config.adminToken)) {
      res.status(401).json({
        error: { code: 'auth_failed', message: ERROR_MESSAGES.auth_failed, runId: null },
      });
      return;
    }

    // body 必须为无额外键的空对象 {}
    const body = req.body;
    if (body === null || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length > 0) {
      res.status(400).json({
        error: { code: 'invalid_request', message: ERROR_MESSAGES.invalid_request, runId: null },
      });
      return;
    }

    const trigger = isCliTrigger({
      headers: req.headers,
      origin,
      secFetchSite,
      remoteAddress: req.socket?.remoteAddress,
    })
      ? 'cli'
      : 'manual';

    try {
      const payload = await manager.refresh({ trigger });
      res.status(200).json(payload);
    } catch (error) {
      handleRefreshError(res, error, logger);
    }
  });

  // 在线客户端登记（关闭网页自动停机）：GET 只读快照；POST 上报 {clientId, state}。
  // 同 /api/refresh 一样校验 Origin / Sec-Fetch-Site，跨站页面无法伪造心跳或离开。
  app.get('/api/presence', (_req, res) => {
    try {
      if (!presence || typeof presence.snapshot !== 'function') {
        res.status(200).json({ enabled: false, armed: false, clients: 0, graceMs: 0, idle: false, stopping: false });
        return;
      }
      res.status(200).json(presence.snapshot());
    } catch (error) {
      sendInternalError(res, logger);
    }
  });

  app.post('/api/presence', (req, res) => {
    const origin = req.headers.origin;
    const secFetchSite = req.headers['sec-fetch-site'];
    const crossAllowed = isLocalSyncCorsEnabled(config) && isAllowedLocalSyncOrigin(origin, req, config);
    if (!crossAllowed && !isAllowedPostRequest({ origin, secFetchSite, host: req.headers.host }, config)) {
      res.status(403).json({
        error: { code: 'forbidden', message: '请求来源不被允许。', runId: null },
      });
      return;
    }

    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        res.status(400).json({
          error: { code: 'invalid_request', message: ERROR_MESSAGES.invalid_request, runId: null },
        });
        return;
      }
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({
        error: { code: 'invalid_request', message: '请求体必须是 JSON 对象。', runId: null },
      });
      return;
    }
    const { clientId, state } = body;
    const normalizedState =
      state === undefined || state === null ? 'alive' : typeof state === 'string' ? state.trim().toLowerCase() : '';
    if (typeof clientId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(clientId)) {
      res.status(400).json({
        error: { code: 'invalid_request', message: 'clientId 必须是 1–64 位字母、数字、下划线或连字符。', runId: null },
      });
      return;
    }
    if (normalizedState !== 'alive' && normalizedState !== 'hidden' && normalizedState !== 'leave') {
      res.status(400).json({
        error: { code: 'invalid_request', message: 'state 只能是 alive、hidden 或 leave。', runId: null },
      });
      return;
    }

    try {
      const accepted = Boolean(presence && typeof presence.touch === 'function' && presence.touch(clientId, normalizedState));
      const snap = presence && typeof presence.snapshot === 'function' ? presence.snapshot() : null;
      res.status(200).json({
        ok: true,
        accepted,
        enabled: Boolean(snap && snap.enabled),
        clients: snap && Number.isInteger(snap.clients) ? snap.clients : 0,
      });
    } catch (error) {
      sendInternalError(res, logger);
    }
  });

  // 追番同步 API：跨源写需 local-cors 放行 + X-Hoso-Local-Client: 1，拒绝导航/非空目标。
  app.use('/api/follows', (req, res, next) => {
    if (!followsStore) {
      res.status(503).json({
        error: { code: 'cache_io', message: '追番存储暂不可用。', runId: null },
      });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.origin;
      const hasOrigin = typeof origin === 'string' && origin.trim() !== '';
      if (hasOrigin) {
        const crossAllowed =
          isLocalSyncCorsEnabled(config) && isAllowedLocalSyncOrigin(origin, req, config);
        if (
          !crossAllowed &&
          !isAllowedPostRequest(
            { origin, secFetchSite: req.headers['sec-fetch-site'], host: req.headers.host },
            config,
          )
        ) {
          res.status(403).json({
            error: { code: 'forbidden', message: '请求来源不被允许。', runId: null },
          });
          return;
        }
        if (req.headers['x-hoso-local-client'] !== '1') {
          res.status(403).json({
            error: { code: 'forbidden', message: '缺少本机同步请求头。', runId: null },
          });
          return;
        }
        const fetchMode = req.headers['sec-fetch-mode'];
        if (typeof fetchMode === 'string' && fetchMode.trim().toLowerCase() === 'navigate') {
          res.status(403).json({
            error: { code: 'forbidden', message: '请求来源不被允许。', runId: null },
          });
          return;
        }
        const fetchDest = req.headers['sec-fetch-dest'];
        if (fetchDest !== undefined && String(fetchDest).trim().toLowerCase() !== 'empty') {
          res.status(403).json({
            error: { code: 'forbidden', message: '请求来源不被允许。', runId: null },
          });
          return;
        }
      }
    }
    next();
  });

  function handleFollowsStoreError(res, error) {
    safeLog(logger, 'error', 'follows.error', {
      code: 'cache_io',
      message: '追番存储读写失败。',
    });
    res.status(503).json({
      error: { code: 'cache_io', message: '追番存储暂不可用。', runId: null },
    });
  }

  function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function parseFollowMediaParam(raw) {
    if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) return null;
    const mediaId = Number(raw);
    return isValidFollowMediaId(mediaId) ? mediaId : null;
  }

  app.get('/api/follows', async (_req, res) => {
    try {
      res.status(200).json(await followsStore.listFollows());
    } catch (error) {
      handleFollowsStoreError(res, error);
    }
  });

  app.put('/api/follows/:mediaId', async (req, res) => {
    if (!isApplicationJsonContentType(req.headers['content-type'])) {
      res.status(415).json({
        error: { code: 'invalid_request', message: '请求必须使用 application/json。', runId: null },
      });
      return;
    }
    const mediaId = parseFollowMediaParam(req.params.mediaId);
    if (mediaId === null) {
      res.status(400).json({
        error: { code: 'invalid_request', message: 'mediaId 必须是正整数。', runId: null },
      });
      return;
    }
    if (!isPlainObject(req.body) || typeof req.body.followed !== 'boolean') {
      res.status(400).json({
        error: { code: 'invalid_request', message: 'followed 必须是布尔值。', runId: null },
      });
      return;
    }
    try {
      res.status(200).json(await followsStore.setFollow(mediaId, req.body.followed));
    } catch (error) {
      handleFollowsStoreError(res, error);
    }
  });

  app.delete('/api/follows/:mediaId', async (req, res) => {
    const mediaId = parseFollowMediaParam(req.params.mediaId);
    if (mediaId === null) {
      res.status(400).json({
        error: { code: 'invalid_request', message: 'mediaId 必须是正整数。', runId: null },
      });
      return;
    }
    try {
      res.status(200).json(await followsStore.setFollow(mediaId, false));
    } catch (error) {
      handleFollowsStoreError(res, error);
    }
  });

  app.post('/api/follows/import', async (req, res) => {
    if (!isApplicationJsonContentType(req.headers['content-type'])) {
      res.status(415).json({
        error: { code: 'invalid_request', message: '请求必须使用 application/json。', runId: null },
      });
      return;
    }
    const body = req.body;
    if (
      !isPlainObject(body) ||
      !Array.isArray(body.mediaIds) ||
      body.mediaIds.length > 500 ||
      !body.mediaIds.every(isValidFollowMediaId)
    ) {
      res.status(400).json({
        error: { code: 'invalid_request', message: 'mediaIds 必须是至多 500 个正整数。', runId: null },
      });
      return;
    }
    try {
      res.status(200).json(await followsStore.importFollows(body.mediaIds));
    } catch (error) {
      handleFollowsStoreError(res, error);
    }
  });

  app.post('/api/follows/sync', async (req, res) => {
    if (!isApplicationJsonContentType(req.headers['content-type'])) {
      res.status(415).json({
        error: { code: 'invalid_request', message: '请求必须使用 application/json。', runId: null },
      });
      return;
    }
    const ops = isPlainObject(req.body) ? normalizeFollowBatchOps(req.body.ops, 100) : null;
    if (ops === null) {
      res.status(400).json({
        error: { code: 'invalid_request', message: 'ops 必须是 1–100 个合法的追番赋值操作。', runId: null },
      });
      return;
    }
    try {
      res.status(200).json(await followsStore.applyFollowOps(ops));
    } catch (error) {
      handleFollowsStoreError(res, error);
    }
  });

  // 未知 /api/* 一律 404 JSON，绝不回退 index.html
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: { code: 'not_found', message: ERROR_MESSAGES.not_found, runId: null },
    });
  });

  // ---------------------------------------------------------------------------
  // 静态资源与 SPA
  // ---------------------------------------------------------------------------

  if (staticDir) {
    app.use(
      express.static(staticDir, {
        index: false,
        redirect: false,
        setHeaders(res, filePath) {
          const rel = path.relative(staticDir, filePath).split(path.sep).join('/');
          if (rel.startsWith('assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (rel === 'index.html' || rel === 'theme-init.js') {
            res.setHeader('Cache-Control', 'no-cache');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=300');
          }
        },
      }),
    );
  }

  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    if (req.path.startsWith('/api')) {
      next();
      return;
    }
    if (req.path.startsWith('/assets/')) {
      res.status(404).type('text/plain; charset=utf-8').send('资源不存在。');
      return;
    }

    const indexPath = staticDir ? path.join(staticDir, 'index.html') : '';
    let hasIndex = false;
    if (indexPath) {
      try {
        hasIndex = fs.statSync(indexPath).isFile();
      } catch {
        hasIndex = false;
      }
    }
    if (!hasIndex) {
      if (isDevApi) {
        res
          .status(404)
          .type('text/plain; charset=utf-8')
          .send('开发模式下前端由 Vite 提供（http://localhost:5173）。');
        return;
      }
      res.status(503).type('text/plain; charset=utf-8').send('请先运行 npm run build 构建前端。');
      return;
    }

    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.resolve(indexPath), (error) => {
      if (error) next(error);
    });
  });

  // 兜底 404（非 GET/HEAD 的非 API 路径等）
  app.use((req, res) => {
    if (req.path.startsWith('/api')) {
      res.status(404).json({
        error: { code: 'not_found', message: ERROR_MESSAGES.not_found, runId: null },
      });
      return;
    }
    res.status(404).type('text/plain; charset=utf-8').send('请求的资源不存在。');
  });

  // 统一错误处理：body 解析错误 → 400 JSON；其余 → 500 JSON（堆栈只进日志）
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const type = err && typeof err.type === 'string' ? err.type : '';
    if (type === 'entity.too.large') {
      res.status(413).json({
        error: { code: 'invalid_request', message: '请求体过大。', runId: null },
      });
      return;
    }
    if (
      type === 'entity.parse.failed' ||
      type === 'charset.unsupported' ||
      type === 'encoding.unsupported' ||
      (err && typeof err.status === 'number' && err.status >= 400 && err.status < 500)
    ) {
      res.status(400).json({
        error: { code: 'invalid_request', message: ERROR_MESSAGES.invalid_request, runId: null },
      });
      return;
    }
    safeLog(logger, 'error', 'http.error', {
      code: 'internal_error',
      message: '请求处理失败。',
    });
    sendInternalError(res, logger);
  });

  return app;
}
