/**
 * 只读诊断（npm run doctor，§6.3）：
 * Node 版本、项目路径、dist 是否存在、后台常驻任务/启动项、health 身份/版本/缓存状态、
 * 端口占用者、数据目录可写与可用空间（>=250MB）、AniList 极简查询延迟、jsDelivr HEAD 延迟、
 * 是否启用代理（只输出“已启用/未启用”，不输出 URL）、本机时钟与响应 Date 偏差（>5 分钟告警）。
 *
 * - 逐项返回 {id,status:'OK'|'WARN'|'FAIL',message,advice?}；存在 FAIL 时 exitCode=1，否则 0。
 * - 绝不调用 POST /api/refresh、不修改配置；AniList/jsDelivr/health/服务检测均可注入以便离线测试。
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { loadConfig } from './config.js';
import { createFetchJson, createRefreshBudget } from './lib/fetch-json.js';
import { ERROR_MESSAGES, RefreshError } from './lib/errors.js';
import { createProxyDispatcher } from './lib/proxy.js';
import { createAniListProvider } from './providers/anilist.js';
import { readBangumiVersion } from './providers/bangumi-data.js';
import { APP_VERSION } from './runtime.js';
import { HEALTH_APP_ID, probeHealth } from './cli-refresh.js';

const MIN_NODE_VERSION = [22, 13, 0];
const MIN_FREE_BYTES = 250 * 1024 * 1024;
const CLOCK_SKEW_WARN_MS = 300_000;
const PROBE_TIMEOUT_MS = 15_000;
const execFileAsync = promisify(execFile);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseVersion(text) {
  if (typeof text !== 'string') return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(text.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function versionAtLeast(parts, minimum) {
  if (!parts) return false;
  for (let i = 0; i < 3; i += 1) {
    if (parts[i] > minimum[i]) return true;
    if (parts[i] < minimum[i]) return false;
  }
  return true;
}

function describeError(error) {
  if (error instanceof RefreshError || (error && typeof error === 'object' && typeof error.code === 'string')) {
    const message = ERROR_MESSAGES[error.code];
    if (message) return message;
  }
  return '请求失败，请检查网络或代理。';
}

/** 默认服务检测：读 install-state/启动文件夹，Windows 上用 PowerShell 查询两个计划任务。 */
async function defaultServiceInspector(config, { platform = process.platform, env = process.env } = {}) {
  let installState = false;
  try {
    installState = fs.existsSync(path.join(config.dataDir, 'install-state.json'));
  } catch {
    installState = false;
  }
  if (platform !== 'win32') {
    return { platformSupported: false, installState, mainTask: false, watchdogTask: false, startupShortcut: false };
  }

  let startupShortcut = false;
  try {
    const appData = env?.APPDATA || process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    startupShortcut = fs.existsSync(
      path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'HosoTimetable.lnk'),
    );
  } catch {
    startupShortcut = false;
  }

  let mainTask = false;
  let watchdogTask = false;
  try {
    const script =
      "$m = [bool](Get-ScheduledTask -TaskName 'HosoTimetable' -ErrorAction SilentlyContinue); " +
      "$w = [bool](Get-ScheduledTask -TaskName 'HosoTimetable-Watchdog' -ErrorAction SilentlyContinue); " +
      "@{ main = $m; watchdog = $w } | ConvertTo-Json -Compress";
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 8000, windowsHide: true },
    );
    const parsed = JSON.parse(String(stdout).trim() || '{}');
    mainTask = parsed.main === true;
    watchdogTask = parsed.watchdog === true;
  } catch {
    mainTask = false;
    watchdogTask = false;
  }
  return { platformSupported: true, installState, mainTask, watchdogTask, startupShortcut };
}

async function defaultAniListProbe(config, deps, nowFn) {
  const { dispatcher } = createProxyDispatcher(config.proxyUrl ?? '');
  const { fetchJson } = createFetchJson({
    fetchImpl: deps.fetchImpl,
    now: nowFn,
    ...(dispatcher ? { dispatcher } : {}),
  });
  const anilist = createAniListProvider({ fetchJson, endpoint: deps.anilistEndpoint, now: nowFn });
  const budget = createRefreshBudget(PROBE_TIMEOUT_MS, nowFn);
  return anilist.probe({ budget });
}

async function defaultJsDelivrProbe(config, deps, nowFn) {
  const version = readBangumiVersion(config.projectRoot);
  const url = `https://cdn.jsdelivr.net/npm/bangumi-data@${encodeURIComponent(version)}/dist/data.json`;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const { dispatcher } = createProxyDispatcher(config.proxyUrl ?? '');
  const startedAt = nowFn();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const init = {
      method: 'HEAD',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    };
    // 配置代理时与 AniList 探针一致走 undici ProxyAgent；未启用时不传 dispatcher
    if (dispatcher) init.dispatcher = dispatcher;
    const res = await fetchImpl(url, init);
    const latencyMs = Math.max(0, nowFn() - startedAt);
    const status = typeof res.status === 'number' ? res.status : 0;
    let dateHeader = null;
    try {
      dateHeader = typeof res.headers?.get === 'function' ? res.headers.get('date') : null;
    } catch {
      dateHeader = null;
    }
    if (status >= 200 && status < 400) return { ok: true, status, latencyMs, dateHeader };
    return { ok: false, status, latencyMs, dateHeader };
  } finally {
    clearTimeout(timer);
  }
}

function readFreeBytes(dataDir, deps) {
  if (typeof deps.freeBytes === 'number' && Number.isFinite(deps.freeBytes)) return deps.freeBytes;
  if (typeof deps.freeBytes === 'function') {
    try {
      const value = deps.freeBytes(dataDir);
      return Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  }
  try {
    if (typeof fs.statfsSync === 'function') {
      const stat = fs.statfsSync(dataDir);
      const available = Number(stat.bavail) * Number(stat.bsize);
      return Number.isFinite(available) ? available : null;
    }
  } catch {
    return null;
  }
  return null;
}

async function checkDataDir(config, deps, platform) {
  const dataDir = config.dataDir;
  let writable = false;
  const probePath = path.join(
    typeof dataDir === 'string' && dataDir !== '' ? dataDir : os.tmpdir(),
    `.doctor-write-test-${process.pid}-${Date.now()}`,
  );
  try {
    await fs.promises.mkdir(dataDir, { recursive: true });
    await fs.promises.writeFile(probePath, 'ok', 'utf8');
    await fs.promises.unlink(probePath);
    writable = true;
  } catch {
    writable = false;
    try {
      await fs.promises.unlink(probePath);
    } catch {
      // 清理失败忽略
    }
  }
  if (!writable) {
    return {
      id: 'dataDir',
      status: 'FAIL',
      message: `数据目录不可写：${dataDir}`,
      advice: '检查目录权限，或通过 HOSO_DATA_DIR 指定可写目录。',
    };
  }
  void platform;
  const freeBytes = readFreeBytes(dataDir, deps);
  if (freeBytes !== null && freeBytes < MIN_FREE_BYTES) {
    return {
      id: 'dataDir',
      status: 'WARN',
      message: `数据目录可用空间不足 250MB（约 ${Math.round(freeBytes / (1024 * 1024))}MB）：${dataDir}`,
      advice: '清理磁盘空间后重试。',
    };
  }
  const freeText = freeBytes === null ? '' : `，可用空间约 ${Math.round(freeBytes / (1024 * 1024))}MB`;
  return { id: 'dataDir', status: 'OK', message: `数据目录可写${freeText}：${dataDir}` };
}

/**
 * 只读诊断。deps 可注入：serviceInspector、probeHealth、probeAniList、probeJsDelivr、
 * freeBytes、nodeVersion、platform、now、fetchImpl、distDir、env。
 */
export async function runDoctor(config, deps = {}) {
  const checks = [];
  const add = (id, status, message, advice) => {
    const entry = { id, status, message };
    if (typeof advice === 'string' && advice !== '') entry.advice = advice;
    checks.push(entry);
  };
  const nowFn =
    typeof deps.now === 'function'
      ? deps.now
      : Number.isFinite(deps.now)
        ? () => deps.now
        : Date.now;
  const platform = deps.platform ?? process.platform;

  // 1) Node 版本
  const nodeVersion = deps.nodeVersion ?? process.versions.node;
  const nodeParts = parseVersion(String(nodeVersion));
  if (versionAtLeast(nodeParts, MIN_NODE_VERSION)) {
    add('node', 'OK', `Node.js ${nodeVersion}（要求 >= 22.13）。`);
  } else {
    add('node', 'FAIL', `Node.js ${nodeVersion} 版本过低（要求 >= 22.13）。`, '升级 Node.js 到 22.13 或更高版本。');
  }

  // 2) 项目路径
  let projectOk = false;
  try {
    projectOk = fs.statSync(config.projectRoot).isDirectory();
  } catch {
    projectOk = false;
  }
  if (projectOk) add('projectRoot', 'OK', `项目路径：${config.projectRoot}`);
  else add('projectRoot', 'FAIL', `项目路径不存在：${config.projectRoot}`, '检查安装目录或重新部署项目。');

  // 3) dist 是否存在
  const distDir = typeof deps.distDir === 'string' && deps.distDir !== '' ? deps.distDir : config.distDir;
  const distIndex = path.join(distDir, 'index.html');
  if (fs.existsSync(distIndex)) {
    add('dist', 'OK', `前端构建产物存在：${distDir}`);
  } else if (config.devApi) {
    add('dist', 'WARN', '未找到前端构建产物（--dev-api 模式由 Vite 提供前端）。');
  } else {
    add('dist', 'FAIL', '未找到前端构建产物 dist/index.html。', '请先运行 npm run build 构建前端。');
  }

  // 4) 后台常驻任务/启动项
  let serviceInfo = null;
  try {
    const inspector = deps.serviceInspector ?? ((cfg) => defaultServiceInspector(cfg, { platform, env: deps.env }));
    serviceInfo = await inspector(config);
  } catch {
    serviceInfo = null;
  }
  if (!serviceInfo || serviceInfo.platformSupported === false) {
    add(
      'service',
      'WARN',
      '当前系统不支持 Windows 计划任务检测，无法确认后台常驻状态。',
      '在 Windows 上使用 npm run service:install 安装后台常驻。',
    );
  } else if (serviceInfo.mainTask && serviceInfo.watchdogTask) {
    add('service', 'OK', '后台常驻任务已安装（HosoTimetable 与 HosoTimetable-Watchdog）。');
  } else if (serviceInfo.mainTask) {
    add(
      'service',
      'WARN',
      '主任务已安装，但缺少看门狗任务。',
      '重新运行 npm run service:install 以启用自动巡检。',
    );
  } else if (serviceInfo.startupShortcut) {
    add(
      'service',
      'WARN',
      '已回退到启动文件夹，自动巡检未启用。',
      '任务计划可用后重新运行 npm run service:install。',
    );
  } else {
    add('service', 'WARN', '尚未安装后台常驻服务。', '运行 npm run service:install 安装登录自启。');
  }

  // 5) health 身份/版本/缓存状态 + 6) 端口占用者（同一次只读 GET /api/health）
  let probe;
  try {
    const probeFn =
      deps.probeHealth ??
      ((cfg) =>
        probeHealth({
          port: cfg.port,
          timeoutMs: Number.isFinite(deps.healthTimeoutMs) ? deps.healthTimeoutMs : 3000,
          fetchImpl: deps.fetchImpl,
        }));
    probe = await probeFn(config);
  } catch (error) {
    probe = { state: 'error', error };
  }
  const health =
    probe && probe.state === 'response' && probe.status === 200 && isPlainObject(probe.json) ? probe.json : null;

  if (health && health.app === HEALTH_APP_ID) {
    const cacheState = health.cache && typeof health.cache.state === 'string' ? health.cache.state : 'missing';
    if (typeof health.version === 'string' && health.version !== APP_VERSION) {
      add(
        'health',
        'WARN',
        `服务运行中（v${health.version}），与当前代码版本 v${APP_VERSION} 不一致。`,
        '升级后请重启服务。',
      );
    } else if (cacheState === 'corrupt') {
      add(
        'health',
        'WARN',
        '服务运行中，但缓存处于损坏状态。',
        '服务会自动重建缓存；必要时运行 npm run refresh。',
      );
    } else if (cacheState === 'missing') {
      add('health', 'WARN', '服务运行中，但首份数据尚未就绪。', '稍候片刻，或运行 npm run refresh。');
    } else {
      add('health', 'OK', `服务运行中（v${health.version ?? '未知'}），缓存状态正常。`);
    }
  } else {
    add('health', 'WARN', '未检测到放送表服务在运行。', '可运行 npm start 或 npm run service:install。');
  }

  if (probe && probe.state === 'refused') {
    add('port', 'OK', `端口 ${config.port} 空闲。`);
  } else if (health && health.app === HEALTH_APP_ID) {
    add('port', 'OK', `端口 ${config.port} 由本服务监听（pid ${health.pid ?? '未知'}）。`);
  } else if (probe && probe.state === 'response') {
    add(
      'port',
      'FAIL',
      `端口 ${config.port} 被其他应用占用（响应不是 hoso-timetable 服务）。`,
      '修改 <数据目录>/config.json 中的 port 后重试。',
    );
  } else {
    const reason = probe?.state === 'timeout' ? '请求超时' : '无法连接';
    add(
      'port',
      'FAIL',
      `端口 ${config.port} 状态异常（${reason}），可能有其他程序监听。`,
      '检查端口占用或修改 config.json 中的 port。',
    );
  }

  // 7) 数据目录可写与可用空间
  checks.push(await checkDataDir(config, deps, platform));

  // 8) AniList 极简查询延迟
  let anilistResult = null;
  let anilistError = null;
  try {
    const probeAnilistFn = deps.probeAniList ?? ((cfg) => defaultAniListProbe(cfg, deps, nowFn));
    anilistResult = await probeAnilistFn(config);
  } catch (error) {
    anilistError = error;
  }
  let skewMs = null;
  const modeLabel = typeof config.proxyUrl === 'string' && config.proxyUrl.trim() !== '' ? '代理' : '直连';
  if (anilistResult && anilistResult.ok !== false) {
    const latency = Number.isFinite(anilistResult.latencyMs) ? Math.round(anilistResult.latencyMs) : 0;
    add('anilist', 'OK', `AniList 连通正常，延迟 ${latency}ms（${modeLabel}）。`);
    if (typeof anilistResult.clockSkewMs === 'number' && Number.isFinite(anilistResult.clockSkewMs)) {
      skewMs = anilistResult.clockSkewMs;
    }
  } else {
    const detail = anilistError ? `：${describeError(anilistError)}` : '';
    add('anilist', 'FAIL', `AniList 连通失败${detail}。`, '检查网络或代理设置后重试。');
  }

  // 9) jsDelivr bangumi-data HEAD 延迟
  let jsdelivrResult = null;
  let jsdelivrError = null;
  try {
    const probeJsDelivrFn = deps.probeJsDelivr ?? ((cfg) => defaultJsDelivrProbe(cfg, deps, nowFn));
    jsdelivrResult = await probeJsDelivrFn(config);
  } catch (error) {
    jsdelivrError = error;
  }
  if (jsdelivrResult && jsdelivrResult.ok !== false) {
    const latency = Number.isFinite(jsdelivrResult.latencyMs) ? Math.round(jsdelivrResult.latencyMs) : 0;
    add('jsdelivr', 'OK', `jsDelivr bangumi-data 连通正常，延迟 ${latency}ms（${modeLabel}）。`);
    if (skewMs === null && typeof jsdelivrResult.dateHeader === 'string' && jsdelivrResult.dateHeader !== '') {
      const dateMs = Date.parse(jsdelivrResult.dateHeader);
      if (Number.isFinite(dateMs)) skewMs = dateMs - nowFn();
    }
  } else {
    const detail = jsdelivrError ? `：${describeError(jsdelivrError)}` : '';
    add('jsdelivr', 'FAIL', `jsDelivr bangumi-data 连通失败${detail}。`, '检查网络或代理设置后重试。');
  }

  // 10) 代理（只输出已启用/未启用，绝不输出 URL/凭据）
  const proxyEnabled = typeof config.proxyUrl === 'string' && config.proxyUrl.trim() !== '';
  add('proxy', 'OK', proxyEnabled ? '代理：已启用。' : '代理：未启用。');

  // 11) 本机时钟与响应 Date 偏差
  if (skewMs === null) {
    add('clock', 'WARN', '无法从响应头读取网络时间，未能确认本机时钟偏差。', '确保网络连通后重新运行 npm run doctor。');
  } else if (Math.abs(skewMs) > CLOCK_SKEW_WARN_MS) {
    const seconds = Math.round(Math.abs(skewMs) / 1000);
    add(
      'clock',
      'WARN',
      `本机时钟与响应时间相差约 ${seconds} 秒（${skewMs > 0 ? '本机偏慢' : '本机偏快'}）。`,
      '校准系统时间，否则 04:00 定时刷新与倒计时可能偏移。',
    );
  } else {
    add('clock', 'OK', '本机时钟与响应时间基本一致。');
  }

  const exitCode = checks.some((check) => check.status === 'FAIL') ? 1 : 0;
  return { checks, exitCode };
}

export async function main({
  argv = process.argv.slice(2),
  env = process.env,
  stdout = (line) => console.log(line),
  stderr = (line) => console.error(line),
  deps = {},
} = {}) {
  let config;
  try {
    config = loadConfig({ argv, env });
  } catch (error) {
    stderr(`[hoso-timetable] ${error && error.message ? error.message : String(error)}`);
    return 1;
  }
  const result = await runDoctor(config, deps);
  for (const check of result.checks) {
    const line = `[${check.status}] ${check.message}`;
    if (check.status === 'FAIL') stderr(line);
    else stdout(line);
    if (check.advice) stdout(`  建议：${check.advice}`);
  }
  stdout(result.exitCode === 0 ? '诊断完成：未发现致命问题。' : '诊断完成：存在需要处理的问题。');
  return result.exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`[hoso-timetable] ${error && error.message ? error.message : String(error)}`);
      process.exitCode = 1;
    },
  );
}
