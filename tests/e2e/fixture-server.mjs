/**
 * E2E 夹具静态服务器（仅测试用，离线）：
 * - 只把构建后的 dist/ 静态服务到 127.0.0.1:4173（Playwright webServer 直接使用，不经生产服务）；
 * - `/` 回 index.html；`/assets/*` immutable；`/theme-init.js` no-cache；
 * - `/api/health` 返回固定 `{app:'hoso-timetable'}` 供 Playwright 探测；
 * - 不实现任何产品 API（其余 /api/* 一律 404 JSON）。
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = '127.0.0.1';
const PORT = Number(process.env.E2E_FIXTURE_PORT || 4173);
const DIST_DIR = path.resolve(fileURLToPath(new URL('../../dist/', import.meta.url)));
const INDEX_FILE = path.join(DIST_DIR, 'index.html');

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function contentTypeFor(filePath) {
  return CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

function sendText(res, status, text) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(text);
}

/** 把 URL 路径映射到 dist 内文件；越界或含空字节返回 null。 */
function resolveDistPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const relative = decoded.replace(/^\/+/, '');
  const resolved = path.resolve(DIST_DIR, relative);
  if (resolved !== DIST_DIR && !resolved.startsWith(DIST_DIR + path.sep)) return null;
  return resolved;
}

function serveFile(req, res, filePath, cacheControl) {
  let stat = null;
  try {
    stat = fs.statSync(filePath);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isFile()) return false;

  res.writeHead(200, {
    'Content-Type': contentTypeFor(filePath),
    'Content-Length': stat.size,
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
  return true;
}

function serveIndex(req, res) {
  if (!serveFile(req, res, INDEX_FILE, 'no-cache')) {
    sendText(res, 503, '请先运行 npm run build 构建前端。');
  }
}

const server = http.createServer((req, res) => {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    sendJson(res, 405, {
      error: { code: 'method_not_allowed', message: '夹具服务器只支持 GET/HEAD。', runId: null },
    });
    return;
  }

  let pathname = '/';
  try {
    pathname = new URL(req.url ?? '/', `http://${HOST}:${PORT}`).pathname;
  } catch {
    sendText(res, 400, '请求地址无效。');
    return;
  }

  if (pathname === '/api/health') {
    sendJson(res, 200, { app: 'hoso-timetable' });
    return;
  }
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    sendJson(res, 404, {
      error: { code: 'not_found', message: '夹具服务器不提供该接口。', runId: null },
    });
    return;
  }

  if (pathname === '/' || pathname === '/index.html') {
    serveIndex(req, res);
    return;
  }

  if (pathname === '/theme-init.js') {
    const themeFile = path.join(DIST_DIR, 'theme-init.js');
    if (!serveFile(req, res, themeFile, 'no-cache')) sendText(res, 404, '资源不存在。');
    return;
  }

  if (pathname.startsWith('/assets/')) {
    const assetPath = resolveDistPath(pathname);
    if (assetPath && serveFile(req, res, assetPath, 'public, max-age=31536000, immutable')) return;
    sendText(res, 404, '资源不存在。');
    return;
  }

  const filePath = resolveDistPath(pathname);
  if (filePath && serveFile(req, res, filePath, 'public, max-age=300')) return;

  // 带扩展名的缺失文件直接 404；其余路径按 SPA 回退到 index.html
  if (path.posix.extname(pathname) !== '') {
    sendText(res, 404, '资源不存在。');
    return;
  }
  serveIndex(req, res);
});

server.on('error', (error) => {
  console.error(`[e2e-fixture-server] 启动失败：${error.message}`);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`[e2e-fixture-server] 静态服务 http://${HOST}:${PORT} -> ${DIST_DIR}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
