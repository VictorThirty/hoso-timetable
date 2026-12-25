/**
 * T6 运行时装配、CLI 刷新与 doctor 的离线测试：
 * - buildFetchSchedule 组装顺序、bangumi 子预算、AniList 失败外抛；
 * - decideRefreshRoute 路由判定（use-service/run-local/foreign-port）；
 * - runDoctor 检查项、退出码、只读（仅 GET /api/health，不 POST）；
 * - CLI refresh：探测到本服务时带 X-Hoso-Cli:1 POST 且不写本地缓存；陌生服务占用退出 1；
 *   连接拒绝时本地单飞刷新（注入 fetchImpl，不联网）；
 * - createRuntime 离线装配与 index.main 错误路径不自动执行。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { loadConfig } from '../config.js';
import { ProxyAgent } from 'undici';
import { ERROR_MESSAGES, RefreshError } from '../lib/errors.js';
import { createRefreshBudget } from '../lib/fetch-json.js';
import { validateScheduleDoc } from '../lib/schema.js';
import { getWeekInfo } from '../../shared/time.js';
import { APP_VERSION, buildFetchSchedule, createRuntime } from '../runtime.js';
import { decideRefreshRoute, main as refreshMain } from '../cli-refresh.js';
import { createSqliteStorage } from '../lib/sqlite-storage.js';
import { main as doctorMain, runDoctor } from '../cli-doctor.js';
import { main as indexMain } from '../index.js';

const T0 = Date.parse('2026-12-14T19:00:00+08:00'); // 北京时间周一，周 2026-12-14

const AIRING = JSON.parse(fs.readFileSync(new URL('../../test/fixtures/anilist-airing.json', import.meta.url), 'utf8'));
const SEASONS = JSON.parse(fs.readFileSync(new URL('../../test/fixtures/anilist-seasons.json', import.meta.url), 'utf8'));
const BANGUMI = JSON.parse(fs.readFileSync(new URL('../../test/fixtures/bangumi-data.json', import.meta.url), 'utf8'));

function makeTempDir(t, prefix = 'hoso-t6-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

function silentLogger() {
  return { info() {}, warn() {}, error() {}, log() {} };
}

async function startHttpMock(t, handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      handler(req, res, body);
    });
  });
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
  return { port: server.address().port, requests };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const text = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(text);
}

async function getFreeClosedPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function fakeJsonResponse(payload, { status = 200, dateHeader = 'Mon, 14 Dec 2026 11:00:00 GMT' } = {}) {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (dateHeader) headers.set('date', dateHeader);
  return {
    status,
    headers,
    text: async () => JSON.stringify(payload),
  };
}

test('buildFetchSchedule 组装顺序：周排期→seasons→bangumi 子预算→transform，任何 AniList 失败外抛', async () => {
  const week = getWeekInfo(T0);
  const calls = [];
  let seenWeek = null;
  let seenSeasons = null;
  let seenWeekBudget = null;
  let seenBangumiBudget = null;
  let nowMsValue = T0;

  const anilist = {
    async fetchWeekSchedule({ week: w, budget }) {
      calls.push('week');
      seenWeek = w;
      seenWeekBudget = budget;
      return {
        rawSchedules: AIRING.data.Page.airingSchedules,
        requests: 2,
        fetchedAt: new Date(T0).toISOString(),
        dateHeader: 'Mon, 14 Dec 2026 11:00:00 GMT',
        clockSkewMs: 1234,
      };
    },
    async fetchSeasonMediaIds({ seasons, budget }) {
      calls.push('seasons');
      seenSeasons = seasons;
      return { mediaIds: SEASONS.data.Page.media.map((m) => m.id), requests: 1 };
    },
  };
  const bangumi = {
    async load({ budget }) {
      calls.push('bangumi');
      seenBangumiBudget = budget;
      return {
        payload: BANGUMI,
        meta: {
          mode: 'cache',
          version: '0.3.241',
          fetchedAt: '2026-12-14T10:00:00.000Z',
          fallbacks: { remote: false, cache: false, bundled: false },
        },
      };
    },
  };
  const fetchSchedule = buildFetchSchedule({ anilist, bangumi, version: '0.3.241', now: () => nowMsValue });
  const parentBudget = createRefreshBudget(55_000, () => nowMsValue);
  const result = await fetchSchedule({ week, nowMs: T0, budget: parentBudget, runId: 'run-1' });

  assert.deepEqual(calls, ['week', 'seasons', 'bangumi']);
  assert.equal(seenWeek, week);
  assert.equal(seenWeekBudget, parentBudget);
  assert.deepEqual(seenSeasons, week.seasons);
  assert.ok(seenBangumiBudget, 'bangumi 必须收到独立子预算');
  assert.notEqual(seenBangumiBudget, parentBudget);
  assert.equal(seenBangumiBudget.limitMs, 20_000, '子预算上限 20s（min(20s, 父预算剩余)）');
  assert.ok(seenBangumiBudget.deadline - T0 <= 20_000);
  assert.ok(seenBangumiBudget.deadline - T0 > 0);

  assert.equal(result.clockSkewMs, 1234);
  const validation = validateScheduleDoc(result.doc);
  assert.equal(validation.ok, true, validation.errors?.join('; '));
  assert.equal(result.doc.meta.weekStartDate, '2026-12-14');
  assert.equal(result.doc.meta.generatedAt, new Date(T0).toISOString());
  assert.equal(result.doc.meta.sources.bangumiData.mode, 'cache');
  assert.equal(result.doc.meta.sources.anilist.requests, 3);
  assert.ok(result.doc.items.length > 0);

  // 父预算剩余不足 20s 时子预算取父预算剩余
  const tightCalls = [];
  let tightBudget = null;
  const tightBangumi = {
    async load({ budget }) {
      tightCalls.push('bangumi');
      tightBudget = budget;
      return null; // bangumi 返回 null 仍生成 mode none 的 doc
    },
  };
  const tightSchedule = buildFetchSchedule({
    anilist: {
      fetchWeekSchedule: async () => ({ rawSchedules: AIRING.data.Page.airingSchedules, requests: 1, clockSkewMs: null }),
      fetchSeasonMediaIds: async () => ({ mediaIds: [1], requests: 1 }),
    },
    bangumi: tightBangumi,
    version: '0.3.241',
    now: () => T0,
  });
  const tightParent = createRefreshBudget(5_000, () => T0);
  const tightResult = await tightSchedule({ week, nowMs: T0, budget: tightParent, runId: 'run-tight' });
  assert.equal(tightCalls.length, 1);
  assert.equal(tightBudget.limitMs, 5_000);
  const tightValidation = validateScheduleDoc(tightResult.doc);
  assert.equal(tightValidation.ok, true, tightValidation.errors?.join('; '));
  assert.equal(tightResult.doc.meta.sources.bangumiData.mode, 'none');

  // 任何 AniList 失败外抛，且不再继续后续步骤
  const failCalls = [];
  let bangumiCalled = false;
  const weekFail = buildFetchSchedule({
    anilist: {
      async fetchWeekSchedule() {
        failCalls.push('week');
        throw new RefreshError('rate_limited');
      },
      async fetchSeasonMediaIds() {
        failCalls.push('seasons');
        return { mediaIds: [], requests: 0 };
      },
    },
    bangumi: {
      async load() {
        bangumiCalled = true;
        return null;
      },
    },
    version: '0.3.241',
    now: () => T0,
  });
  await assert.rejects(
    weekFail({ week, nowMs: T0, budget: createRefreshBudget(55_000, () => T0), runId: 'run-fail-1' }),
    (error) => error instanceof RefreshError && error.code === 'rate_limited',
  );
  assert.deepEqual(failCalls, ['week']);
  assert.equal(bangumiCalled, false);

  const seasonCalls = [];
  let bangumiCalled2 = false;
  const seasonFail = buildFetchSchedule({
    anilist: {
      async fetchWeekSchedule() {
        seasonCalls.push('week');
        return { rawSchedules: AIRING.data.Page.airingSchedules, requests: 1, clockSkewMs: 0 };
      },
      async fetchSeasonMediaIds() {
        seasonCalls.push('seasons');
        throw new RefreshError('graphql_errors');
      },
    },
    bangumi: {
      async load() {
        bangumiCalled2 = true;
        return null;
      },
    },
    version: '0.3.241',
    now: () => T0,
  });
  await assert.rejects(
    seasonFail({ week, nowMs: T0, budget: createRefreshBudget(55_000, () => T0), runId: 'run-fail-2' }),
    (error) => error instanceof RefreshError && error.code === 'graphql_errors',
  );
  assert.deepEqual(seasonCalls, ['week', 'seasons']);
  assert.equal(bangumiCalled2, false);
});

test('buildFetchSchedule：fetchSeasonCatalog 的 media 非数组抛 bad_payload，不静默发布空目录', async () => {
  const week = getWeekInfo(T0);
  for (const badResult of [null, undefined, {}, { media: null }, { media: 'oops' }, { media: {} }]) {
    let bangumiCalled = false;
    const fetchSchedule = buildFetchSchedule({
      anilist: {
        async fetchWeekSchedule() {
          return { rawSchedules: AIRING.data.Page.airingSchedules, requests: 1, clockSkewMs: 0 };
        },
        async fetchSeasonCatalog() {
          return badResult;
        },
      },
      bangumi: {
        async load() {
          bangumiCalled = true;
          return null;
        },
      },
      version: '0.3.241',
      now: () => T0,
    });
    await assert.rejects(
      fetchSchedule({ week, nowMs: T0, budget: createRefreshBudget(55_000, () => T0), runId: 'run-bad-catalog' }),
      (error) => error instanceof RefreshError && error.code === 'bad_payload',
    );
    assert.equal(bangumiCalled, false, 'bad_payload 应终止整轮刷新，保留旧缓存');
  }

  // 正常数组 media 走目录路径，产出非空 catalog
  const catalogMedia = SEASONS.data.Page.media.map((m) => ({
    ...m,
    type: 'ANIME',
    isAdult: false,
    title: { romaji: `Season ${m.id}`, native: null, english: null },
  }));
  let seenMedia = null;
  const fetchSchedule = buildFetchSchedule({
    anilist: {
      async fetchWeekSchedule() {
        return { rawSchedules: AIRING.data.Page.airingSchedules, requests: 1, clockSkewMs: 0 };
      },
      async fetchSeasonCatalog({ seasons, budget }) {
        seenMedia = catalogMedia;
        return { media: seenMedia, requests: 1 };
      },
    },
    bangumi: { async load() { return null; } },
    version: '0.3.241',
    now: () => T0,
  });
  const result = await fetchSchedule({
    week,
    nowMs: T0,
    budget: createRefreshBudget(55_000, () => T0),
    runId: 'run-ok-catalog',
  });
  assert.equal(seenMedia, catalogMedia);
  assert.ok(Array.isArray(result.doc.catalog) && result.doc.catalog.length > 0);
  const validation = validateScheduleDoc(result.doc);
  assert.equal(validation.ok, true, validation.errors?.join('; '));
});

test('decideRefreshRoute：本服务旧/新 dataDir→use-service；连接拒绝→run-local；其他 app 占端口→foreign-port', () => {
  const config = { dataDir: 'C:\\Users\\Victor\\AppData\\Local\\HosoTimetable', port: 8787 };

  // 本服务、同一 dataDir（Windows 反斜杠）→ use-service
  assert.equal(
    decideRefreshRoute({ app: 'hoso-timetable', dataDir: 'C:\\Users\\Victor\\AppData\\Local\\HosoTimetable' }, config),
    'use-service',
  );
  // 旧/新写法（正斜杠、盘符大小写、尾斜杠）归一后仍为同一目录 → use-service
  assert.equal(
    decideRefreshRoute({ app: 'hoso-timetable', dataDir: 'c:/users/victor/appdata/local/hosotimetable/' }, config),
    'use-service',
  );
  assert.equal(
    decideRefreshRoute({ app: 'hoso-timetable', dataDir: 'C:\\Users\\Victor\\AppData\\Local\\HosoTimetable\\\\' }, config),
    'use-service',
  );

  // 连接拒绝（null 或 refused 状态）→ run-local
  assert.equal(decideRefreshRoute(null, config), 'run-local');
  assert.equal(decideRefreshRoute(undefined, config), 'run-local');
  assert.equal(decideRefreshRoute({ state: 'refused' }, config), 'run-local');

  // 其他 app / 无身份 / 非对象 / 数据目录不一致 → foreign-port（不误杀/不覆盖）
  assert.equal(decideRefreshRoute({ app: 'other-app', dataDir: config.dataDir }, config), 'foreign-port');
  assert.equal(decideRefreshRoute({}, config), 'foreign-port');
  assert.equal(decideRefreshRoute({ app: 'hoso-timetable' }, config), 'foreign-port');
  assert.equal(
    decideRefreshRoute({ app: 'hoso-timetable', dataDir: 'D:\\Other\\HosoTimetable' }, config),
    'foreign-port',
  );
  assert.equal(decideRefreshRoute('not-an-object', config), 'foreign-port');
  assert.equal(decideRefreshRoute(500, config), 'foreign-port');
});

test('doctor 项与退出码：dist/数据目录空间/health/端口/AniList/jsDelivr/代理/时钟偏差；只读', { timeout: 20000 }, async (t) => {
  const tmp = makeTempDir(t, 'hoso-doctor-');
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const distDir = path.join(tmp, 'dist');
  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html></html>', 'utf8');

  let healthPort = 0;
  let healthPayload = null;
  const mock = await startHttpMock(t, (req, res) => {
    if (req.method === 'GET' && req.url === '/api/health') {
      sendJson(res, 200, healthPayload);
      return;
    }
    sendJson(res, 404, { error: { code: 'not_found', message: 'no', runId: null } });
  });
  healthPort = mock.port;
  healthPayload = {
    app: 'hoso-timetable',
    version: APP_VERSION,
    pid: process.pid,
    port: healthPort,
    dataDir,
    cache: { state: 'ok', generatedAt: '2026-12-14T11:00:00.000Z', weekStartDate: '2026-12-14', isStale: false },
  };

  const config = loadConfig({ argv: ['--data-dir', dataDir], env: {}, platform: 'win32' });
  config.port = healthPort;
  config.distDir = distDir;

  const baseDeps = {
    platform: 'win32',
    serviceInspector: async () => ({
      platformSupported: true,
      installState: true,
      mainTask: true,
      watchdogTask: true,
      startupShortcut: false,
    }),
    probeAniList: async () => ({ ok: true, latencyMs: 120, clockSkewMs: 800, dateHeader: 'Mon, 14 Dec 2026 11:00:00 GMT' }),
    probeJsDelivr: async () => ({ ok: true, latencyMs: 45, dateHeader: 'Mon, 14 Dec 2026 11:00:00 GMT' }),
    freeBytes: 5 * 1024 * 1024 * 1024,
    now: () => T0,
  };

  const result = await runDoctor(config, baseDeps);
  const byId = new Map(result.checks.map((check) => [check.id, check]));
  assert.deepEqual(
    result.checks.map((check) => check.id),
    ['node', 'projectRoot', 'dist', 'service', 'health', 'port', 'dataDir', 'anilist', 'jsdelivr', 'proxy', 'clock'],
  );
  for (const check of result.checks) {
    assert.ok(['OK', 'WARN', 'FAIL'].includes(check.status), `非法状态：${check.status}`);
    assert.equal(typeof check.message, 'string');
    assert.ok(check.message.length > 0);
    if (check.advice !== undefined) assert.equal(typeof check.advice, 'string');
  }
  assert.equal(result.exitCode, 0);
  assert.equal(result.checks.some((check) => check.status === 'FAIL'), false);
  assert.equal(byId.get('node').status, 'OK');
  assert.equal(byId.get('projectRoot').status, 'OK');
  assert.equal(byId.get('dist').status, 'OK');
  assert.equal(byId.get('service').status, 'OK');
  assert.equal(byId.get('health').status, 'OK');
  assert.equal(byId.get('port').status, 'OK');
  assert.ok(byId.get('port').message.includes(String(healthPort)));
  assert.equal(byId.get('dataDir').status, 'OK');
  assert.equal(byId.get('anilist').status, 'OK');
  assert.ok(byId.get('anilist').message.includes('120'));
  assert.equal(byId.get('jsdelivr').status, 'OK');
  assert.ok(byId.get('jsdelivr').message.includes('45'));
  assert.equal(byId.get('proxy').status, 'OK');
  assert.ok(byId.get('proxy').message.includes('未启用'));
  assert.equal(byId.get('clock').status, 'OK');

  // 只读：仅 GET /api/health，绝不 POST /api/refresh
  assert.ok(mock.requests.length >= 1);
  for (const req of mock.requests) {
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/api/health');
  }
  assert.equal(mock.requests.some((req) => req.method === 'POST'), false);

  // 代理启用：只输出“已启用/未启用”，绝不泄露带凭据的 URL
  const proxyConfig = {
    ...config,
    proxyUrl: 'http://user:pass@proxy.example:8080',
  };
  const proxyResult = await runDoctor(proxyConfig, baseDeps);
  const proxyCheck = proxyResult.checks.find((check) => check.id === 'proxy');
  assert.equal(proxyCheck.status, 'OK');
  assert.ok(proxyCheck.message.includes('已启用'));
  const serialized = JSON.stringify(proxyResult);
  assert.ok(!serialized.includes('user:pass'));
  assert.ok(!serialized.includes('proxy.example'));

  // 时钟偏差 > 5 分钟 → WARN（仍无 FAIL → 退出码 0）
  const skewResult = await runDoctor(config, {
    ...baseDeps,
    probeAniList: async () => ({ ok: true, latencyMs: 100, clockSkewMs: 600_000 }),
  });
  assert.equal(skewResult.checks.find((check) => check.id === 'clock').status, 'WARN');
  assert.equal(skewResult.exitCode, 0);

  // 数据目录可用空间不足 250MB → WARN
  const spaceResult = await runDoctor(config, { ...baseDeps, freeBytes: 100 * 1024 * 1024 });
  const dataDirCheck = spaceResult.checks.find((check) => check.id === 'dataDir');
  assert.equal(dataDirCheck.status, 'WARN');
  assert.equal(spaceResult.exitCode, 0);

  // 未安装常驻服务 / 非 Windows → WARN，不 FAIL
  const notInstalled = await runDoctor(config, {
    ...baseDeps,
    serviceInspector: async () => ({
      platformSupported: true,
      installState: false,
      mainTask: false,
      watchdogTask: false,
      startupShortcut: false,
    }),
  });
  assert.equal(notInstalled.checks.find((check) => check.id === 'service').status, 'WARN');
  assert.equal(notInstalled.exitCode, 0);
  const nonWindows = await runDoctor(config, {
    ...baseDeps,
    serviceInspector: async () => ({
      platformSupported: false,
      installState: false,
      mainTask: false,
      watchdogTask: false,
      startupShortcut: false,
    }),
  });
  assert.equal(nonWindows.checks.find((check) => check.id === 'service').status, 'WARN');
  assert.equal(nonWindows.exitCode, 0);

  // FAIL：dist 缺失（非 devApi）→ 退出码 1
  const distMissing = await runDoctor({ ...config, distDir: path.join(tmp, 'no-dist') }, baseDeps);
  assert.equal(distMissing.exitCode, 1);
  const distCheck = distMissing.checks.find((check) => check.id === 'dist');
  assert.equal(distCheck.status, 'FAIL');
  assert.ok(distCheck.advice.includes('npm run build'));

  // FAIL：AniList 连通失败
  const anilistFail = await runDoctor(config, {
    ...baseDeps,
    probeAniList: async () => {
      throw new RefreshError('network_unreachable');
    },
  });
  assert.equal(anilistFail.exitCode, 1);
  const anilistCheck = anilistFail.checks.find((check) => check.id === 'anilist');
  assert.equal(anilistCheck.status, 'FAIL');
  assert.ok(anilistCheck.message.includes(ERROR_MESSAGES.network_unreachable));

  // FAIL：jsDelivr 连通失败
  const jsdelivrFail = await runDoctor(config, {
    ...baseDeps,
    probeJsDelivr: async () => {
      throw new Error('boom');
    },
  });
  assert.equal(jsdelivrFail.exitCode, 1);
  assert.equal(jsdelivrFail.checks.find((check) => check.id === 'jsdelivr').status, 'FAIL');

  // FAIL：Node 版本过低
  const nodeFail = await runDoctor(config, { ...baseDeps, nodeVersion: '18.20.0' });
  assert.equal(nodeFail.exitCode, 1);
  assert.equal(nodeFail.checks.find((check) => check.id === 'node').status, 'FAIL');

  // FAIL：数据目录不可写（路径指向普通文件）
  const notDir = path.join(tmp, 'not-a-dir');
  fs.writeFileSync(notDir, 'x', 'utf8');
  const dataFail = await runDoctor({ ...config, dataDir: notDir }, baseDeps);
  assert.equal(dataFail.exitCode, 1);
  assert.equal(dataFail.checks.find((check) => check.id === 'dataDir').status, 'FAIL');

  // FAIL：端口被其他应用占用（health 身份不符）
  const foreign = await startHttpMock(t, (req, res) => sendJson(res, 200, { app: 'other-app' }));
  const foreignResult = await runDoctor({ ...config, port: foreign.port }, baseDeps);
  assert.equal(foreignResult.exitCode, 1);
  assert.equal(foreignResult.checks.find((check) => check.id === 'port').status, 'FAIL');
  assert.equal(foreignResult.checks.find((check) => check.id === 'health').status !== 'OK', true);
  assert.equal(foreign.requests.some((req) => req.method === 'POST'), false);

  // 端口空闲（连接拒绝）→ health WARN、port OK，不 FAIL
  const closedPort = await getFreeClosedPort();
  const idleResult = await runDoctor({ ...config, port: closedPort }, baseDeps);
  assert.equal(idleResult.exitCode, 0);
  assert.equal(idleResult.checks.find((check) => check.id === 'port').status, 'OK');
  assert.ok(idleResult.checks.find((check) => check.id === 'port').message.includes('空闲'));
  assert.equal(idleResult.checks.find((check) => check.id === 'health').status, 'WARN');

  // health 缓存 missing → health WARN（非 FAIL）
  healthPayload = { ...healthPayload, cache: { state: 'missing', generatedAt: null, weekStartDate: null, isStale: true } };
  const missingCache = await runDoctor(config, baseDeps);
  assert.equal(missingCache.checks.find((check) => check.id === 'health').status, 'WARN');
  assert.equal(missingCache.exitCode, 0);
  healthPayload = { ...healthPayload, cache: { state: 'ok', generatedAt: '2026-12-14T11:00:00.000Z', weekStartDate: '2026-12-14', isStale: false } };

  // doctor CLI 输出 [OK]/[WARN]/[FAIL] 与退出码
  const okOut = [];
  const okErr = [];
  const okCode = await doctorMain({
    argv: ['--data-dir', dataDir],
    env: { HOSO_PORT: String(healthPort) },
    stdout: (line) => okOut.push(String(line)),
    stderr: (line) => okErr.push(String(line)),
    deps: { ...baseDeps, distDir },
  });
  assert.equal(okCode, 0);
  assert.ok(okOut.join('\n').includes('[OK]'));
  assert.ok(!okOut.join('\n').includes('[FAIL]'));
  assert.equal(okErr.length, 0);

  const failOut = [];
  const failErr = [];
  const failCode = await doctorMain({
    argv: ['--data-dir', dataDir],
    env: { HOSO_PORT: String(healthPort) },
    stdout: (line) => failOut.push(String(line)),
    stderr: (line) => failErr.push(String(line)),
    deps: {
      ...baseDeps,
      distDir,
      probeAniList: async () => {
        throw new RefreshError('timeout');
      },
    },
  });
  assert.equal(failCode, 1);
  assert.ok(failErr.join('\n').includes('[FAIL]'));
});

test('doctor 默认 jsDelivr 探针在配置 proxyUrl 时把 ProxyAgent dispatcher 传给 HEAD 请求，未配置时不传', { timeout: 15000 }, async (t) => {
  const tmp = makeTempDir(t, 'hoso-doctor-proxy-');
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const distDir = path.join(tmp, 'dist');
  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html></html>', 'utf8');

  const config = loadConfig({ argv: ['--data-dir', dataDir], env: {}, platform: 'win32' });
  config.distDir = distDir;
  config.proxyUrl = 'http://user:pass@proxy.example:8080';

  const captured = [];
  const fakeFetch = async (url, init = {}) => {
    captured.push({
      url: String(url),
      method: init.method,
      dispatcher: init.dispatcher,
      accept: init.headers?.Accept ?? init.headers?.accept,
    });
    return { status: 200, headers: new Headers({ date: 'Mon, 14 Dec 2026 11:00:00 GMT' }) };
  };

  // 不注入 probeJsDelivr：走默认探针；fetchImpl 只记录 HEAD 请求，不访问网络
  const deps = {
    platform: 'win32',
    serviceInspector: async () => ({
      platformSupported: true,
      installState: true,
      mainTask: true,
      watchdogTask: true,
      startupShortcut: false,
    }),
    probeHealth: async (cfg) => ({
      state: 'response',
      status: 200,
      latencyMs: 3,
      json: {
        app: 'hoso-timetable',
        version: APP_VERSION,
        pid: process.pid,
        port: cfg.port,
        dataDir,
        cache: { state: 'ok', generatedAt: '2026-12-14T11:00:00.000Z', weekStartDate: '2026-12-14', isStale: false },
      },
    }),
    probeAniList: async () => ({ ok: true, latencyMs: 100, clockSkewMs: 0, dateHeader: 'Mon, 14 Dec 2026 11:00:00 GMT' }),
    fetchImpl: fakeFetch,
    freeBytes: 5 * 1024 * 1024 * 1024,
    now: () => T0,
  };

  const proxied = await runDoctor(config, deps);
  assert.equal(proxied.exitCode, 0);
  const proxiedCheck = proxied.checks.find((check) => check.id === 'jsdelivr');
  assert.equal(proxiedCheck.status, 'OK');
  assert.ok(proxiedCheck.message.includes('代理'));
  assert.equal(captured.length, 1);
  assert.match(captured[0].url, /^https:\/\/cdn\.jsdelivr\.net\/npm\/bangumi-data@[^/]+\/dist\/data\.json$/);
  assert.equal(captured[0].method, 'HEAD');
  assert.ok(
    captured[0].dispatcher instanceof ProxyAgent,
    '配置 proxyUrl 时默认 jsDelivr 探测必须带 undici ProxyAgent dispatcher',
  );
  // 不泄露代理 URL/凭据
  const serialized = JSON.stringify(proxied);
  assert.ok(!serialized.includes('user:pass'));
  assert.ok(!serialized.includes('proxy.example'));

  // 未配置代理：不传 dispatcher
  captured.length = 0;
  const direct = await runDoctor({ ...config, proxyUrl: '' }, deps);
  assert.equal(direct.exitCode, 0);
  assert.equal(direct.checks.find((check) => check.id === 'jsdelivr').status, 'OK');
  assert.equal(captured.length, 1);
  assert.equal(captured[0].dispatcher, undefined);
});

test('CLI refresh 探测到本服务时带 X-Hoso-Cli:1 POST 而不是直接写缓存且不触手动冷却；端口被陌生服务占用时退出 1', { timeout: 15000 }, async (t) => {
  const dataDir = makeTempDir(t, 'hoso-cli-use-');
  let mockPort = 0;
  let healthMode = 'own';
  let otherDataDir = path.join(dataDir, 'other');
  const mock = await startHttpMock(t, (req, res) => {
    if (req.method === 'GET' && req.url === '/api/health') {
      if (healthMode === 'own') {
        sendJson(res, 200, { app: 'hoso-timetable', version: APP_VERSION, port: mockPort, dataDir, cache: { state: 'ok' } });
      } else if (healthMode === 'other-app') {
        sendJson(res, 200, { app: 'some-other-service', dataDir });
      } else {
        sendJson(res, 200, { app: 'hoso-timetable', dataDir: otherDataDir });
      }
      return;
    }
    if (req.method === 'POST' && req.url === '/api/refresh') {
      sendJson(res, 200, {
        meta: { weekStartDate: '2026-12-14' },
        items: [{ airingId: 1 }, { airingId: 2 }],
        serverNow: '2026-12-14T11:00:00.000Z',
      });
      return;
    }
    sendJson(res, 404, { error: { code: 'not_found', message: 'no', runId: null } });
  });
  mockPort = mock.port;

  // 1) 本服务在运行：只发 GET health + POST refresh（带 X-Hoso-Cli:1 / 可选 Bearer），不写本地缓存
  const out = [];
  const err = [];
  const code = await refreshMain({
    argv: ['--data-dir', dataDir, '--port', String(mockPort)],
    env: { HOSO_ADMIN_TOKEN: 'tok-abc-123' },
    fetchImpl: globalThis.fetch,
    stdout: (line) => out.push(String(line)),
    stderr: (line) => err.push(String(line)),
  });
  assert.equal(code, 0, `stderr: ${err.join('\n')}`);
  assert.equal(err.length, 0);
  assert.ok(out.join('\n').includes('刷新'));
  assert.deepEqual(
    mock.requests.map((req) => `${req.method} ${req.url}`),
    ['GET /api/health', 'POST /api/refresh'],
  );
  const post = mock.requests[1];
  assert.equal(post.headers['x-hoso-cli'], '1');
  assert.match(post.headers['content-type'] ?? '', /^application\/json/);
  assert.equal(post.headers.authorization, 'Bearer tok-abc-123');
  assert.equal(post.body, '{}');
  assert.ok(!out.join('\n').includes('tok-abc-123'));
  assert.ok(!err.join('\n').includes('tok-abc-123'));
  // 不直接写本地缓存（未创建 data/schedule.json）
  assert.equal(fs.existsSync(path.join(dataDir, 'data', 'schedule.json')), false);

  // 无 token 时不带 Authorization 头
  mock.requests.length = 0;
  const codeNoToken = await refreshMain({
    argv: ['--data-dir', dataDir, '--port', String(mockPort)],
    env: {},
    fetchImpl: globalThis.fetch,
    stdout: () => {},
    stderr: (line) => err.push(String(line)),
  });
  assert.equal(codeNoToken, 0);
  assert.equal(mock.requests[1].headers.authorization, undefined);

  // 2) 陌生服务占用端口 → 退出 1，不 POST，不写缓存
  healthMode = 'other-app';
  mock.requests.length = 0;
  const foreignOut = [];
  const foreignErr = [];
  const foreignCode = await refreshMain({
    argv: ['--data-dir', dataDir, '--port', String(mockPort)],
    env: {},
    fetchImpl: globalThis.fetch,
    stdout: (line) => foreignOut.push(String(line)),
    stderr: (line) => foreignErr.push(String(line)),
  });
  assert.equal(foreignCode, 1);
  assert.ok(foreignErr.join('\n').includes('占用'));
  assert.deepEqual(mock.requests.map((req) => req.method), ['GET']);
  assert.equal(fs.existsSync(path.join(dataDir, 'data', 'schedule.json')), false);

  // 3) 同为本应用但 dataDir 不一致 → 同样视为占用，不向它发刷新
  healthMode = 'own-other-dir';
  mock.requests.length = 0;
  const otherErr = [];
  const otherCode = await refreshMain({
    argv: ['--data-dir', dataDir, '--port', String(mockPort)],
    env: {},
    fetchImpl: globalThis.fetch,
    stdout: () => {},
    stderr: (line) => otherErr.push(String(line)),
  });
  assert.equal(otherCode, 1);
  assert.deepEqual(mock.requests.map((req) => req.method), ['GET']);

  // 4) 连接拒绝 → 本地单飞刷新（注入 fetchImpl，不联网），status.trigger === 'cli'
  const localDir = makeTempDir(t, 'hoso-cli-local-');
  const closedPort = await getFreeClosedPort();
  const fetchCalls = [];
  const refusedError = () =>
    Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1'), { code: 'ECONNREFUSED' }),
    });
  const fakeFetch = async (url, init = {}) => {
    fetchCalls.push({ url: String(url), method: init.method ?? 'GET' });
    // 本机 health 探测端口无监听 → 连接拒绝，走 run-local
    if (String(url).startsWith('http://127.0.0.1:')) throw refusedError();
    if (String(url).includes('cdn.jsdelivr.net')) return fakeJsonResponse(BANGUMI);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    const query = body && typeof body.query === 'string' ? body.query : '';
    if (query.includes('airingSchedules')) return fakeJsonResponse(AIRING);
    if (query.includes('media(season')) return fakeJsonResponse(SEASONS);
    return fakeJsonResponse({ data: { Page: { media: [{ id: 1 }] } } });
  };
  const localOut = [];
  const localErr = [];
  const localCode = await refreshMain({
    argv: ['--data-dir', localDir, '--port', String(closedPort)],
    env: {},
    fetchImpl: fakeFetch,
    now: () => T0,
    logger: silentLogger(),
    stdout: (line) => localOut.push(String(line)),
    stderr: (line) => localErr.push(String(line)),
  });
  assert.equal(localCode, 0, `stderr: ${localErr.join('\n')}`);
  assert.equal(localErr.length, 0);
  assert.ok(localOut.join('\n').includes('刷新完成'));
  assert.ok(fetchCalls.some((call) => call.method === 'POST'));
  assert.ok(fetchCalls.some((call) => call.url.includes('cdn.jsdelivr.net')));
  const schedulePath = path.join(localDir, 'data', 'schedule.json');
  assert.equal(fs.existsSync(schedulePath), false, '运行时不再写旧 schedule.json');
  assert.equal(fs.existsSync(path.join(localDir, 'data', 'status.json')), false);
  const sqlite = createSqliteStorage({ dataDir: localDir });
  try {
    const loaded = sqlite.loadCache();
    assert.equal(loaded.state, 'ok');
    const doc = loaded.doc;
    const validation = validateScheduleDoc(doc);
    assert.equal(validation.ok, true, validation.errors?.join('; '));
    assert.equal(doc.meta.weekStartDate, '2026-12-14');
    const status = sqlite.loadStatus();
    assert.equal(status.trigger, 'cli');
    assert.equal(status.lastOk, true);
  } finally {
    sqlite.close();
  }

  // 5) 本地刷新失败（graphql_errors 不重试）→ 退出 1，不写缓存
  const failDir = makeTempDir(t, 'hoso-cli-fail-');
  const failPort = await getFreeClosedPort();
  const failErr = [];
  const graphqlFailFetch = async (url) => {
    if (String(url).startsWith('http://127.0.0.1:')) {
      throw Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1'), { code: 'ECONNREFUSED' }),
      });
    }
    if (String(url).includes('cdn.jsdelivr.net')) return fakeJsonResponse(BANGUMI);
    return fakeJsonResponse({ errors: [{ message: 'upstream says no' }] });
  };
  const failCode = await refreshMain({
    argv: ['--data-dir', failDir, '--port', String(failPort)],
    env: {},
    fetchImpl: graphqlFailFetch,
    now: () => T0,
    logger: silentLogger(),
    stdout: () => {},
    stderr: (line) => failErr.push(String(line)),
  });
  assert.equal(failCode, 1);
  assert.ok(failErr.join('\n').includes(ERROR_MESSAGES.graphql_errors));
  assert.equal(fs.existsSync(path.join(failDir, 'data', 'schedule.json')), false);
  const failSqlite = createSqliteStorage({ dataDir: failDir });
  try {
    assert.equal(failSqlite.loadCache().state, 'missing');
  } finally {
    failSqlite.close();
  }
});

test('createRuntime 离线装配（不 listen）；index.main 配置错误返回退出码且不自动执行', async (t) => {
  const dataDir = makeTempDir(t, 'hoso-runtime-');
  const config = loadConfig({ argv: ['--data-dir', dataDir], env: {}, platform: 'win32' });
  const runtime = createRuntime(config, {
    fetchImpl: async () => {
      throw new Error('offline');
    },
    now: () => T0,
    logger: silentLogger(),
  });
  t.after(() => {
    runtime.close();
  });
  assert.equal(typeof runtime.app, 'function');
  assert.equal(typeof runtime.manager.init, 'function');
  assert.equal(typeof runtime.manager.refresh, 'function');
  assert.equal(typeof runtime.manager.getSnapshot, 'function');
  assert.equal(typeof runtime.scheduler.start, 'function');
  assert.equal(typeof runtime.scheduler.check, 'function');
  assert.equal(typeof runtime.init, 'function');

  await runtime.init();
  const health = runtime.manager.getHealth(T0);
  assert.equal(health.app, 'hoso-timetable');
  assert.equal(health.version, APP_VERSION);
  assert.equal(health.dataDir, dataDir);
  assert.equal(health.port, config.port);
  assert.equal(health.host, config.host);
  assert.equal(health.cache.state, 'missing');
  const snapshot = runtime.manager.getSnapshot(T0);
  assert.equal(snapshot.status, 503);
  assert.equal(snapshot.body.error.code, 'no_cache');

  // index.main：非法配置打印中文并返回非 0 退出码（不监听、不调用 process.exit）
  const errs = [];
  const badCode = await indexMain({
    argv: ['--data-dir', dataDir, '--port', '80'],
    env: {},
    stderr: (line) => errs.push(String(line)),
  });
  assert.equal(badCode, 1);
  assert.ok(errs.join('\n').includes('端口无效'));

  // cli-doctor main 配置错误同样返回 1 并打印中文
  const doctorErrs = [];
  const doctorBadCode = await doctorMain({
    argv: ['--data-dir', dataDir, '--port', 'abc'],
    env: {},
    stdout: () => {},
    stderr: (line) => doctorErrs.push(String(line)),
  });
  assert.equal(doctorBadCode, 1);
  assert.ok(doctorErrs.join('\n').includes('端口无效'));
  runtime.close();
});
