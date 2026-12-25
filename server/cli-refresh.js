/**
 * CLI 刷新（npm run refresh）：
 * 1) 探测本机 http://127.0.0.1:<port>/api/health（3s 超时）；
 * 2) decideRefreshRoute：
 *    - 本服务（app==='hoso-timetable' 且 dataDir 归一后一致）→ use-service：
 *      以 POST /api/refresh（Content-Type: application/json、X-Hoso-Cli: 1、body {}，
 *      有 token 带 Authorization）交给运行中的服务单飞刷新，不直接写缓存、不触手动冷却；
 *    - 连接拒绝 → run-local：创建 storage/manager/providers（不监听），init 后
 *      refresh({trigger:'cli'})；
 *    - 其他服务占用 / dataDir 不一致 → foreign-port：只报告占用并退出 1。
 * main() 返回退出码 0/1。
 */

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

import { loadConfig } from './config.js';
import { createRuntime } from './runtime.js';

export const HEALTH_APP_ID = 'hoso-timetable';
const PROBE_TIMEOUT_MS = 3_000;
const EXTRA_REFRESH_TIMEOUT_MS = 5_000;

function collectErrorCodes(error, depth = 0) {
  if (!error || depth > 6) return '';
  const codes = [];
  if (typeof error.code === 'string') codes.push(error.code);
  if (Array.isArray(error.errors)) {
    for (const item of error.errors) codes.push(collectErrorCodes(item, depth + 1));
  }
  if (error.cause) codes.push(collectErrorCodes(error.cause, depth + 1));
  return codes.join(' ').toUpperCase();
}

function normalizeDataDir(value, platform = process.platform) {
  if (typeof value !== 'string') return '';
  let text = value.trim().replace(/\\/g, '/');
  if (!text) return '';
  text = text.replace(/\/+$/, '');
  text = text.replace(/\/{2,}/g, '/');
  const windowsDrive = /^[A-Za-z]:/.test(text);
  if (platform === 'win32' || windowsDrive) text = text.toLowerCase();
  return text;
}

/**
 * 探测本机服务健康接口。
 * @returns {Promise<{state:'response', status:number, json:any, latencyMs:number} | {state:'refused'|'timeout'|'error', latencyMs:number, error?:any}>}
 */
export async function probeHealth({ port, fetchImpl = globalThis.fetch, timeoutMs = PROBE_TIMEOUT_MS, host = '127.0.0.1' } = {}) {
  const url = `http://${host}:${port}/api/health`;
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    const latencyMs = Date.now() - startedAt;
    let json = null;
    try {
      const text = await res.text();
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return {
      state: 'response',
      status: typeof res.status === 'number' ? res.status : 0,
      json,
      latencyMs,
    };
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
      return { state: 'timeout', latencyMs, error };
    }
    const codes = collectErrorCodes(error);
    if (/ECONNREFUSED/.test(codes)) return { state: 'refused', latencyMs, error };
    return { state: 'error', latencyMs, error };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 路由判定：
 * - health 为 null/undefined 或 {state:'refused'} → 'run-local'（端口无服务）；
 * - health.app === 'hoso-timetable' 且 dataDir 归一后与 config.dataDir 一致 → 'use-service'；
 * - 其他情况（别的应用、无身份、dataDir 不一致、非对象）→ 'foreign-port'。
 */
export function decideRefreshRoute(health, config = {}) {
  if (health === null || health === undefined) return 'run-local';
  if (typeof health !== 'object' || Array.isArray(health)) return 'foreign-port';
  if (health.state === 'refused') return 'run-local';
  if (health.app !== HEALTH_APP_ID) return 'foreign-port';
  const rawExpected = typeof config?.dataDir === 'string' ? config.dataDir.trim() : '';
  const rawActual = typeof health.dataDir === 'string' ? health.dataDir.trim() : '';
  const expected = normalizeDataDir(rawExpected);
  const actual = normalizeDataDir(rawActual);
  if (!expected || !actual) return 'foreign-port';
  if (expected === actual) return 'use-service';
  // 同一目录的旧/新写法（符号链接、Windows 8.3 短路径等）经 realpath 归一后仍视为本服务
  try {
    const realExpected = normalizeDataDir(fs.realpathSync.native(rawExpected));
    const realActual = normalizeDataDir(fs.realpathSync.native(rawActual));
    if (realExpected && realExpected === realActual) return 'use-service';
  } catch {
    // 路径不存在时保持 foreign-port
  }
  const expectedDb = typeof config?.dbPath === 'string' ? normalizeDataDir(config.dbPath) : '';
  const actualDb = typeof health?.dbPath === 'string' ? normalizeDataDir(health.dbPath) : '';
  if (expectedDb && actualDb && expectedDb === actualDb) return 'use-service';
  return 'foreign-port';
}

function formatMessage(error) {
  return error && typeof error.message === 'string' && error.message !== '' ? error.message : String(error);
}

async function refreshViaService({ config, fetchImpl, stdout, stderr }) {
  const url = `http://127.0.0.1:${config.port}/api/refresh`;
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-Hoso-Cli': '1',
  };
  if (typeof config.adminToken === 'string' && config.adminToken !== '') {
    headers.Authorization = `Bearer ${config.adminToken}`;
  }
  const timeoutMs = (Number.isFinite(config.requestTimeoutMs) ? config.requestTimeoutMs : 90_000) + EXTRA_REFRESH_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: '{}',
      signal: controller.signal,
    });
    const status = typeof res.status === 'number' ? res.status : 0;
    let json = null;
    try {
      const text = await res.text();
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    if (status === 200 && json && typeof json === 'object') {
      const count = Array.isArray(json.items) ? json.items.length : null;
      stdout(`[hoso-timetable] 已通过运行中的服务完成刷新${count === null ? '' : `（本周 ${count} 条）`}。`);
      return 0;
    }
    const apiError = json && typeof json === 'object' && json.error && typeof json.error === 'object' ? json.error : null;
    const message =
      apiError && typeof apiError.message === 'string' && apiError.message !== ''
        ? apiError.message
        : `服务返回 HTTP ${status}。`;
    if (status === 429 && apiError && Number.isFinite(apiError.retryAfterSec)) {
      stderr(`[hoso-timetable] ${message}（${apiError.retryAfterSec} 秒后可重试）`);
    } else {
      stderr(`[hoso-timetable] ${message}`);
    }
    return 1;
  } catch (error) {
    const reason =
      error?.name === 'AbortError' || error?.name === 'TimeoutError' ? '请求超时' : formatMessage(error);
    stderr(`[hoso-timetable] 调用运行中的服务刷新失败：${reason}`);
    return 1;
  } finally {
    clearTimeout(timer);
  }
}

async function refreshLocally({ config, fetchImpl, now, logger, stdout, stderr }) {
  const runtime = createRuntime(config, { fetchImpl, now, logger });
  try {
    await runtime.init();
    const body = await runtime.manager.refresh({ trigger: 'cli' });
    const count = body && Array.isArray(body.items) ? body.items.length : null;
    stdout(`[hoso-timetable] 刷新完成${count === null ? '' : `（本周 ${count} 条）`}。`);
    return 0;
  } catch (error) {
    const message =
      error && typeof error.message === 'string' && error.message !== ''
        ? error.message
        : '刷新失败，请稍后重试。';
    stderr(`[hoso-timetable] ${message}`);
    return 1;
  } finally {
    try {
      runtime.close();
    } catch {
      // 关闭失败不影响已返回的退出码
    }
  }
}

export async function main({
  argv = process.argv.slice(2),
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  logger = undefined,
  stdout = (line) => console.log(line),
  stderr = (line) => console.error(line),
  probeTimeoutMs = PROBE_TIMEOUT_MS,
} = {}) {
  let config;
  try {
    config = loadConfig({ argv, env });
  } catch (error) {
    stderr(`[hoso-timetable] ${formatMessage(error)}`);
    return 1;
  }

  const probe = await probeHealth({ port: config.port, fetchImpl, timeoutMs: probeTimeoutMs });
  let healthForRoute;
  if (probe.state === 'refused') healthForRoute = null;
  else if (probe.state === 'response' && probe.status === 200 && probe.json && typeof probe.json === 'object') {
    healthForRoute = probe.json;
  } else {
    healthForRoute = { app: null };
  }

  const route = decideRefreshRoute(healthForRoute, config);
  if (route === 'foreign-port') {
    stderr(
      `[hoso-timetable] 端口 ${config.port} 已被其他服务占用（不是本服务或数据目录不一致），未执行刷新。`,
    );
    return 1;
  }
  if (route === 'use-service') {
    return refreshViaService({ config, fetchImpl, stdout, stderr });
  }
  return refreshLocally({ config, fetchImpl, now, logger, stdout, stderr });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`[hoso-timetable] ${formatMessage(error)}`);
      process.exitCode = 1;
    },
  );
}
