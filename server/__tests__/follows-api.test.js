/**
 * /api/follows 路由集成测试：使用 Map + revision 的高保真内存 followsStore，
 * 真实 node:http 监听 127.0.0.1:0，覆盖读写、幂等、原子性、参数/头部/体积校验与错误兜底。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { isValidFollowMediaId } from '../../shared/follows.js';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';

function request(port, { method = 'GET', path = '/api/follows', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? Buffer.from(body) : null;
    const reqHeaders = { ...headers };
    if (payload && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-length')) {
      reqHeaders['Content-Length'] = payload.length;
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path, headers: reqHeaders },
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
    if (payload) req.write(payload);
    req.end();
  });
}

/** 高保真内存追番存储：同步方法语义与正式 followsStore 契约一致。 */
function createMemoryFollowsStore(initialIds = []) {
  const ids = new Set(initialIds);
  let revision = 0;
  let closed = false;
  const state = { failWith: null };

  function assertOpen() {
    if (closed) throw new Error('store closed');
    if (state.failWith) throw state.failWith;
  }

  function envelope() {
    return {
      mediaIds: [...ids].sort((a, b) => a - b),
      revision,
      serverNow: new Date().toISOString(),
    };
  }

  function validateIds(list) {
    if (!Array.isArray(list) || !list.every(isValidFollowMediaId)) {
      throw new TypeError('invalid mediaIds');
    }
  }

  return {
    state,
    listFollows() {
      assertOpen();
      return envelope();
    },
    setFollow(mediaId, followed) {
      assertOpen();
      if (!isValidFollowMediaId(mediaId) || typeof followed !== 'boolean') {
        throw new TypeError('invalid setFollow args');
      }
      if (followed && !ids.has(mediaId)) {
        ids.add(mediaId);
        revision += 1;
      } else if (!followed && ids.has(mediaId)) {
        ids.delete(mediaId);
        revision += 1;
      }
      return envelope();
    },
    importFollows(mediaIds) {
      assertOpen();
      validateIds(mediaIds);
      if (mediaIds.length > 500) throw new TypeError('too many mediaIds');
      let changed = false;
      for (const id of mediaIds) {
        if (!ids.has(id)) {
          ids.add(id);
          changed = true;
        }
      }
      if (changed) revision += 1;
      return envelope();
    },
    applyFollowOps(ops) {
      assertOpen();
      if (!Array.isArray(ops) || ops.length === 0 || ops.length > 100) {
        throw new TypeError('invalid ops');
      }
      const next = new Set(ids);
      for (const op of ops) {
        if (!op || !isValidFollowMediaId(op.mediaId) || typeof op.followed !== 'boolean') {
          throw new TypeError('invalid op entry');
        }
        if (op.followed) next.add(op.mediaId);
        else next.delete(op.mediaId);
      }
      const changed = next.size !== ids.size || [...next].some((id) => !ids.has(id));
      if (changed) {
        for (const id of [...ids]) if (!next.has(id)) ids.delete(id);
        for (const id of next) ids.add(id);
        revision += 1;
      }
      return envelope();
    },
    close() {
      closed = true;
    },
  };
}

function jsonRequest(port, method, path, body, headers = {}) {
  return request(port, {
    method,
    path,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function startServer(t, { followsStore = createMemoryFollowsStore(), configOverrides = {} } = {}) {
  const config = {
    ...loadConfig({ argv: ['--port', '8787'], env: {}, platform: 'win32' }),
    localSyncCorsEnabled: false,
    ...configOverrides,
  };
  const app = createApp({
    config,
    manager: {
      getSnapshot: () => ({ status: 200, body: { items: [] } }),
      getHealth: () => ({ ok: true }),
    },
    followsStore,
  });
  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => {
    if (followsStore && typeof followsStore.close === 'function') followsStore.close();
    return new Promise((resolve) => {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      server.close(() => resolve());
    });
  });
  const port = server.address().port;
  config.allowedHosts.push(`127.0.0.1:${port}`, `localhost:${port}`);
  config.allowedOrigins.push(`http://127.0.0.1:${port}`);
  return { port, store: followsStore };
}

test('GET 空初始列表返回合法包络，PUT true/false 幂等且正确推进 revision', async (t) => {
  const { port } = await startServer(t);
  const initial = await request(port, { path: '/api/follows' });
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.json.mediaIds, []);
  assert.equal(initial.json.revision, 0);
  assert.equal(typeof initial.json.serverNow, 'string');

  const r1 = await jsonRequest(port, 'PUT', '/api/follows/810001', { followed: true });
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.json.mediaIds, [810001]);
  assert.equal(r1.json.revision, 1);

  const r2 = await jsonRequest(port, 'PUT', '/api/follows/810001', { followed: true });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.revision, 1);

  const r3 = await jsonRequest(port, 'PUT', '/api/follows/810002', { followed: true });
  assert.deepEqual(r3.json.mediaIds, [810001, 810002]);
  assert.equal(r3.json.revision, 2);

  const r4 = await jsonRequest(port, 'PUT', '/api/follows/810001', { followed: false });
  assert.deepEqual(r4.json.mediaIds, [810002]);
  assert.equal(r4.json.revision, 3);

  const r5 = await jsonRequest(port, 'PUT', '/api/follows/810001', { followed: false });
  assert.equal(r5.json.revision, 3);
});

test('DELETE 删除与不存在 ID 不 bump revision', async (t) => {
  const store = createMemoryFollowsStore([101, 102]);
  const { port } = await startServer(t, { followsStore: store });

  const missing = await request(port, { method: 'DELETE', path: '/api/follows/999999' });
  assert.equal(missing.status, 200);
  assert.deepEqual(missing.json.mediaIds, [101, 102]);
  assert.equal(missing.json.revision, 0);

  const del = await request(port, { method: 'DELETE', path: '/api/follows/101' });
  assert.equal(del.status, 200);
  assert.deepEqual(del.json.mediaIds, [102]);
  assert.equal(del.json.revision, 1);

  const again = await request(port, { method: 'DELETE', path: '/api/follows/101' });
  assert.equal(again.status, 200);
  assert.equal(again.json.revision, 1);
});

test('import 并集只增、保留已有 DB ID、重复导入与空数组幂等', async (t) => {
  const store = createMemoryFollowsStore([100]);
  const { port } = await startServer(t, { followsStore: store });

  const imp1 = await jsonRequest(port, 'POST', '/api/follows/import', { mediaIds: [300, 200, 100, 200] });
  assert.equal(imp1.status, 200);
  assert.deepEqual(imp1.json.mediaIds, [100, 200, 300]);
  assert.equal(imp1.json.revision, 1);

  const imp2 = await jsonRequest(port, 'POST', '/api/follows/import', { mediaIds: [200, 300] });
  assert.deepEqual(imp2.json.mediaIds, [100, 200, 300]);
  assert.equal(imp2.json.revision, 1);

  const impEmpty = await jsonRequest(port, 'POST', '/api/follows/import', { mediaIds: [] });
  assert.equal(impEmpty.status, 200);
  assert.deepEqual(impEmpty.json.mediaIds, [100, 200, 300]);
  assert.equal(impEmpty.json.revision, 1);

  const badBodies = [
    { mediaIds: '100' },
    {},
    [],
    { mediaIds: Array.from({ length: 501 }, (_, i) => i + 1) },
    { mediaIds: [0] },
    { mediaIds: [-5] },
    { mediaIds: [1.5] },
    { mediaIds: ['810001'] },
    { mediaIds: [99999999999999999999] },
    null,
  ];
  for (const body of badBodies) {
    const res = await jsonRequest(port, 'POST', '/api/follows/import', body);
    assert.equal(res.status, 400, `import 应拒绝 ${JSON.stringify(body)?.slice(0, 60)}`);
  }
  assert.deepEqual((await request(port)).json.mediaIds, [100, 200, 300]);
});

test('sync 批量原子性：任一非法元素整批 400 且零写入；同 ID 后者覆盖；重放幂等', async (t) => {
  const store = createMemoryFollowsStore([555]);
  const { port } = await startServer(t, { followsStore: store });

  const badValues = [0, -1, 1.5, '810001', 99999999999999999999, null, NaN];
  for (const mediaId of badValues) {
    const ops = [
      { mediaId: 810001, followed: true },
      { mediaId, followed: true },
    ];
    const res = await jsonRequest(port, 'POST', '/api/follows/sync', { ops });
    assert.equal(res.status, 400, `sync 应整批拒绝 mediaId=${String(mediaId)}`);
  }

  const badShapes = [
    { ops: [] },
    { ops: [{ mediaId: 810001, followed: 'yes' }] },
    { ops: Array.from({ length: 101 }, (_, i) => ({ mediaId: i + 1, followed: true })) },
    { ops: 'not-array' },
    {},
  ];
  for (const body of badShapes) {
    const res = await jsonRequest(port, 'POST', '/api/follows/sync', body);
    assert.equal(res.status, 400);
  }

  const afterBad = await request(port);
  assert.deepEqual(afterBad.json.mediaIds, [555]);
  assert.equal(afterBad.json.revision, 0);

  // 同批同 mediaId：后者覆盖前者
  const overwriteOff = await jsonRequest(port, 'POST', '/api/follows/sync', {
    ops: [
      { mediaId: 777, followed: true },
      { mediaId: 777, followed: false },
    ],
  });
  assert.equal(overwriteOff.status, 200);
  assert.deepEqual(overwriteOff.json.mediaIds, [555]);

  const overwriteOn = await jsonRequest(port, 'POST', '/api/follows/sync', {
    ops: [
      { mediaId: 777, followed: false },
      { mediaId: 777, followed: true },
    ],
  });
  assert.deepEqual(overwriteOn.json.mediaIds, [555, 777]);
  const revAfterBatch = overwriteOn.json.revision;

  // 重复重放完全相同的批次：结果不变且不推进 revision
  const replay = await jsonRequest(port, 'POST', '/api/follows/sync', {
    ops: [
      { mediaId: 777, followed: false },
      { mediaId: 777, followed: true },
    ],
  });
  assert.deepEqual(replay.json.mediaIds, [555, 777]);
  assert.equal(replay.json.revision, revAfterBatch);
});

test(':mediaId 非法矩阵 PUT/DELETE 全部 400 且不落库', async (t) => {
  const { port } = await startServer(t);
  const invalidParams = ['0', '-1', '1.5', 'abc', '1e3', '01', '99999999999999999999', '%20123', '123%20'];
  for (const raw of invalidParams) {
    const put = await jsonRequest(port, 'PUT', `/api/follows/${raw}`, { followed: true });
    assert.equal(put.status, 400, `PUT /api/follows/${raw} 应 400，实际 ${put.status}`);
    const del = await request(port, { method: 'DELETE', path: `/api/follows/${raw}` });
    assert.equal(del.status, 400, `DELETE /api/follows/${raw} 应 400，实际 ${del.status}`);
  }
  assert.deepEqual((await request(port)).json.mediaIds, []);
});

test('PUT Content-Type 非 application/json → 415；followed 非布尔 → 400；超 10kb → 413；坏 JSON → 400', async (t) => {
  const { port } = await startServer(t);

  for (const ct of ['text/plain', 'text/plain;charset=utf-8', 'application/x-www-form-urlencoded']) {
    const res = await request(port, {
      method: 'PUT',
      path: '/api/follows/810001',
      headers: { 'Content-Type': ct },
      body: '{"followed":true}',
    });
    assert.equal(res.status, 415, `Content-Type ${ct} 应 415`);
  }
  // 带参数但媒体类型正确 → 允许
  const withCharset = await request(port, {
    method: 'PUT',
    path: '/api/follows/810003',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: '{"followed":true}',
  });
  assert.equal(withCharset.status, 200);

  for (const body of [{ followed: 1 }, { followed: 'true' }, { followed: null }, {}, { followed: true, x: 1 }]) {
    const res = await jsonRequest(port, 'PUT', '/api/follows/810001', body);
    if (body.followed === true) assert.equal(res.status, 200);
    else assert.equal(res.status, 400, `body ${JSON.stringify(body)} 应 400`);
  }
  const arrBody = await jsonRequest(port, 'PUT', '/api/follows/810001', []);
  assert.equal(arrBody.status, 400);

  const big = JSON.stringify({ followed: true, pad: 'x'.repeat(11 * 1024) });
  const tooLarge = await jsonRequest(port, 'PUT', '/api/follows/810001', big);
  assert.equal(tooLarge.status, 413);

  const broken = await jsonRequest(port, 'PUT', '/api/follows/810001', '{"followed":');
  assert.equal(broken.status, 400);
  assert.equal(broken.json.error.code, 'invalid_request');
});

test('未注入 followsStore → 503 cache_io；存储抛错 → 503 且不泄露 SQL/stack', async (t) => {
  const noStoreConfig = {
    ...loadConfig({ argv: ['--port', '8787'], env: {}, platform: 'win32' }),
  };
  const appNoStore = createApp({
    config: noStoreConfig,
    manager: { getSnapshot: () => ({ status: 200, body: {} }) },
  });
  const server = http.createServer(appNoStore);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  }));
  const portNoStore = server.address().port;
  noStoreConfig.allowedHosts.push(`127.0.0.1:${portNoStore}`);

  const getRes = await request(portNoStore);
  assert.equal(getRes.status, 503);
  assert.equal(getRes.json.error.code, 'cache_io');
  const putRes = await jsonRequest(portNoStore, 'PUT', '/api/follows/123', { followed: true });
  assert.equal(putRes.status, 503);
  const impRes = await jsonRequest(portNoStore, 'POST', '/api/follows/import', { mediaIds: [123] });
  assert.equal(impRes.status, 503);

  const store = createMemoryFollowsStore();
  const dbErr = new Error('SQLITE_CONSTRAINT secret path C:\\data\\follows.db\n at foo (bar.js:1)');
  dbErr.code = 'SQLITE_CONSTRAINT';
  store.state.failWith = dbErr;
  const { port } = await startServer(t, { followsStore: store });
  const failed = await request(port);
  assert.equal(failed.status, 503);
  assert.deepEqual(failed.json, {
    error: { code: 'cache_io', message: '追番存储暂不可用。', runId: null },
  });
  assert.equal(failed.text.includes('SQLITE'), false);
  assert.equal(failed.text.includes('secret'), false);
});
