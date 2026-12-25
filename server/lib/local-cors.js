/**
 * 本机追番同步专用的受限 CORS 白名单与中间件。
 *
 * - 仅在 config.localSyncCorsEnabled === true 且 host 为回环时启用（显式双保险）。
 * - 只允许固定三个来源、同源 http Origin 与（启用时的）Origin: null；绝不返回 `*`，
 *   绝不返回 Access-Control-Allow-Credentials。
 * - 只覆盖 /api/schedule、/api/health、/api/follows*、/api/presence；其余路径（如
 *   /api/refresh）一律放行给后续全局 OPTIONS 403 / 原安全逻辑处理。
 */

import { isLoopbackHost } from '../config.js';

export const LOCAL_SYNC_ALLOWED_ORIGINS = Object.freeze([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'https://victorthirty.github.io',
]);

const ALLOWED_PREFLIGHT_HEADERS = new Set(['content-type', 'x-hoso-local-client', 'accept']);

const COVERED_METHODS = {
  schedule: ['GET'],
  health: ['GET'],
  follows: ['GET', 'POST', 'PUT', 'DELETE'],
  presence: ['GET', 'POST'],
};

export function isLocalSyncCorsEnabled(config) {
  if (!config || typeof config !== 'object') return false;
  if (config.localSyncCorsEnabled !== true) return false;
  if (config.host !== undefined && config.host !== null && !isLoopbackHost(config.host)) return false;
  return true;
}

export function isAllowedLocalSyncOrigin(origin, req, config) {
  if (typeof origin !== 'string' || origin.trim() === '') return false;
  const value = origin.trim();
  if (value === 'null') return isLocalSyncCorsEnabled(config);
  if (LOCAL_SYNC_ALLOWED_ORIGINS.includes(value)) return true;
  try {
    const url = new URL(value);
    const reqHost = typeof req?.headers?.host === 'string' ? req.headers.host.trim().toLowerCase() : '';
    return url.protocol === 'http:' && reqHost !== '' && url.host.toLowerCase() === reqHost;
  } catch {
    return false;
  }
}

export function isFollowsApiPath(p) {
  return typeof p === 'string' && (p === '/api/follows' || p.startsWith('/api/follows/'));
}

function coveredKind(p) {
  if (p === '/api/schedule') return 'schedule';
  if (p === '/api/health') return 'health';
  if (isFollowsApiPath(p)) return 'follows';
  if (p === '/api/presence') return 'presence';
  return null;
}

function sendForbidden(res, message = '请求来源不被允许。') {
  res.status(403).json({ error: { code: 'forbidden', message, runId: null } });
}

export function createLocalSyncCors({ config } = {}) {
  return (req, res, next) => {
    if (!isLocalSyncCorsEnabled(config)) {
      next();
      return;
    }
    const pathOnly = typeof req.path === 'string' ? req.path : String(req.url || '').split('?')[0];
    const kind = coveredKind(pathOnly);
    if (!kind) {
      next();
      return;
    }

    const originHeader = req.headers.origin;
    const hasOrigin = typeof originHeader === 'string' && originHeader.trim() !== '';
    const allowedOrigin = hasOrigin && isAllowedLocalSyncOrigin(originHeader, req, config);

    if (hasOrigin && !allowedOrigin) {
      sendForbidden(res);
      return;
    }

    if (req.method === 'OPTIONS') {
      if (!allowedOrigin) {
        // 无 Origin 的 OPTIONS 落入原全局 403
        next();
        return;
      }

      const acrm = req.headers['access-control-request-method'];
      if (acrm !== undefined && acrm !== null && String(acrm).trim() !== '') {
        const method = String(acrm).trim().toUpperCase();
        if (!COVERED_METHODS[kind].includes(method)) {
          sendForbidden(res, '预检方法不被允许。');
          return;
        }
      }

      const acrh = req.headers['access-control-request-headers'];
      if (acrh !== undefined && acrh !== null && String(acrh).trim() !== '') {
        const names = String(acrh)
          .split(',')
          .map((name) => name.trim().toLowerCase())
          .filter(Boolean);
        if (names.some((name) => !ALLOWED_PREFLIGHT_HEADERS.has(name))) {
          sendForbidden(res, '预检请求头不被允许。');
          return;
        }
      }

      const allowMethods =
        kind === 'schedule' || kind === 'health'
          ? 'GET, OPTIONS'
          : kind === 'presence'
            ? 'GET, POST, OPTIONS'
            : 'GET, POST, PUT, DELETE, OPTIONS';

      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Access-Control-Allow-Methods', allowMethods);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Hoso-Local-Client');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Access-Control-Max-Age', '120');
      res.vary('Origin');
      res.vary('Access-Control-Request-Method');
      res.vary('Access-Control-Request-Headers');
      res.status(204).send();
      return;
    }

    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.vary('Origin');
    }
    next();
  };
}
