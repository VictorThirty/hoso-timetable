/**
 * server/app.js HTTP 集成测试（离线）：真实 Express 监听 127.0.0.1:0，临时 dist 与
 * 假 manager / scheduler 替身。
 *
 * 覆盖：GET /api/schedule 透传 200/202/503 且轻量触发 scheduler.check('request')；
 * POST /api/refresh 成功/失败/冷却 429+Retry-After/CLI trigger/锁冲突 423/未知错误 500；
 * 未知 /api 404 JSON 与非 /api SPA 回退、dist 缺失 503、devApi 404；
 * health 原样 200、静态缓存策略、gzip、安全响应头。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { ERROR_MESSAGES, RefreshError } from '../lib/errors.js';

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.anilist.co; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";

function request(port, { method = 'GET', path: reqPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          const encoding = res.headers['content-encoding'];
          let text = raw.toString('utf8');
          if (encoding === 'gzip') {
            try {
              text = zlib.gunzipSync(raw).toString('utf8');
            } catch {
              // 保留原始文本，让断言暴露问题
            }
          }
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, raw, text, json });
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
    snapshotQueue: [],
    health: { app: 'hoso-timetable', version: '0.1.0', ok: true },
  };
  return {
    state,
    async refresh(args) {
      state.refreshCalls.push(args);
      if (typeof state.refreshImpl === 'function') return state.refreshImpl(args);
      return { meta: { weekStartDate: '2026-12-14' }, items: [], serverNow: '2026-12-19T11:00:00.000Z' };
    },
    getSnapshot() {
      if (state.snapshotQueue.length > 0) return state.snapshotQueue.shift();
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

async function startServer(t, { manager, scheduler, logger = null, version = '0.1.0', configOverrides = {}, distDir: distOverride } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hoso-api-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dataDir = path.join(tmp, 'data');
  const dist = distOverride ?? path.join(tmp, 'dist');
  fs.mkdirSync(dataDir, { recursive: true });
  if (distOverride === undefined) fs.mkdirSync(dist, { recursive: true });

  const config = loadConfig({ argv: ['--data-dir', dataDir], env: {}, platform: 'win32' });
  Object.assign(config, configOverrides);

  const fakeManager = manager ?? createFakeManager();
  const fakeScheduler = scheduler ?? { checks: [], check(reason) { this.checks.push(reason); } };
  const app = createApp({ config, manager: fakeManager, scheduler: fakeScheduler, logger, version, distDir: dist });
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
  // 测试端口是动态的：把此端口的 Host/Origin 补进真实配置产物（安全函数每次请求读取 config）
  config.allowedHosts.push(`127.0.0.1:${port}`, `localhost:${port}`);
  config.allowedOrigins.push(`http://127.0.0.1:${port}`, `http://localhost:${port}`);
  return { port, server, config, manager: fakeManager, scheduler: fakeScheduler, dataDir, dist, tmp };
}

test('GET /api/schedule 透传 200/202/503 且触发轻量 scheduler.check("request")', { timeout: 8000 }, async (t) => {
  const manager = createFakeManager();
  const b200 = { meta: { weekStartDate: '2026-12-14', isStale: false }, items: [{ airingId: 1 }], serverNow: '2026-12-19T11:00:00.000Z' };
  const b202 = { status: 'preparing', message: '正在准备第一份数据，请稍候。', runId: 'run-1', serverNow: '2026-12-19T11:00:00.000Z' };
  const b503 = { error: { code: 'no_cache', message: ERROR_MESSAGES.no_cache, runId: null } };
  manager.state.snapshotQueue.push(
    { status: 200, body: b200 },
    { status: 202, body: b202 },
    { status: 503, body: b503 },
  );
  // 返回一个永不 resolve 的 Promise：若 app 等待 check 完成，请求将挂起并超时
  const pending = new Promise(() => {});
  const scheduler = {
    checks: [],
    check(reason) {
      this.checks.push(reason);
      return pending;
    },
  };
  const { port } = await startServer(t, { manager, scheduler });

  const startedAt = Date.now();
  const r200 = await request(port, { path: '/api/schedule' });
  const elapsed = Date.now() - startedAt;
  assert.equal(r200.status, 200);
  assert.deepEqual(r200.json, b200);
  assert.ok(elapsed < 2000, `响应不应等待 scheduler.check 完成（耗时 ${elapsed}ms）`);

  const r202 = await request(port, { path: '/api/schedule' });
  assert.equal(r202.status, 202);
  assert.deepEqual(r202.json, b202);

  const r503 = await request(port, { path: '/api/schedule' });
  assert.equal(r503.status, 503);
  assert.deepEqual(r503.json, b503);

  assert.equal(scheduler.checks.length, 3);
  assert.deepEqual(scheduler.checks, ['request', 'request', 'request']);
});

test('scheduler.check 抛错时 GET /api/schedule 仍返回快照', { timeout: 8000 }, async (t) => {
  const manager = createFakeManager();
  const scheduler = {
    check() {
      throw new Error('check boom');
    },
  };
  const { port } = await startServer(t, { manager, scheduler });
  const res = await request(port, { path: '/api/schedule' });
  assert.equal(res.status, 200);
  assert.equal(res.json.meta.weekStartDate, '2026-12-14');
});

test('POST /api/refresh 成功 200、失败 502、手动冷却 429+Retry-After、CLI trigger 绕开手动冷却、锁冲突 423、未知错误 500 带 runId', { timeout: 15000 }, async (t) => {
  const manager = createFakeManager();
  const { port } = await startServer(t, { manager });
  const post = (headers = {}, body = '{}') =>
    request(port, {
      method: 'POST',
      path: '/api/refresh',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
    });

  const okBody = { meta: { weekStartDate: '2026-12-14', manualCooldownSec: 10 }, items: [{ airingId: 1 }], serverNow: '2026-12-19T11:00:00.000Z' };

  // 成功 200
  manager.state.refreshImpl = async () => okBody;
  const rOk = await post();
  assert.equal(rOk.status, 200);
  assert.deepEqual(rOk.json, okBody);
  assert.equal(manager.state.refreshCalls.at(-1).trigger, 'manual');

  // 失败 502：错误对象 shape 且无堆栈
  manager.state.refreshImpl = async () => {
    throw new RefreshError('timeout', undefined, {
      runId: 'run-502',
      attemptedAt: '2026-12-19T11:00:00.000Z',
      cause: new Error('raw upstream detail'),
    });
  };
  const r502 = await post();
  assert.equal(r502.status, 502);
  assert.equal(r502.json.error.code, 'timeout');
  assert.equal(r502.json.error.message, ERROR_MESSAGES.timeout);
  assert.equal(r502.json.error.runId, 'run-502');
  assert.equal(r502.json.error.attemptedAt, '2026-12-19T11:00:00.000Z');
  assert.equal('stack' in r502.json.error, false);
  assert.equal(r502.json.error.retryAfterSec, undefined);
  assert.ok(!r502.text.includes('raw upstream detail'));

  // 手动冷却 429 + Retry-After + retryAfterSec
  manager.state.refreshImpl = async () => {
    throw new RefreshError('cooldown', undefined, { retryAfterSec: 7 });
  };
  const r429 = await post();
  assert.equal(r429.status, 429);
  assert.equal(r429.headers['retry-after'], '7');
  assert.equal(r429.json.error.code, 'cooldown');
  assert.equal(r429.json.error.message, ERROR_MESSAGES.cooldown);
  assert.equal(r429.json.error.retryAfterSec, 7);
  assert.equal(r429.json.error.runId, null);

  // Retry-After 上限钳制到 10 秒（不透传无界值）
  manager.state.refreshImpl = async () => {
    throw new RefreshError('cooldown', undefined, { retryAfterSec: 99 });
  };
  const rClamp = await post();
  assert.equal(rClamp.status, 429);
  assert.equal(rClamp.headers['retry-after'], '10');
  assert.equal(rClamp.json.error.retryAfterSec, 10);

  // 锁冲突 423
  manager.state.refreshImpl = async () => {
    throw new RefreshError('lock_busy', undefined, { runId: 'run-lock' });
  };
  const r423 = await post();
  assert.equal(r423.status, 423);
  assert.equal(r423.json.error.code, 'lock_busy');
  assert.equal(r423.json.error.runId, 'run-lock');

  // 认证失败 401
  manager.state.refreshImpl = async () => {
    throw new RefreshError('auth_failed');
  };
  const r401 = await post();
  assert.equal(r401.status, 401);
  assert.equal(r401.json.error.code, 'auth_failed');
  assert.equal(r401.json.error.message, '管理口令不正确。');

  // 未知错误 500 带 runId，不泄漏原始信息
  manager.state.refreshImpl = async () => {
    throw new Error('boom secret stack detail');
  };
  const r500 = await post();
  assert.equal(r500.status, 500);
  assert.equal(r500.json.error.code, 'internal_error');
  assert.equal(r500.json.error.message, ERROR_MESSAGES.internal_error);
  assert.equal(typeof r500.json.error.runId, 'string');
  assert.ok(r500.json.error.runId.length > 0, '500 应带非空 runId');
  assert.equal('stack' in r500.json.error, false);
  assert.ok(!r500.text.includes('boom'));
  assert.ok(!r500.text.includes('secret'));

  // CLI trigger 绕开手动冷却；浏览器带 Origin/Sec-Fetch-Site 即使带 X-Hoso-Cli 也回到 manual
  let manualUsed = false;
  manager.state.refreshCalls.length = 0;
  manager.state.refreshImpl = async ({ trigger }) => {
    if (trigger === 'manual') {
      if (manualUsed) throw new RefreshError('cooldown', undefined, { retryAfterSec: 10 });
      manualUsed = true;
      return okBody;
    }
    return okBody;
  };
  const m1 = await post();
  assert.equal(m1.status, 200);
  const m2 = await post();
  assert.equal(m2.status, 429);
  const cli = await post({ 'X-Hoso-Cli': '1' });
  assert.equal(cli.status, 200);
  const browserOrigin = await post({ 'X-Hoso-Cli': '1', Origin: `http://127.0.0.1:${port}` });
  assert.equal(browserOrigin.status, 429);
  const browserFetchSite = await post({ 'X-Hoso-Cli': '1', 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(browserFetchSite.status, 429);
  assert.deepEqual(
    manager.state.refreshCalls.map((call) => call.trigger),
    ['manual', 'manual', 'cli', 'manual', 'manual'],
  );
});

test('未知 /api/* 为 404 JSON；非 /api GET 回退 index；dist 缺失 503 中文说明', { timeout: 10000 }, async (t) => {
  const manager = createFakeManager();
  const { port, dist, tmp } = await startServer(t, { manager });
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><html><body>spa-index-marker</body></html>', 'utf8');

  // 未知 API：GET/POST 均 JSON 404，不回退 HTML
  const unknownGet = await request(port, { path: '/api/unknown' });
  assert.equal(unknownGet.status, 404);
  assert.match(unknownGet.headers['content-type'] ?? '', /application\/json/);
  assert.equal(unknownGet.json.error.code, 'not_found');
  assert.equal(unknownGet.json.error.runId, null);
  assert.ok(!unknownGet.text.includes('spa-index-marker'));

  const unknownPost = await request(port, {
    method: 'POST',
    path: '/api/unknown',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(unknownPost.status, 404);
  assert.match(unknownPost.headers['content-type'] ?? '', /application\/json/);
  assert.equal(unknownPost.json.error.code, 'not_found');

  // 非 /api GET 回退 index
  const root = await request(port, { path: '/' });
  assert.equal(root.status, 200);
  assert.ok(root.text.includes('spa-index-marker'));
  const spa = await request(port, { path: '/some/spa/route' });
  assert.equal(spa.status, 200);
  assert.ok(spa.text.includes('spa-index-marker'));

  // dist 缺失（非 devApi）→ 503 中文说明
  const missingDist = path.join(tmp, 'missing-dist');
  const appMissing = await startServer(t, { manager, distDir: missingDist });
  const rootMissing = await request(appMissing.port, { path: '/' });
  assert.equal(rootMissing.status, 503);
  assert.ok(rootMissing.text.includes('请先运行 npm run build 构建前端。'));
  const spaMissing = await request(appMissing.port, { path: '/week/2026-12-14' });
  assert.equal(spaMissing.status, 503);
  assert.ok(spaMissing.text.includes('请先运行 npm run build 构建前端。'));
  const apiStill = await request(appMissing.port, { path: '/api/schedule' });
  assert.equal(apiStill.status, 200);

  // devApi 下 dist 缺失的 SPA 路径返回 404
  const appDev = await startServer(t, { manager, configOverrides: { devApi: true }, distDir: missingDist });
  const devRoot = await request(appDev.port, { path: '/' });
  assert.equal(devRoot.status, 404);
  const devSpa = await request(appDev.port, { path: '/week/2026-12-14' });
  assert.equal(devSpa.status, 404);
});

test('health 原样 200；静态 assets 长缓存、index/theme-init no-cache、gzip 生效、CSP 等头齐全', { timeout: 10000 }, async (t) => {
  const manager = createFakeManager();
  const healthPayload = {
    app: 'hoso-timetable',
    version: '0.1.0',
    pid: 4321,
    cache: { state: 'ok', weekStartDate: '2026-12-14' },
    extra: [1, 2, 3],
  };
  manager.state.health = healthPayload;
  const { port, dist } = await startServer(t, { manager });

  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><html><body>hoso-shell</body></html>', 'utf8');
  fs.writeFileSync(path.join(dist, 'theme-init.js'), 'document.documentElement.dataset.x="1";', 'utf8');
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dist, 'assets', 'app-abc123.js'), 'console.log("asset");', 'utf8');
  const bigText = 'const marker = "压缩测试";\n'.repeat(400);
  fs.writeFileSync(path.join(dist, 'assets', 'big-abc123.js'), bigText, 'utf8');

  // health 原样 200
  const health = await request(port, { path: '/api/health' });
  assert.equal(health.status, 200);
  assert.deepEqual(health.json, healthPayload);

  // 静态缓存策略
  const asset = await request(port, { path: '/assets/app-abc123.js' });
  assert.equal(asset.status, 200);
  assert.equal(asset.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.match(asset.headers['content-type'] ?? '', /javascript/);
  assert.equal(asset.text, 'console.log("asset");');

  const themeInit = await request(port, { path: '/theme-init.js' });
  assert.equal(themeInit.status, 200);
  assert.equal(themeInit.headers['cache-control'], 'no-cache');
  assert.equal(themeInit.text, 'document.documentElement.dataset.x="1";');

  const indexRoot = await request(port, { path: '/' });
  assert.equal(indexRoot.status, 200);
  assert.equal(indexRoot.headers['cache-control'], 'no-cache');

  const indexFile = await request(port, { path: '/index.html' });
  assert.equal(indexFile.status, 200);
  assert.equal(indexFile.headers['cache-control'], 'no-cache');

  // gzip：>1KB 文本压缩；小文件不压缩
  const big = await request(port, { path: '/assets/big-abc123.js', headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(big.status, 200);
  assert.equal(big.headers['content-encoding'], 'gzip');
  assert.equal(big.text, bigText);

  const small = await request(port, { path: '/assets/app-abc123.js', headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(small.headers['content-encoding'], undefined);

  // API JSON >1KB 同样 gzip
  manager.state.snapshotQueue.push({
    status: 200,
    body: { meta: { weekStartDate: '2026-12-14' }, items: [], serverNow: '2026-12-19T11:00:00.000Z', pad: '重复内容'.repeat(600) },
  });
  const bigApi = await request(port, { path: '/api/schedule', headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(bigApi.status, 200);
  assert.equal(bigApi.headers['content-encoding'], 'gzip');
  assert.equal(bigApi.json.pad.length, '重复内容'.repeat(600).length);

  // 安全响应头齐全（API 与静态都带）
  const unknown = await request(port, { path: '/api/unknown' });
  assert.equal(unknown.status, 404);
  for (const res of [health, indexRoot, asset, unknown]) {
    assert.equal(res.headers['content-security-policy'], CSP);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    assert.equal(res.headers['x-frame-options'], 'DENY');
    assert.equal(res.headers['permissions-policy'], 'camera=(), microphone=(), geolocation=()');
    assert.equal(res.headers['x-powered-by'], undefined);
  }
});
