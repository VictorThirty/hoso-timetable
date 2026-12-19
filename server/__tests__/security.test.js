/**
 * server/lib/security.js、server/lib/auth.js 与 app.js 安全边界的离线测试：
 * Host 白名单 403 文本、无 CORS、OPTIONS 无允许头；POST 媒体类型/Origin/Sec-Fetch-Site；
 * isCliTrigger 仅本机 CLI；authRequired Bearer 401/200 且日志不泄露 token；
 * --dev-api 仅对 dev 配置放行 localhost:8788/127.0.0.1:8788 与 5173 Origin。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { verifyBearer } from '../lib/auth.js';
import { isAllowedHost, isAllowedPostRequest, isCliTrigger, securityHeaders } from '../lib/security.js';

function request(port, { method = 'GET', path: reqPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function createFakeManager() {
  const state = {
    refreshCalls: [],
    refreshImpl: null,
    health: { app: 'hoso-timetable', version: '0.1.0' },
  };
  return {
    state,
    async refresh(args) {
      state.refreshCalls.push(args);
      if (typeof state.refreshImpl === 'function') return state.refreshImpl(args);
      return { meta: { weekStartDate: '2026-12-14' }, items: [], serverNow: '2026-12-19T11:00:00.000Z' };
    },
    getSnapshot() {
      return {
        status: 200,
        body: { meta: { weekStartDate: '2026-12-14' }, items: [], serverNow: '2026-12-19T11:00:00.000Z' },
      };
    },
    getHealth() {
      return state.health;
    },
    getCacheMeta: () => null,
    getStatus: () => ({}),
    isRefreshing: () => false,
    getLastLoadState: () => 'missing',
  };
}

function createFakeLogger() {
  const entries = [];
  const push = (level) => (event, fields) => {
    entries.push({ level, event, fields });
  };
  return { entries, info: push('info'), warn: push('warn'), error: push('error') };
}

async function startSecurityApp(t, { env = {}, argvExtra = [], configMutator } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hoso-security-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const config = loadConfig({ argv: ['--data-dir', dataDir, ...argvExtra], env, platform: 'win32' });
  if (typeof configMutator === 'function') configMutator(config);

  const manager = createFakeManager();
  const logger = createFakeLogger();
  const scheduler = { check: () => 'skipped-not-needed' };
  const app = createApp({ config, manager, scheduler, logger, version: '0.1.0', distDir: path.join(tmp, 'dist') });
  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(
    () =>
      new Promise((resolve) => {
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const port = server.address().port;
  // 动态测试端口补进真实配置产物的白名单（安全函数按请求读取 config.allowedHosts/allowedOrigins）
  config.allowedHosts.push(`127.0.0.1:${port}`, `localhost:${port}`);
  config.allowedOrigins.push(`http://127.0.0.1:${port}`, `http://localhost:${port}`);
  return { port, config, manager, logger, dataDir, tmp };
}

test('Host 白名单 403 文本；无 CORS/预检无允许头；devApi 额外 Host 生效', { timeout: 10000 }, async (t) => {
  const { port } = await startSecurityApp(t);

  // 坏 Host：API 与静态均为 403 纯文本
  const badApi = await request(port, { path: '/api/schedule', headers: { Host: 'evil.test:8787' } });
  assert.equal(badApi.status, 403);
  assert.match(badApi.headers['content-type'] ?? '', /^text\/plain/);
  assert.ok(badApi.text.length > 0);
  assert.equal(badApi.json, null);

  const badStatic = await request(port, { path: '/', headers: { Host: 'evil.test:8787' } });
  assert.equal(badStatic.status, 403);
  assert.match(badStatic.headers['content-type'] ?? '', /^text\/plain/);

  const badHealth = await request(port, { path: '/api/health', headers: { Host: '127.0.0.1:1' } });
  assert.equal(badHealth.status, 403);

  // 正常 Host 放行，且不带 CORS 允许头
  const good = await request(port, { path: '/api/schedule' });
  assert.equal(good.status, 200);
  assert.equal(good.headers['access-control-allow-origin'], undefined);
  assert.equal(good.headers['access-control-allow-credentials'], undefined);

  // 预检不返回允许响应 / 无 CORS 头
  const preflight = await request(port, {
    method: 'OPTIONS',
    path: '/api/refresh',
    headers: {
      Origin: 'http://evil.test',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  });
  assert.notEqual(preflight.status, 200);
  assert.notEqual(preflight.status, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], undefined);
  assert.equal(preflight.headers['access-control-allow-methods'], undefined);
  assert.equal(preflight.headers['access-control-allow-headers'], undefined);

  // devApi 额外 Host 生效（loadConfig 真实产物）
  const devConfig = loadConfig({ argv: ['--dev-api'], env: {}, platform: 'win32' });
  const prodConfig = loadConfig({ argv: [], env: {}, platform: 'win32' });
  assert.equal(isAllowedHost('localhost:8788', devConfig), true);
  assert.equal(isAllowedHost('127.0.0.1:8788', devConfig), true);
  assert.equal(devConfig.allowedHosts.includes('localhost:8788'), true);
  assert.equal(prodConfig.allowedHosts.includes('localhost:8788'), false);
  assert.equal(isAllowedHost('localhost:8788', prodConfig), false);
  assert.equal(isAllowedHost('localhost:8787', prodConfig), true);
});

test('POST：非 application/json 415；跨 Origin 403；Sec-Fetch-Site cross-site 403；无 Origin/Sec-Fetch-Site 的本机请求可进入', { timeout: 10000 }, async (t) => {
  const { port, manager } = await startSecurityApp(t);
  const post = (headers = {}, body = '{}') =>
    request(port, { method: 'POST', path: '/api/refresh', headers, body });

  // 非 application/json → 415
  const plain = await post({ 'Content-Type': 'text/plain' });
  assert.equal(plain.status, 415);
  assert.equal(plain.json.error.code, 'invalid_request');
  const missingCt = await post({});
  assert.equal(missingCt.status, 415);
  assert.equal(manager.state.refreshCalls.length, 0);

  // 带 charset 的 application/json 可通过
  const withCharset = await post({ 'Content-Type': 'application/json; charset=utf-8' });
  assert.equal(withCharset.status, 200);
  assert.equal(manager.state.refreshCalls.length, 1);

  // 跨 Origin → 403，不进入 manager
  const crossOrigin = await post({ 'Content-Type': 'application/json', Origin: 'http://evil.test' });
  assert.equal(crossOrigin.status, 403);
  assert.equal(crossOrigin.json.error.code, 'forbidden');
  const nullOrigin = await post({ 'Content-Type': 'application/json', Origin: 'null' });
  assert.equal(nullOrigin.status, 403);
  assert.equal(manager.state.refreshCalls.length, 1);

  // 同 Host Origin → 放行
  const sameOrigin = await post({ 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` });
  assert.equal(sameOrigin.status, 200);
  const localhostOrigin = await post({ 'Content-Type': 'application/json', Origin: `http://localhost:${port}` });
  assert.equal(localhostOrigin.status, 200);

  // Sec-Fetch-Site 只允许 same-origin / none
  const crossSite = await post({ 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' });
  assert.equal(crossSite.status, 403);
  const sameSite = await post({ 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-site' });
  assert.equal(sameSite.status, 403);
  const fetchSameOrigin = await post({ 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(fetchSameOrigin.status, 200);
  const fetchNone = await post({ 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'none' });
  assert.equal(fetchNone.status, 200);

  // 无 Origin / Sec-Fetch-Site 的本机请求可进入
  const before = manager.state.refreshCalls.length;
  const plainLocal = await post({ 'Content-Type': 'application/json' });
  assert.equal(plainLocal.status, 200);
  assert.equal(manager.state.refreshCalls.length, before + 1);

  // Body 必须为无额外键的空对象
  const extraKeys = await post({ 'Content-Type': 'application/json' }, '{"foo":1}');
  assert.equal(extraKeys.status, 400);
  assert.deepEqual(extraKeys.json, {
    error: { code: 'invalid_request', message: '请求体必须为空对象。', runId: null },
  });
  const arrayBody = await post({ 'Content-Type': 'application/json' }, '[]');
  assert.equal(arrayBody.status, 400);
  assert.equal(arrayBody.json.error.code, 'invalid_request');
  const malformed = await post({ 'Content-Type': 'application/json' }, '{');
  assert.equal(malformed.status, 400);
  assert.match(malformed.headers['content-type'] ?? '', /application\/json/);
  assert.equal(malformed.json.error.code, 'invalid_request');

  // devApi 允许 5173 Origin；生产配置拒绝
  const dev = await startSecurityApp(t, { argvExtra: ['--dev-api'] });
  const devPost = (headers) =>
    request(dev.port, { method: 'POST', path: '/api/refresh', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}' });
  const devAllowed = await devPost({ Origin: 'http://localhost:5173', 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(devAllowed.status, 200);
  const devAllowed2 = await devPost({ Origin: 'http://127.0.0.1:5173', 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(devAllowed2.status, 200);
  const devEvil = await devPost({ Origin: 'http://evil.test' });
  assert.equal(devEvil.status, 403);
  const prod5173 = await post({ 'Content-Type': 'application/json', Origin: 'http://localhost:5173' });
  assert.equal(prod5173.status, 403);

  // isCliTrigger：仅 X-Hoso-Cli: 1 + 无 Origin + 无 Sec-Fetch-Site + loopback
  assert.equal(
    isCliTrigger({ headers: { 'x-hoso-cli': '1' }, origin: undefined, secFetchSite: undefined, remoteAddress: '127.0.0.1' }),
    true,
  );
  assert.equal(
    isCliTrigger({ headers: { 'X-Hoso-Cli': '1' }, remoteAddress: '::1' }),
    true,
  );
  assert.equal(
    isCliTrigger({ headers: { 'x-hoso-cli': '1' }, remoteAddress: '::ffff:127.0.0.1' }),
    true,
  );
  assert.equal(
    isCliTrigger({ headers: { 'x-hoso-cli': '1' }, remoteAddress: '192.168.1.20' }),
    false,
  );
  assert.equal(
    isCliTrigger({ headers: { 'x-hoso-cli': '1' }, origin: 'http://127.0.0.1:8787', remoteAddress: '127.0.0.1' }),
    false,
  );
  assert.equal(
    isCliTrigger({ headers: { 'x-hoso-cli': '1' }, secFetchSite: 'same-origin', remoteAddress: '127.0.0.1' }),
    false,
  );
  assert.equal(
    isCliTrigger({ headers: { 'x-hoso-cli': 'true' }, remoteAddress: '127.0.0.1' }),
    false,
  );
  assert.equal(
    isCliTrigger({ headers: {}, remoteAddress: '127.0.0.1' }),
    false,
  );
});

test('authRequired：缺/错 Bearer 401，正确 200；日志异常不泄露 token', { timeout: 10000 }, async (t) => {
  const TOKEN = 'secret-token-value-9f8e7d';
  const { port, manager, logger, config } = await startSecurityApp(t, { env: { HOSO_ADMIN_TOKEN: TOKEN } });
  assert.equal(config.authRequired, true);
  assert.equal(config.adminToken, TOKEN);

  const post = (headers = {}) =>
    request(port, {
      method: 'POST',
      path: '/api/refresh',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: '{}',
    });

  const missing = await post();
  assert.equal(missing.status, 401);
  assert.deepEqual(missing.json, {
    error: { code: 'auth_failed', message: '管理口令不正确。', runId: null },
  });
  const wrong = await post({ Authorization: 'Bearer wrong-token' });
  assert.equal(wrong.status, 401);
  const basic = await post({ Authorization: `Basic ${TOKEN}` });
  assert.equal(basic.status, 401);
  const emptyBearer = await post({ Authorization: 'Bearer ' });
  assert.equal(emptyBearer.status, 401);
  assert.equal(manager.state.refreshCalls.length, 0);

  const ok = await post({ Authorization: `Bearer ${TOKEN}` });
  assert.equal(ok.status, 200);
  assert.equal(manager.state.refreshCalls.length, 1);

  // GET 不需要口令（meta.authRequired 由 manager 暴露）
  const schedule = await request(port, { path: '/api/schedule' });
  assert.equal(schedule.status, 200);

  // 客户端错误与日志都不泄漏 token
  for (const res of [missing, wrong, basic, emptyBearer, ok, schedule]) {
    assert.ok(!res.text.includes(TOKEN));
  }
  assert.ok(!JSON.stringify(logger.entries).includes(TOKEN));
  assert.ok(!JSON.stringify(logger.entries).includes('wrong-token'));

  // verifyBearer 常量时间比较实现（双方 SHA-256 后 timingSafeEqual）
  assert.equal(verifyBearer(`Bearer ${TOKEN}`, TOKEN), true);
  assert.equal(verifyBearer(`bearer ${TOKEN}`, TOKEN), true);
  assert.equal(verifyBearer(`Bearer ${TOKEN}x`, TOKEN), false);
  assert.equal(verifyBearer(`Bearer ${TOKEN.slice(0, -1)}`, TOKEN), false);
  assert.equal(verifyBearer('Bearer ', TOKEN), false);
  assert.equal(verifyBearer(undefined, TOKEN), false);
  assert.equal(verifyBearer(`Bearer ${TOKEN}`, ''), false);
  assert.equal(verifyBearer(`Bearer anything`, ''), false);
  assert.equal(verifyBearer('RawToken', 'RawToken'), false);
  assert.equal(verifyBearer(null, TOKEN), false);

  // securityHeaders 常量
  const headers = securityHeaders();
  assert.equal(
    headers['Content-Security-Policy'],
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.anilist.co; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  );
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(headers['Referrer-Policy'], 'no-referrer');
  assert.equal(headers['X-Frame-Options'], 'DENY');
  assert.equal(headers['Permissions-Policy'], 'camera=(), microphone=(), geolocation=()');
});

test('---dev-api 只允许 localhost:8788/127.0.0.1:8788 代理 Host 与 5173 Origin，生产配置不含例外', () => {
  const devConfig = loadConfig({ argv: ['--dev-api', '--port', '8788'], env: {}, platform: 'win32' });
  const prodConfig = loadConfig({ argv: ['--port', '8787'], env: {}, platform: 'win32' });
  const prodOtherPort = loadConfig({ argv: ['--port', '9000'], env: {}, platform: 'win32' });

  // dev 配置：两个 8788 代理 Host + 5173 两个 Origin
  assert.equal(isAllowedHost('localhost:8788', devConfig), true);
  assert.equal(isAllowedHost('127.0.0.1:8788', devConfig), true);
  assert.equal(isAllowedHost('[::1]:8788', devConfig), true);
  assert.equal(isAllowedHost('evil.test:8788', devConfig), false);

  // 生产配置不含例外
  assert.equal(isAllowedHost('localhost:8788', prodConfig), false);
  assert.equal(isAllowedHost('127.0.0.1:8788', prodConfig), false);
  assert.equal(isAllowedHost('localhost:8788', prodOtherPort), false);
  assert.equal(isAllowedHost('localhost:8787', prodConfig), true);
  assert.equal(isAllowedHost('[::1]:8787', prodConfig), true);
  assert.equal(isAllowedHost(undefined, prodConfig), false);
  assert.equal(isAllowedHost('', prodConfig), false);
  assert.equal(isAllowedHost('LOCALHOST:8787', prodConfig), true);

  assert.ok(!prodConfig.allowedOrigins.includes('http://localhost:5173'));
  assert.ok(!prodConfig.allowedOrigins.includes('http://127.0.0.1:5173'));
  assert.ok(devConfig.allowedOrigins.includes('http://localhost:5173'));
  assert.ok(devConfig.allowedOrigins.includes('http://127.0.0.1:5173'));

  // dev 代理：Host 为 8788 代理改写值，Origin 为 5173 前端，Sec-Fetch-Site 为浏览器 same-origin
  assert.equal(
    isAllowedPostRequest(
      { origin: 'http://localhost:5173', secFetchSite: 'same-origin', host: 'localhost:8788' },
      devConfig,
    ),
    true,
  );
  assert.equal(
    isAllowedPostRequest(
      { origin: 'http://127.0.0.1:5173', secFetchSite: 'same-origin', host: '127.0.0.1:8788' },
      devConfig,
    ),
    true,
  );
  assert.equal(
    isAllowedPostRequest({ origin: 'http://evil.test', host: 'localhost:8788' }, devConfig),
    false,
  );
  // 生产配置：5173 Origin 一律拒绝，即使 Host 是 localhost:8788 也不行（Host 本身已不允许）
  assert.equal(
    isAllowedPostRequest(
      { origin: 'http://localhost:5173', secFetchSite: 'same-origin', host: 'localhost:8788' },
      prodConfig,
    ),
    false,
  );
  assert.equal(
    isAllowedPostRequest(
      { origin: 'http://localhost:5173', secFetchSite: 'same-origin', host: 'localhost:8787' },
      prodConfig,
    ),
    false,
  );
  // 生产同源 Origin 放行
  assert.equal(
    isAllowedPostRequest(
      { origin: 'http://localhost:8787', secFetchSite: 'same-origin', host: 'localhost:8787' },
      prodConfig,
    ),
    true,
  );
  assert.equal(
    isAllowedPostRequest({ origin: 'http://127.0.0.1:8787', host: '127.0.0.1:8787' }, prodConfig),
    true,
  );
  assert.equal(isAllowedPostRequest({ secFetchSite: 'cross-site', host: 'localhost:8787' }, prodConfig), false);
  assert.equal(isAllowedPostRequest({ secFetchSite: 'same-site', host: 'localhost:8787' }, prodConfig), false);
  assert.equal(isAllowedPostRequest({ secFetchSite: 'none', host: 'localhost:8787' }, prodConfig), true);
  assert.equal(isAllowedPostRequest({ host: 'localhost:8787' }, prodConfig), true);
  assert.equal(isAllowedPostRequest({ origin: 'not a url', host: 'localhost:8787' }, prodConfig), false);
});
