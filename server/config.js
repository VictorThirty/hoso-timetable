/**
 * 配置加载：优先级 CLI 参数 > 环境变量 > <dataDir>/config.json > 默认值。
 *
 * - CLI：--port、--host、--data-dir、--dev-api（支持 `--port 9000` 与 `--port=9000`）。
 * - env：HOSO_PORT（未设置时回退平台通用的 PORT）、HOSO_HOST、HOSO_DATA_DIR、HOSO_ADMIN_TOKEN、
 *   HOSO_ALLOWED_HOSTS（逗号分隔的额外 Host 白名单）、RENDER_EXTERNAL_HOSTNAME（Render 自动注入的外部域名）、
 *   HOSO_AUTO_STOP（true/false、1/0、on/off，缺省时回环且非开发模式启用「关闭网页自动停机」）、
 *   HOSO_HTTPS_PROXY / HTTPS_PROXY / https_proxy。
 * - config.json 只读取 host/port（非敏感项）；token 与代理凭据绝不从文件读取，也不会写回文件；
 *   出现未知/敏感键时给中文警告（只提键名，绝不回显键值）。
 * - 非法端口/配置抛中文 ConfigError（exitCode=1）；非回环主机且无 HOSO_ADMIN_TOKEN 抛 exitCode=2。
 * - 只做配置解析与校验，不访问网络、不创建目录、不检查 dist 是否存在。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

export const SERVICE_TIMEOUTS = Object.freeze({
  requestTimeoutMs: 90000,
  headersTimeoutMs: 15000,
  keepAliveTimeoutMs: 5000,
});

export const DEV_API_PORT = 8788;
export const DEV_WEB_ORIGINS = Object.freeze(['http://localhost:5173', 'http://127.0.0.1:5173']);

const MIN_PORT = 1024;
const MAX_PORT = 65535;
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8787;

export class ConfigError extends Error {
  constructor(message, { exitCode = 1 } = {}) {
    super(message);
    this.name = 'ConfigError';
    this.exitCode = Number.isInteger(exitCode) ? exitCode : 1;
  }
}

/** 是否为回环主机：127.0.0.0/8、::1（可带方括号）、localhost（大小写不敏感）。 */
export function isLoopbackHost(host) {
  if (typeof host !== 'string') return false;
  let h = host.trim().toLowerCase();
  if (!h) return false;
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h === 'localhost' || h === '::1') return true;
  const match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!match) return false;
  return match.slice(1).every((octet) => Number(octet) <= 255);
}

function parseArgs(argv) {
  const list = Array.isArray(argv) ? argv.map((item) => String(item)) : [];
  const cli = { port: undefined, host: undefined, dataDir: undefined, dbPath: undefined, devApi: false, autoStop: undefined };
  for (let i = 0; i < list.length; i += 1) {
    const arg = list[i];
    let name = arg;
    let value;
    let hasInlineValue = false;
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        name = arg.slice(0, eq);
        value = arg.slice(eq + 1);
        hasInlineValue = true;
      }
    }
    if (name === '--dev-api') {
      if (hasInlineValue) {
        const normalized = String(value).trim().toLowerCase();
        if (normalized === 'true' || normalized === '1') cli.devApi = true;
        else if (normalized === 'false' || normalized === '0') cli.devApi = false;
        else throw new ConfigError(`参数 --dev-api 取值无效：${value}（应为 true 或 false）。`);
      } else {
        cli.devApi = true;
      }
      continue;
    }
    if (name === '--auto-stop') {
      if (hasInlineValue) {
        cli.autoStop = parseToggle(value, '参数 --auto-stop ');
      } else {
        cli.autoStop = true;
      }
      continue;
    }
    if (name === '--port' || name === '--host' || name === '--data-dir' || name === '--db-path') {
      if (!hasInlineValue) {
        const next = list[i + 1];
        if (next === undefined || next.startsWith('--')) {
          throw new ConfigError(`参数 ${name} 缺少取值。`);
        }
        value = next;
        i += 1;
      }
      if (typeof value !== 'string' || value.trim() === '') {
        throw new ConfigError(`参数 ${name} 缺少取值。`);
      }
      if (name === '--port') cli.port = value;
      else if (name === '--host') cli.host = value;
      else if (name === '--data-dir') cli.dataDir = value;
      else cli.dbPath = value;
    }
    // 其它未知参数忽略（不改变已识别项）
  }
  return cli;
}

function readEnv(env, key) {
  if (!env || !Object.prototype.hasOwnProperty.call(env, key)) return undefined;
  const raw = env[key];
  if (raw === undefined || raw === null) return undefined;
  const text = String(raw);
  return text.trim() === '' ? undefined : text;
}

/** 布尔开关取值：true/false、1/0、on/off、yes/no（大小写不敏感）。 */
function parseToggle(value, source) {
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'on' || normalized === 'yes') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'off' || normalized === 'no') return false;
  throw new ConfigError(`${source}取值无效：${String(value)}（应为 true/false、1/0 或 on/off）。`);
}

function parsePort(value, source) {
  let port;
  if (typeof value === 'number') {
    port = value;
  } else if (typeof value === 'string') {
    const text = value.trim();
    if (!/^\d+$/.test(text)) {
      throw new ConfigError(`${source}端口无效：${String(value)}（必须是 ${MIN_PORT}–${MAX_PORT} 的整数）。`);
    }
    port = Number(text);
  } else {
    throw new ConfigError(`${source}端口无效：${String(value)}（必须是 ${MIN_PORT}–${MAX_PORT} 的整数）。`);
  }
  if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) {
    throw new ConfigError(`${source}端口无效：${String(value)}（必须是 ${MIN_PORT}–${MAX_PORT} 的整数）。`);
  }
  return port;
}

function parseHost(value, source) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConfigError(`${source}主机名无效：必须是非空字符串。`);
  }
  const host = value.trim();
  if (!/^[A-Za-z0-9.\-:[\]]+$/.test(host)) {
    throw new ConfigError(`${source}主机名无效：${host}`);
  }
  return host;
}

export function defaultDataDir(env, platform = process.platform) {
  const home = readEnv(env, 'HOME') ?? readEnv(env, 'USERPROFILE') ?? os.homedir();
  if (platform === 'win32') {
    const localAppData = readEnv(env, 'LOCALAPPDATA') ?? path.join(home, 'AppData', 'Local');
    return path.join(localAppData, 'HosoTimetable');
  }
  const xdgStateHome = readEnv(env, 'XDG_STATE_HOME');
  if (xdgStateHome) return path.join(xdgStateHome, 'hoso-timetable');
  return path.join(home, '.local', 'state', 'hoso-timetable');
}

/** config.json 中除 host/port 外一律忽略；敏感/未知键给中文警告，绝不回显键值。 */
const SENSITIVE_CONFIG_KEY_RE = /token|proxy|secret|password|credential|passwd|apikey|api_key/i;
const CONFIG_KEYS = new Set(['host', 'port']);

function warnIgnoredConfigKeys(parsed, configPath, warn) {
  if (typeof warn !== 'function') return;
  const ignored = Object.keys(parsed).filter((key) => !CONFIG_KEYS.has(key));
  if (ignored.length === 0) return;
  const sensitive = ignored.filter((key) => SENSITIVE_CONFIG_KEY_RE.test(key));
  const names = ignored.map((key) => `「${key}」`).join('、');
  const message =
    sensitive.length > 0
      ? `警告：配置文件 ${configPath} 中的敏感/未知键 ${names} 已被忽略；凭据只能用环境变量设置（如 HOSO_ADMIN_TOKEN、HOSO_HTTPS_PROXY），不会从文件读取，请勿在配置文件中写入明文凭据。`
      : `警告：配置文件 ${configPath} 中的未知键 ${names} 已被忽略；仅 host 与 port 生效。`;
  try {
    warn(message);
  } catch {
    // 警告失败不得影响配置解析
  }
}

function readConfigFile(fsImpl, dataDir, warn) {
  const configPath = path.join(dataDir, 'config.json');
  let raw;
  try {
    raw = fsImpl.readFileSync(configPath, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return {};
    throw new ConfigError(`无法读取配置文件 ${configPath}：${error && error.message ? error.message : String(error)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(String(raw).replace(/^\uFEFF/, ''));
  } catch {
    throw new ConfigError(`配置文件不是合法的 JSON：${configPath}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ConfigError(`配置文件内容必须是 JSON 对象：${configPath}`);
  }
  const result = {};
  if (parsed.host !== undefined && parsed.host !== null) {
    if (typeof parsed.host !== 'string' || parsed.host.trim() === '') {
      throw new ConfigError(`配置文件中的 host 必须是非空字符串：${configPath}`);
    }
    result.host = parseHost(parsed.host, 'config.json ');
  }
  if (parsed.port !== undefined && parsed.port !== null) {
    result.port = parsePort(parsed.port, 'config.json ');
  }
  // 其它键（adminToken、proxyUrl 等）一律忽略：config.json 只读 host/port，但必须提示用户不会生效
  warnIgnoredConfigKeys(parsed, configPath, warn);
  return result;
}

function formatHostForUrl(host) {
  if (host.includes(':') && !host.startsWith('[')) return `[${host}]`;
  return host;
}

export function loadConfig({
  argv = process.argv.slice(2),
  env = process.env,
  platform = process.platform,
  fsImpl = fs,
  warn = console.warn,
} = {}) {
  const safeEnv = env ?? {};
  const cli = parseArgs(argv);
  const envHost = readEnv(safeEnv, 'HOSO_HOST');
  const envPort = readEnv(safeEnv, 'HOSO_PORT') ?? readEnv(safeEnv, 'PORT');
  const envDataDir = readEnv(safeEnv, 'HOSO_DATA_DIR');

  const dataDir = cli.dataDir ?? envDataDir ?? defaultDataDir(safeEnv, platform);
  const file = readConfigFile(fsImpl, dataDir, warn);

  const host =
    cli.host !== undefined
      ? parseHost(cli.host, '命令行 --host ')
      : envHost !== undefined
        ? parseHost(envHost, '环境变量 HOSO_HOST ')
        : (file.host ?? DEFAULT_HOST);
  const port =
    cli.port !== undefined
      ? parsePort(cli.port, '命令行 --port ')
      : envPort !== undefined
        ? parsePort(envPort, '环境变量 HOSO_PORT ')
        : (file.port ?? DEFAULT_PORT);

  const rawToken = safeEnv.HOSO_ADMIN_TOKEN;
  const adminToken =
    rawToken === undefined || rawToken === null ? '' : String(rawToken).trim();
  const proxyUrl =
    readEnv(safeEnv, 'HOSO_HTTPS_PROXY') ??
    readEnv(safeEnv, 'HTTPS_PROXY') ??
    readEnv(safeEnv, 'https_proxy') ??
    '';

  const loopback = isLoopbackHost(host);
  if (!loopback && adminToken === '') {
    throw new ConfigError(
      `主机 ${host} 不是回环地址；为防刷新接口裸露，必须设置环境变量 HOSO_ADMIN_TOKEN 后才能启动。`,
      { exitCode: 2 },
    );
  }

  const devApi = Boolean(cli.devApi);
  // 关闭网页自动停机：仅回环且非开发模式默认启用；公网部署（非回环）与开发模式默认关闭，
  // 可用 --auto-stop / HOSO_AUTO_STOP 显式覆盖。
  const autoStopEnv = readEnv(safeEnv, 'HOSO_AUTO_STOP');
  let autoStop = !devApi && loopback;
  if (cli.autoStop !== undefined) autoStop = cli.autoStop;
  else if (autoStopEnv !== undefined) autoStop = parseToggle(autoStopEnv, '环境变量 HOSO_AUTO_STOP ');
  const hostForUrl = formatHostForUrl(host);

  const allowedHosts = loopback
    ? [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]
    : [`${hostForUrl}:${port}`];
  if (devApi) {
    allowedHosts.push(`localhost:${DEV_API_PORT}`, `127.0.0.1:${DEV_API_PORT}`);
  }
  const renderHostname = readEnv(safeEnv, 'RENDER_EXTERNAL_HOSTNAME');
  if (renderHostname !== undefined) {
    const bare = parseHost(renderHostname, '环境变量 RENDER_EXTERNAL_HOSTNAME ').toLowerCase();
    allowedHosts.push(bare, `${bare}:${port}`, `localhost:${port}`, `127.0.0.1:${port}`);
  }
  const extraAllowedHosts = readEnv(safeEnv, 'HOSO_ALLOWED_HOSTS');
  if (extraAllowedHosts !== undefined) {
    for (const item of extraAllowedHosts.split(',')) {
      const value = item.trim();
      if (value !== '') allowedHosts.push(parseHost(value, '环境变量 HOSO_ALLOWED_HOSTS ').toLowerCase());
    }
  }

  const allowedOrigins = [
    `http://${hostForUrl}:${port}`,
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
  ];
  if (devApi) {
    allowedOrigins.push(...DEV_WEB_ORIGINS);
  }

  const rawDbPath = cli.dbPath ?? readEnv(safeEnv, 'HOSO_DB_PATH');
  const dbPath =
    rawDbPath === 'default'
      ? path.join(defaultDataDir(safeEnv, platform), 'data', 'hoso.sqlite')
      : rawDbPath !== undefined
        ? path.resolve(rawDbPath)
        : path.resolve(dataDir, 'data', 'hoso.sqlite');

  return {
    host,
    port,
    dataDir,
    dbPath,
    localSyncCorsEnabled: loopback,
    devApi,
    autoStop,
    adminToken,
    proxyUrl,
    allowedHosts: [...new Set(allowedHosts)],
    allowedOrigins: [...new Set(allowedOrigins)],
    authRequired: !loopback || adminToken !== '',
    distDir: path.join(PROJECT_ROOT, 'dist'),
    projectRoot: PROJECT_ROOT,
    requestTimeoutMs: SERVICE_TIMEOUTS.requestTimeoutMs,
    headersTimeoutMs: SERVICE_TIMEOUTS.headersTimeoutMs,
    keepAliveTimeoutMs: SERVICE_TIMEOUTS.keepAliveTimeoutMs,
  };
}
