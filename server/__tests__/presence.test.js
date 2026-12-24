/**
 * 在线登记与「关闭网页自动关闭服务」测试（离线）：
 * - createPresence 单元：未 armed 不停机、leave 后宽限期满触发 onIdle 且只触发一次、
 *   宽限期内重新心跳取消、多客户端需全部离开、可见/隐藏 TTL 过期、禁用时空操作、标记文件读写。
 * - HTTP 路由：GET/POST /api/presence 校验、跨站 Origin 403、非法 body 400。
 * - 配置：autoStop 默认值（回环生产开、开发/公网关）与 --auto-stop / HOSO_AUTO_STOP 覆盖。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../app.js';
import { ConfigError, loadConfig } from '../config.js';
import {
  DEFAULT_GRACE_MS,
  DEFAULT_HIDDEN_TTL_MS,
  DEFAULT_VISIBLE_TTL_MS,
  IDLE_MARKER_FILENAME,
  clearIdleMarker,
  createPresence,
  hasIdleMarker,
  idleMarkerPath,
  isValidClientId,
} from '../presence.js';

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoso-presence-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeClock(start = 1_000_000) {
  let current = start;
  return {
    now: () => current,
    advance(ms) {
      current += ms;
    },
  };
}

function createFakeTimers() {
  const intervals = new Map();
  let nextId = 1;
  return {
    intervals,
    api: {
      setInterval(fn, ms) {
        const id = nextId++;
        intervals.set(id, { fn, ms });
        return { id, unref() {} };
      },
      clearInterval(id) {
        intervals.delete(id && typeof id === 'object' ? id.id : id);
      },
    },
    tick() {
      for (const { fn } of intervals.values()) fn();
    },
  };
}

test('未 armed（页面从未连上）时不会自动停机，也未写标记', (t) => {
  const dataDir = makeTempDir(t);
  const clock = makeClock();
  let idleCalls = 0;
  const presence = createPresence({ dataDir, now: clock.now, onIdle: () => (idleCalls += 1) });

  assert.equal(presence.sweep(), 'disarmed');
  clock.advance(60 * 60_000);
  assert.equal(presence.sweep(), 'disarmed');
  assert.equal(idleCalls, 0);
  assert.equal(hasIdleMarker(dataDir), false);
  assert.deepEqual(presence.snapshot(), {
    enabled: true,
    armed: false,
    clients: 0,
    graceMs: DEFAULT_GRACE_MS,
    idle: false,
    stopping: false,
  });
});

test('最后一个客户端 leave 后宽限期满触发 onIdle 一次，并写入 idle-stop.flag', (t) => {
  const dataDir = makeTempDir(t);
  const clock = makeClock();
  const events = [];
  const presence = createPresence({
    dataDir,
    now: clock.now,
    onIdle: (reason) => events.push(reason),
  });

  assert.equal(presence.touch('tab-a', 'alive'), true);
  assert.equal(presence.snapshot().armed, true);
  assert.equal(presence.snapshot().clients, 1);
  assert.equal(presence.sweep(), 'active');

  assert.equal(presence.touch('tab-a', 'leave'), true);
  assert.equal(presence.snapshot().clients, 0);
  assert.equal(presence.sweep(), 'idle');

  clock.advance(DEFAULT_GRACE_MS - 1);
  assert.equal(presence.sweep(), 'idle');
  assert.deepEqual(events, []);

  clock.advance(1);
  assert.equal(presence.sweep(), 'stopped');
  assert.deepEqual(events, ['idle']);
  assert.equal(presence.snapshot().stopping, true);

  const marker = path.join(dataDir, IDLE_MARKER_FILENAME);
  assert.equal(hasIdleMarker(dataDir), true);
  const markerBody = JSON.parse(fs.readFileSync(marker, 'utf8'));
  assert.equal(markerBody.reason, 'idle');
  assert.equal(typeof markerBody.pid, 'number');

  // 停机只触发一次
  clock.advance(60_000);
  assert.equal(presence.sweep(), 'disabled');
  assert.equal(presence.touch('tab-b', 'alive'), false);
  assert.deepEqual(events, ['idle']);
});

test('宽限期内重新心跳取消停机；宽限期内刷新（leave + 新 clientId）不触发停机', (t) => {
  const dataDir = makeTempDir(t);
  const clock = makeClock();
  let idleCalls = 0;
  const presence = createPresence({ dataDir, now: clock.now, onIdle: () => (idleCalls += 1) });

  presence.touch('tab-a', 'alive');
  presence.touch('tab-a', 'leave');
  clock.advance(5_000);
  assert.equal(presence.sweep(), 'idle');

  // 新页面加载（刷新）：新 clientId 上报心跳
  presence.touch('tab-b', 'alive');
  clock.advance(DEFAULT_GRACE_MS + 10_000);
  assert.equal(presence.sweep(), 'active');
  assert.equal(idleCalls, 0);
  assert.equal(hasIdleMarker(dataDir), false);
});

test('多标签页：只关闭其中一个不会停机，全部离开后才开始计时', (t) => {
  const dataDir = makeTempDir(t);
  const clock = makeClock();
  let idleCalls = 0;
  const presence = createPresence({ dataDir, now: clock.now, onIdle: () => (idleCalls += 1) });

  presence.touch('tab-a', 'alive');
  presence.touch('tab-b', 'alive');
  presence.touch('tab-a', 'leave');
  clock.advance(DEFAULT_GRACE_MS * 2);
  assert.equal(presence.sweep(), 'active');
  assert.equal(idleCalls, 0);

  presence.touch('tab-b', 'leave');
  clock.advance(DEFAULT_GRACE_MS);
  assert.equal(presence.sweep(), 'stopped');
  assert.equal(idleCalls, 1);
});

test('客户端异常消失（无 leave）：可见 30s、隐藏 10min 后过期并进入停机流程', (t) => {
  const dataDir = makeTempDir(t);
  const clock = makeClock();
  let idleCalls = 0;
  const presence = createPresence({ dataDir, now: clock.now, onIdle: () => (idleCalls += 1) });

  // 可见标签页：TTL 30s
  presence.touch('visible-tab', 'alive');
  clock.advance(DEFAULT_VISIBLE_TTL_MS - 1);
  assert.equal(presence.sweep(), 'active');
  clock.advance(2);
  assert.equal(presence.sweep(), 'idle', '超过可见 TTL 后应被清理并进入空闲');
  clock.advance(DEFAULT_GRACE_MS);
  assert.equal(presence.sweep(), 'stopped');
  assert.equal(idleCalls, 1);

  // 隐藏标签页：TTL 10min（覆盖后台标签定时器节流）
  const hiddenDir = makeTempDir(t);
  const clock2 = makeClock();
  let idle2 = 0;
  const presence2 = createPresence({ dataDir: hiddenDir, now: clock2.now, onIdle: () => (idle2 += 1) });
  presence2.touch('hidden-tab', 'hidden');
  clock2.advance(10 * 60_000);
  assert.equal(presence2.sweep(), 'active');
  clock2.advance(DEFAULT_HIDDEN_TTL_MS);
  assert.equal(presence2.sweep(), 'idle');
  clock2.advance(DEFAULT_GRACE_MS);
  assert.equal(presence2.sweep(), 'stopped');
  assert.equal(idle2, 1);
});

test('隐藏标签页切回可见时重新按可见 TTL 计时', (t) => {
  const dataDir = makeTempDir(t);
  const clock = makeClock();
  const presence = createPresence({ dataDir, now: clock.now });
  presence.touch('tab-a', 'hidden');
  clock.advance(DEFAULT_VISIBLE_TTL_MS + 5_000);
  assert.equal(presence.sweep(), 'active');
  // 切回可见：心跳状态改为 alive，但 lastSeen 也刷新了
  presence.touch('tab-a', 'alive');
  clock.advance(DEFAULT_VISIBLE_TTL_MS + 1_000);
  assert.equal(presence.sweep(), 'idle');
});

test('非法 clientId / state 被拒绝；禁用模式全部为空操作', (t) => {
  const dataDir = makeTempDir(t);
  const presence = createPresence({ dataDir });
  assert.equal(isValidClientId('abc_DEF-123'), true);
  assert.equal(isValidClientId(''), false);
  assert.equal(isValidClientId('has space'), false);
  assert.equal(isValidClientId('x'.repeat(65)), false);
  assert.equal(isValidClientId(123), false);

  assert.equal(presence.touch('has space', 'alive'), false);
  assert.equal(presence.touch('tab-a', 'bogus'), false);
  assert.equal(presence.snapshot().armed, false);

  const disabled = createPresence({ enabled: false, dataDir });
  assert.equal(disabled.touch('tab-a', 'alive'), false);
  assert.equal(disabled.start(), false);
  assert.equal(disabled.sweep(), 'disabled');
  assert.equal(disabled.snapshot().enabled, false);
  assert.equal(hasIdleMarker(dataDir), false);
});

test('start() 清除遗留标记并挂定时巡检；stop() 解除定时器', (t) => {
  const dataDir = makeTempDir(t);
  const clock = makeClock();
  const timers = createFakeTimers();
  const presence = createPresence({ dataDir, now: clock.now, timers: timers.api });

  // 模拟上次空闲停机遗留的标记
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(idleMarkerPath(dataDir), '{"reason":"idle"}', 'utf8');
  assert.equal(hasIdleMarker(dataDir), true);

  let idleCalls = 0;
  presence.setOnIdle(() => (idleCalls += 1));
  assert.equal(presence.start(), true);
  assert.equal(hasIdleMarker(dataDir), false, 'start() 应清除遗留的 idle-stop.flag');
  assert.equal(timers.intervals.size, 1);
  assert.equal(presence.start(), false, '重复 start() 不重复挂定时器');

  presence.touch('tab-a', 'alive');
  presence.touch('tab-a', 'leave');
  clock.advance(DEFAULT_GRACE_MS);
  timers.tick();
  assert.equal(idleCalls, 1);
  assert.equal(hasIdleMarker(dataDir), true);

  presence.stop();
  assert.equal(timers.intervals.size, 0);

  // clearIdleMarker 幂等
  assert.equal(clearIdleMarker(dataDir), true);
  assert.equal(hasIdleMarker(dataDir), false);
  assert.equal(clearIdleMarker(dataDir), true);
  assert.equal(idleMarkerPath(''), '');
});

test('onIdle 抛错被吞掉且不影响停机状态', (t) => {
  const dataDir = makeTempDir(t);
  const clock = makeClock();
  const presence = createPresence({
    dataDir,
    now: clock.now,
    onIdle: () => {
      throw new Error('boom');
    },
  });
  presence.touch('tab-a', 'alive');
  presence.touch('tab-a', 'leave');
  clock.advance(DEFAULT_GRACE_MS);
  assert.equal(presence.sweep(), 'stopped');
  assert.equal(presence.snapshot().stopping, true);
});

// ---------------------------------------------------------------------------
// HTTP 路由
// ---------------------------------------------------------------------------

function request(port, { method = 'GET', path: reqPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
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
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function createFakeManager() {
  return {
    refresh: async () => ({}),
    getSnapshot: () => ({ status: 200, body: { meta: {}, items: [], serverNow: '2026-12-19T11:00:00.000Z' } }),
    getHealth: () => ({ app: 'hoso-timetable', ok: true }),
    getCacheMeta: () => null,
    getStatus: () => ({}),
    isRefreshing: () => false,
  };
}

async function startServer(t, presence) {
  const tmp = makeTempDir(t);
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const config = loadConfig({ argv: ['--data-dir', dataDir], env: {}, platform: 'win32' });
  const app = createApp({
    config,
    manager: createFakeManager(),
    scheduler: { check() {} },
    logger: null,
    version: '0.1.0',
    distDir: path.join(tmp, 'dist'),
    presence,
  });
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
  config.allowedHosts.push(`127.0.0.1:${port}`);
  config.allowedOrigins.push(`http://127.0.0.1:${port}`);
  return { port, dataDir };
}

test('POST /api/presence：合法上报登记/离开，非法 body 400，跨站 Origin 403；GET 返回快照', { timeout: 8000 }, async (t) => {
  const clock = makeClock();
  const presence = createPresence({ dataDir: '', now: clock.now });
  const { port } = await startServer(t, presence);
  const post = (body, headers = {}) =>
    request(port, {
      method: 'POST',
      path: '/api/presence',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  // 初始快照
  const before = await request(port, { path: '/api/presence' });
  assert.equal(before.status, 200);
  assert.equal(before.json.enabled, true);
  assert.equal(before.json.armed, false);
  assert.equal(before.json.clients, 0);

  // 同源心跳
  const alive = await post({ clientId: 'tab-a', state: 'alive' }, { Origin: `http://127.0.0.1:${port}` });
  assert.equal(alive.status, 200);
  assert.equal(alive.json.ok, true);
  assert.equal(alive.json.accepted, true);
  assert.equal(alive.json.enabled, true);
  assert.equal(alive.json.clients, 1);

  // 缺省 state 视为 alive
  const implicit = await post({ clientId: 'tab-b' });
  assert.equal(implicit.status, 200);
  assert.equal(implicit.json.clients, 2);

  const after = await request(port, { path: '/api/presence' });
  assert.equal(after.json.armed, true);
  assert.equal(after.json.clients, 2);

  // leave 用 sendBeacon（无 Origin 头的同源 POST 也可通过 Sec-Fetch-Site 校验）
  const leave = await post({ clientId: 'tab-a', state: 'leave' }, { 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(leave.status, 200);
  assert.equal(leave.json.clients, 1);

  // 非法输入
  for (const bad of [{ clientId: '', state: 'alive' }, { clientId: 'has space' }, { clientId: 'tab-x', state: 'bogus' }, [1, 2], null]) {
    const res = await post(bad);
    assert.equal(res.status, 400, `应拒绝 ${JSON.stringify(bad)}`);
    assert.equal(res.json.error.code, 'invalid_request');
  }

  // 跨站来源 403
  const cross = await post({ clientId: 'evil', state: 'alive' }, { Origin: 'https://evil.example' });
  assert.equal(cross.status, 403);
  assert.equal(cross.json.error.code, 'forbidden');
  assert.equal(presence.snapshot().clients, 1);

  // 预检请求一律 403
  const options = await request(port, { method: 'OPTIONS', path: '/api/presence' });
  assert.equal(options.status, 403);
});

test('未传 presence 时路由降级为空操作', { timeout: 8000 }, async (t) => {
  const { port } = await startServer(t, null);
  const get = await request(port, { path: '/api/presence' });
  assert.equal(get.status, 200);
  assert.deepEqual(get.json, { enabled: false, armed: false, clients: 0, graceMs: 0, idle: false, stopping: false });
  const post = await request(port, {
    method: 'POST',
    path: '/api/presence',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'tab-a', state: 'alive' }),
  });
  assert.equal(post.status, 200);
  assert.equal(post.json.ok, true);
  assert.equal(post.json.accepted, false);
  assert.equal(post.json.enabled, false);
});

// ---------------------------------------------------------------------------
// 配置默认值与覆盖
// ---------------------------------------------------------------------------

function configFor(t, { argv = [], env = {} } = {}) {
  const dataDir = makeTempDir(t);
  return loadConfig({ argv: ['--data-dir', dataDir, ...argv], env: { HOSO_DATA_DIR: dataDir, ...env }, platform: 'win32', warn: () => {} });
}

test('autoStop 默认值：回环生产开，开发模式与公网部署默认关', (t) => {
  assert.equal(configFor(t).autoStop, true);
  assert.equal(configFor(t, { argv: ['--dev-api'] }).autoStop, false);
  assert.equal(configFor(t, { argv: ['--host', '0.0.0.0'], env: { HOSO_ADMIN_TOKEN: 'secret' } }).autoStop, false);
});

test('autoStop 可用 HOSO_AUTO_STOP 与 --auto-stop 覆盖，非法取值报 ConfigError', (t) => {
  assert.equal(configFor(t, { env: { HOSO_AUTO_STOP: '0' } }).autoStop, false);
  assert.equal(configFor(t, { env: { HOSO_AUTO_STOP: 'off' } }).autoStop, false);
  assert.equal(configFor(t, { argv: ['--dev-api'], env: { HOSO_AUTO_STOP: 'true' } }).autoStop, true);
  assert.equal(configFor(t, { env: { HOSO_AUTO_STOP: 'true' }, argv: ['--auto-stop=false'] }).autoStop, false);
  assert.equal(configFor(t, { argv: ['--auto-stop'] }).autoStop, true);

  assert.throws(() => configFor(t, { env: { HOSO_AUTO_STOP: 'maybe' } }), (error) => {
    assert.ok(error instanceof ConfigError);
    assert.match(error.message, /HOSO_AUTO_STOP/);
    return true;
  });
  assert.throws(() => configFor(t, { argv: ['--auto-stop=maybe'] }), (error) => {
    assert.ok(error instanceof ConfigError);
    assert.match(error.message, /--auto-stop/);
    return true;
  });
});
