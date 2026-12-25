/**
 * 本机同步受限 CORS 与跨源 follows / presence 集成测试。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import {
  LOCAL_SYNC_ALLOWED_ORIGINS,
  createLocalSyncCors,
  isAllowedLocalSyncOrigin,
  isFollowsApiPath,
  isLocalSyncCorsEnabled,
} from '../lib/local-cors.js';

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.anilist.co; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";

const PAGES_ORIGIN = 'https://victorthirty.github.io';
const ORIGIN_5173 = 'http://localhost:5173';
const ORIGIN_127_5173 = 'http://127.0.0.1:5173';
const SYNC_ORIGINS = [PAGES_ORIGIN, ORIGIN_5173, ORIGIN_127_5173, 'null'];

function request(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? Buffer.from(body) : null;
    const reqHeaders = { ...headers };
    if (payload && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-length')) {
      reqHeaders['Content-Length'] = payload.length;
    }
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: reqHeaders }, (res) => {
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
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function assertNoCorsHeaders(res) {
  for (const key of Object.keys(res.headers)) {
    assert.equal(key.startsWith('access-control-allow-'), false, `不应出现响应头 ${key}`);
  }
}

function createFakeStore() {
  const ids = new Set();
  return {
    listFollows: () => ({ mediaIds: [...ids].sort((a, b) => a - b), revision: 0, serverNow: '2026-12-25T00:00:00.000Z' }),
    setFollow(mediaId, followed) {
      if (followed) ids.add(mediaId);
      else ids.delete(mediaId);
      return this.listFollows();
    },
    importFollows(mediaIds) {
      for (const id of mediaIds) ids.add(id);
      return this.listFollows();
    },
    applyFollowOps(ops) {
      for (const op of ops) {
        if (op.followed) ids.add(op.mediaId);
        else ids.delete(op.mediaId);
      }
      return this.listFollows();
    },
  };
}

async function startServer(t, { configOverrides = {}, followsStore = createFakeStore(), presence = null } = {}) {
  const managerState = { refreshCalls: [] };
  const config = {
    ...loadConfig({ argv: ['--port', '8787'], env: {}, platform: 'win32' }),
    host: '127.0.0.1',
    port: 8787,
    localSyncCorsEnabled: true,
    allowedHosts: ['127.0.0.1:8787', 'localhost:8787'],
    allowedOrigins: ['http://127.0.0.1:8787', 'http://localhost:8787'],
    ...configOverrides,
  };
  const manager = {
    refreshCalls: managerState.refreshCalls,
    async refresh(args) {
      managerState.refreshCalls.push(args);
      return { ok: true };
    },
    getSnapshot: () => ({ status: 200, body: { items: [], serverNow: '2026-12-25T00:00:00.000Z' } }),
    getHealth: () => ({ ok: true }),
  };
  const app = createApp({ config, manager, followsStore, presence });
  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  }));
  const port = server.address().port;
  config.allowedHosts.push(`127.0.0.1:${port}`, `localhost:${port}`);
  config.allowedOrigins.push(`http://127.0.0.1:${port}`);
  return { port, config, managerState, store: followsStore };
}

test('local-cors 纯函数契约：常量冻结、开关与 Origin 判定', () => {
  assert.deepEqual([...LOCAL_SYNC_ALLOWED_ORIGINS], [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'https://victorthirty.github.io',
  ]);
  assert.ok(Object.isFrozen(LOCAL_SYNC_ALLOWED_ORIGINS));
  assert.equal(isLocalSyncCorsEnabled({ localSyncCorsEnabled: true, host: '127.0.0.1' }), true);
  assert.equal(isLocalSyncCorsEnabled({ localSyncCorsEnabled: true, host: '0.0.0.0' }), false);
  assert.equal(isLocalSyncCorsEnabled({ localSyncCorsEnabled: true, host: 'example.com' }), false);
  assert.equal(isLocalSyncCorsEnabled({ localSyncCorsEnabled: false, host: '127.0.0.1' }), false);
  assert.equal(isLocalSyncCorsEnabled({ host: '127.0.0.1' }), false);
  assert.equal(isLocalSyncCorsEnabled({ localSyncCorsEnabled: 'true', host: '127.0.0.1' }), false);

  const enabledCfg = { localSyncCorsEnabled: true };
  const req = { headers: { host: '127.0.0.1:51234' } };
  assert.equal(isAllowedLocalSyncOrigin('null', req, enabledCfg), true);
  assert.equal(isAllowedLocalSyncOrigin('null', req, { localSyncCorsEnabled: false }), false);
  assert.equal(isAllowedLocalSyncOrigin('http://127.0.0.1:51234', req, enabledCfg), true);
  assert.equal(isAllowedLocalSyncOrigin('http://localhost:5173', req, enabledCfg), true);
  assert.equal(isAllowedLocalSyncOrigin('https://evil.example', req, enabledCfg), false);
  assert.equal(isAllowedLocalSyncOrigin('', req, enabledCfg), false);
  assert.equal(isAllowedLocalSyncOrigin(undefined, req, enabledCfg), false);

  assert.equal(isFollowsApiPath('/api/follows'), true);
  assert.equal(isFollowsApiPath('/api/follows/123'), true);
  assert.equal(isFollowsApiPath('/api/follows-evil'), false);
  assert.equal(typeof createLocalSyncCors({ config: {} }), 'function');
});

test('Pages/5173/null 对 /api/follows 预检 204：精确 ACAO、PNA、Vary、无 credentials', async (t) => {
  const { port } = await startServer(t);
  for (const origin of SYNC_ORIGINS) {
    for (const reqMethod of ['GET', 'POST', 'PUT', 'DELETE']) {
      const res = await request(port, {
        method: 'OPTIONS',
        path: '/api/follows',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': reqMethod,
          'Access-Control-Request-Headers': 'X-Hoso-Local-Client, Content-Type',
          'Access-Control-Request-Private-Network': 'true',
        },
      });
      assert.equal(res.status, 204, `origin=${origin} method=${reqMethod}`);
      assert.equal(res.headers['access-control-allow-origin'], origin);
      assert.equal(res.headers['access-control-allow-private-network'], 'true');
      assert.equal(res.headers['access-control-allow-credentials'], undefined);
      assert.equal(res.headers['access-control-allow-headers'], 'Content-Type, X-Hoso-Local-Client');
      assert.equal(res.headers['access-control-max-age'], '120');
      assert.ok(res.headers['access-control-allow-methods'].includes(reqMethod));
      const vary = String(res.headers.vary || '').toLowerCase();
      assert.ok(vary.includes('origin'));
      assert.ok(vary.includes('access-control-request-method'));
      assert.ok(vary.includes('access-control-request-headers'));
      assert.equal(res.headers['content-security-policy'], CSP);
    }
  }

  // /api/follows/import 子路径预检
  const sub = await request(port, {
    method: 'OPTIONS',
    path: '/api/follows/import',
    headers: { Origin: PAGES_ORIGIN, 'Access-Control-Request-Method': 'POST' },
  });
  assert.equal(sub.status, 204);
  assert.equal(sub.headers['access-control-allow-origin'], PAGES_ORIGIN);

  // /api/schedule 与 /api/presence 预检方法列表
  const schedulePre = await request(port, {
    method: 'OPTIONS',
    path: '/api/schedule',
    headers: { Origin: ORIGIN_5173, 'Access-Control-Request-Method': 'GET' },
  });
  assert.equal(schedulePre.status, 204);
  assert.equal(schedulePre.headers['access-control-allow-methods'], 'GET, OPTIONS');

  const presencePre = await request(port, {
    method: 'OPTIONS',
    path: '/api/presence',
    headers: { Origin: PAGES_ORIGIN, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
  });
  assert.equal(presencePre.status, 204);
  assert.equal(presencePre.headers['access-control-allow-origin'], PAGES_ORIGIN);

  // 无 Origin 的预检仍 403
  const noOrigin = await request(port, {
    method: 'OPTIONS',
    path: '/api/follows',
    headers: { 'Access-Control-Request-Method': 'PUT' },
  });
  assert.equal(noOrigin.status, 403);
  assertNoCorsHeaders(noOrigin);
});

test('/api/refresh 完全不受 local-cors 放行：预检与跨源 POST 全部 403 且不执行 refresh', async (t) => {
  const { port, managerState } = await startServer(t, {
    configOverrides: { authRequired: true, adminToken: 'top-secret-token' },
  });

  for (const origin of SYNC_ORIGINS) {
    const pre = await request(port, {
      method: 'OPTIONS',
      path: '/api/refresh',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type, Authorization',
      },
    });
    assert.equal(pre.status, 403, `refresh 预检 origin=${origin} 应 403`);
    assertNoCorsHeaders(pre);
    assert.equal(pre.headers['content-security-policy'], CSP);
  }

  const posts = [
    { headers: { Origin: 'null', Authorization: 'Bearer top-secret-token' } },
    { headers: { Origin: PAGES_ORIGIN, Authorization: 'Bearer top-secret-token' } },
    { headers: { Origin: ORIGIN_5173 } },
    { headers: { Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'cross-site' } },
  ];
  for (const item of posts) {
    const res = await request(port, {
      method: 'POST',
      path: '/api/refresh',
      headers: { 'Content-Type': 'application/json', ...item.headers },
      body: '{}',
    });
    assert.equal(res.status, 403);
    assertNoCorsHeaders(res);
  }
  assert.equal(managerState.refreshCalls.length, 0);

  // 未覆盖的未知 API 预检行为不变（403），无 CORS 头
  const unknownPre = await request(port, {
    method: 'OPTIONS',
    path: '/api/some-unknown',
    headers: { Origin: PAGES_ORIGIN, 'Access-Control-Request-Method': 'GET' },
  });
  assert.equal(unknownPre.status, 403);
  assertNoCorsHeaders(unknownPre);
});

test('跨源 follows 写：缺自定义头 403 不写入；带 X-Hoso-Local-Client:1 放行；navigate/dest 拒绝', async (t) => {
  const { port, store } = await startServer(t);

  // PUT 无自定义头
  const putNoHeader = await request(port, {
    method: 'PUT',
    path: '/api/follows/810001',
    headers: { Origin: ORIGIN_5173, 'Content-Type': 'application/json' },
    body: '{"followed":true}',
  });
  assert.equal(putNoHeader.status, 403);
  assert.deepEqual(store.listFollows().mediaIds, []);

  // DELETE / import / sync 无自定义头
  const delNoHeader = await request(port, {
    method: 'DELETE',
    path: '/api/follows/810001',
    headers: { Origin: PAGES_ORIGIN },
  });
  assert.equal(delNoHeader.status, 403);
  const impNoHeader = await request(port, {
    method: 'POST',
    path: '/api/follows/import',
    headers: { Origin: PAGES_ORIGIN, 'Content-Type': 'application/json' },
    body: '{"mediaIds":[810001]}',
  });
  assert.equal(impNoHeader.status, 403);
  assert.deepEqual(store.listFollows().mediaIds, []);

  // 带自定义头 '1' → PUT 200 且回显精确 ACAO
  const putOk = await request(port, {
    method: 'PUT',
    path: '/api/follows/810001',
    headers: { Origin: ORIGIN_5173, 'Content-Type': 'application/json', 'X-Hoso-Local-Client': '1' },
    body: '{"followed":true}',
  });
  assert.equal(putOk.status, 200);
  assert.equal(putOk.headers['access-control-allow-origin'], ORIGIN_5173);
  assert.equal(putOk.headers['access-control-allow-credentials'], undefined);
  assert.deepEqual(store.listFollows().mediaIds, [810001]);

  const impOk = await request(port, {
    method: 'POST',
    path: '/api/follows/import',
    headers: { Origin: 'null', 'Content-Type': 'application/json', 'X-Hoso-Local-Client': '1' },
    body: '{"mediaIds":[810002]}',
  });
  assert.equal(impOk.status, 200);
  assert.equal(impOk.headers['access-control-allow-origin'], 'null');
  assert.deepEqual(store.listFollows().mediaIds, [810001, 810002]);

  // Sec-Fetch-Mode: navigate → 403
  const nav = await request(port, {
    method: 'PUT',
    path: '/api/follows/810003',
    headers: {
      Origin: PAGES_ORIGIN,
      'Content-Type': 'application/json',
      'X-Hoso-Local-Client': '1',
      'Sec-Fetch-Mode': 'navigate',
    },
    body: '{"followed":true}',
  });
  assert.equal(nav.status, 403);

  const badDest = await request(port, {
    method: 'PUT',
    path: '/api/follows/810003',
    headers: {
      Origin: PAGES_ORIGIN,
      'Content-Type': 'application/json',
      'X-Hoso-Local-Client': '1',
      'Sec-Fetch-Dest': 'document',
    },
    body: '{"followed":true}',
  });
  assert.equal(badDest.status, 403);
  assert.deepEqual(store.listFollows().mediaIds, [810001, 810002]);

  // 跨源 DELETE 带自定义头 → 200
  const delOk = await request(port, {
    method: 'DELETE',
    path: '/api/follows/810002',
    headers: { Origin: PAGES_ORIGIN, 'X-Hoso-Local-Client': '1' },
  });
  assert.equal(delOk.status, 200);
  assert.deepEqual(store.listFollows().mediaIds, [810001]);
});

test('非白名单 Origin（evil.example）访问 follows 与 schedule 均 403 且 DB 不变；无 Origin 本机请求正常', async (t) => {
  const { port, store } = await startServer(t);

  const evilGet = await request(port, { path: '/api/follows', headers: { Origin: 'https://evil.example' } });
  assert.equal(evilGet.status, 403);
  assertNoCorsHeaders(evilGet);

  const evilPut = await request(port, {
    method: 'PUT',
    path: '/api/follows/666',
    headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json', 'X-Hoso-Local-Client': '1' },
    body: '{"followed":true}',
  });
  assert.equal(evilPut.status, 403);

  const evilSchedule = await request(port, { path: '/api/schedule', headers: { Origin: 'https://evil.example' } });
  assert.equal(evilSchedule.status, 403);
  assertNoCorsHeaders(evilSchedule);
  assert.deepEqual(store.listFollows().mediaIds, []);

  // 白名单 Origin 的 GET /api/schedule 带精确 ACAO
  const goodSchedule = await request(port, { path: '/api/schedule', headers: { Origin: PAGES_ORIGIN } });
  assert.equal(goodSchedule.status, 200);
  assert.equal(goodSchedule.headers['access-control-allow-origin'], PAGES_ORIGIN);
  assert.equal(goodSchedule.headers['content-security-policy'], CSP);

  // 同源 http Origin 也允许 GET
  const sameOriginGet = await request(port, {
    path: '/api/follows',
    headers: { Origin: `http://127.0.0.1:${port}` },
  });
  assert.equal(sameOriginGet.status, 200);
  assert.equal(sameOriginGet.headers['access-control-allow-origin'], `http://127.0.0.1:${port}`);

  // 不带 Origin 的本机 GET / PUT 无需自定义头
  const localGet = await request(port, { path: '/api/follows' });
  assert.equal(localGet.status, 200);
  assert.equal(localGet.headers['access-control-allow-origin'], undefined);
  const localPut = await request(port, {
    method: 'PUT',
    path: '/api/follows/810010',
    headers: { 'Content-Type': 'application/json' },
    body: '{"followed":true}',
  });
  assert.equal(localPut.status, 200);
  assert.deepEqual(store.listFollows().mediaIds, [810010]);
});

test('Origin: null + text/plain 上报 presence 成功；坏 JSON 400；evil Origin 403', async (t) => {
  const touches = [];
  const presence = {
    touch(clientId, state) {
      touches.push([clientId, state]);
      return true;
    },
    snapshot() {
      return { enabled: true, armed: touches.length > 0, clients: touches.length, graceMs: 60000, idle: false, stopping: false };
    },
  };
  const { port } = await startServer(t, { presence });

  const ok = await request(port, {
    method: 'POST',
    path: '/api/presence',
    headers: { Origin: 'null', 'Content-Type': 'text/plain' },
    body: JSON.stringify({ clientId: 'follows-tab-1', state: 'alive' }),
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.headers['access-control-allow-origin'], 'null');
  assert.deepEqual(touches, [['follows-tab-1', 'alive']]);

  const badJson = await request(port, {
    method: 'POST',
    path: '/api/presence',
    headers: { Origin: 'null', 'Content-Type': 'text/plain' },
    body: '{"clientId": broken',
  });
  assert.equal(badJson.status, 400);
  assert.equal(badJson.json.error.code, 'invalid_request');

  const evil = await request(port, {
    method: 'POST',
    path: '/api/presence',
    headers: { Origin: 'https://evil.example', 'Content-Type': 'text/plain' },
    body: JSON.stringify({ clientId: 'evil-tab', state: 'alive' }),
  });
  assert.equal(evil.status, 403);
  assert.equal(touches.length, 1);
});

test('预检含 Authorization 或非法方法 → 403 且无任何 CORS Allow 头', async (t) => {
  const { port } = await startServer(t);

  const withAuth = await request(port, {
    method: 'OPTIONS',
    path: '/api/follows',
    headers: {
      Origin: PAGES_ORIGIN,
      'Access-Control-Request-Method': 'PUT',
      'Access-Control-Request-Headers': 'Content-Type, Authorization',
    },
  });
  assert.equal(withAuth.status, 403);
  assertNoCorsHeaders(withAuth);

  const withOtherHeader = await request(port, {
    method: 'OPTIONS',
    path: '/api/follows',
    headers: {
      Origin: PAGES_ORIGIN,
      'Access-Control-Request-Method': 'PUT',
      'Access-Control-Request-Headers': 'X-Admin-Token',
    },
  });
  assert.equal(withOtherHeader.status, 403);
  assertNoCorsHeaders(withOtherHeader);

  const badMethod = await request(port, {
    method: 'OPTIONS',
    path: '/api/schedule',
    headers: { Origin: PAGES_ORIGIN, 'Access-Control-Request-Method': 'DELETE' },
  });
  assert.equal(badMethod.status, 403);
  assertNoCorsHeaders(badMethod);
});

test('localSyncCorsEnabled:false 或 host 非回环时预检全 403 无 ACAO，跨源 follows 写拒绝', async (t) => {
  for (const overrides of [
    { localSyncCorsEnabled: false },
    { localSyncCorsEnabled: true, host: '0.0.0.0', allowedHosts: ['0.0.0.0:8787', '127.0.0.1:8787', 'localhost:8787'] },
  ]) {
    const { port, store } = await startServer(t, { configOverrides: overrides });
    for (const origin of [PAGES_ORIGIN, 'null', ORIGIN_5173]) {
      const pre = await request(port, {
        method: 'OPTIONS',
        path: '/api/follows',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'PUT' },
      });
      assert.equal(pre.status, 403, `config=${JSON.stringify(overrides)} origin=${origin} 预检应 403`);
      assert.equal(pre.headers['access-control-allow-origin'], undefined);
    }

    const crossWrite = await request(port, {
      method: 'PUT',
      path: '/api/follows/810099',
      headers: { Origin: PAGES_ORIGIN, 'Content-Type': 'application/json', 'X-Hoso-Local-Client': '1' },
      body: '{"followed":true}',
    });
    assert.equal(crossWrite.status, 403);
    assert.equal(crossWrite.headers['access-control-allow-origin'], undefined);

    const nullWrite = await request(port, {
      method: 'POST',
      path: '/api/follows/import',
      headers: { Origin: 'null', 'Content-Type': 'application/json', 'X-Hoso-Local-Client': '1' },
      body: '{"mediaIds":[810099]}',
    });
    assert.equal(nullWrite.status, 403);
    assert.deepEqual(store.listFollows().mediaIds, []);
  }
});
