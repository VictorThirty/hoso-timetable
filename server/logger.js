/**
 * 结构化 JSON Lines 日志：写入 <logDir>/server.log，单文件 5MB 轮转保留 1 份（server.log.1）。
 *
 * - 每条记录固定字段：ts（ISO UTC）、level（info/warn/error）、event。
 * - 顶层字段白名单：runId、trigger、durationMs、code、message、attempt、data；其余键丢弃。
 * - data 递归只保留白名单键：version、port、launcher、dataDir、pages、items、hits、requests、
 *   weekTotal、seasonTotal、bangumiMode、mode、reason、path、bytes。
 * - 任何字符串形如带 `@` 的 URL（scheme://user:pass@host）或包含 `token=` 的值丢弃，
 *   避免 token、代理凭据或原始响应进入日志。
 * - 写日志失败（含轮转失败）只回退 consoleImpl，不向调用方抛错；成功时也输出 console 便于 npm run dev。
 */

import fs from 'node:fs';
import path from 'node:path';

const LEVELS = new Set(['info', 'warn', 'error']);
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const LOG_FILE_NAME = 'server.log';

const FIELD_KEYS = ['runId', 'trigger', 'durationMs', 'code', 'message', 'attempt', 'data'];
const DATA_KEYS = [
  'version',
  'port',
  'launcher',
  'dataDir',
  'pages',
  'items',
  'hits',
  'requests',
  'weekTotal',
  'seasonTotal',
  'bangumiMode',
  'mode',
  'reason',
  'path',
  'bytes',
];
const DATA_KEY_SET = new Set(DATA_KEYS);
const MAX_SANITIZE_DEPTH = 8;
const DROP = Symbol('drop');

// URL 中带凭据（scheme://user:pass@host）或显式 token= 键值
const SENSITIVE_PATTERNS = [/token=/i, /:\/\/[^\s/?#@]*@/];

function isSensitiveString(value) {
  return SENSITIVE_PATTERNS.some((pattern) => pattern.test(value));
}

function sanitizeScalar(value) {
  if (typeof value === 'string') return isSensitiveString(value) ? DROP : value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value === null) return value;
  return DROP;
}

function sanitizeData(value, depth) {
  if (depth > MAX_SANITIZE_DEPTH) return DROP;
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      const cleaned =
        item !== null && typeof item === 'object'
          ? sanitizeData(item, depth + 1)
          : sanitizeScalar(item);
      if (cleaned !== DROP) out.push(cleaned);
    }
    return out;
  }
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      if (!DATA_KEY_SET.has(key)) continue;
      const item = value[key];
      const cleaned =
        item !== null && typeof item === 'object'
          ? sanitizeData(item, depth + 1)
          : sanitizeScalar(item);
      if (cleaned !== DROP) out[key] = cleaned;
    }
    return out;
  }
  return sanitizeScalar(value);
}

function sanitizeFields(fields) {
  const out = {};
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) return out;
  for (const key of FIELD_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(fields, key)) continue;
    const value = fields[key];
    if (value === undefined) continue;
    const cleaned = key === 'data' ? sanitizeData(value, 0) : sanitizeScalar(value);
    if (cleaned !== DROP) out[key] = cleaned;
  }
  return out;
}

export function createLogger({
  logDir = '',
  now = Date.now,
  consoleImpl = console,
  maxBytes = DEFAULT_MAX_BYTES,
  fsImpl = fs,
} = {}) {
  const fsx = fsImpl ?? fs;
  const consoleRef = consoleImpl ?? console;
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_MAX_BYTES;
  const dir = typeof logDir === 'string' ? logDir : '';
  const logPath = dir ? path.join(dir, LOG_FILE_NAME) : null;
  const rotatedPath = logPath ? `${logPath}.1` : null;
  let dirReady = false;

  function ensureDir() {
    if (dirReady || !dir) return;
    if (typeof fsx.mkdirSync === 'function') fsx.mkdirSync(dir, { recursive: true });
    dirReady = true;
  }

  function rotateIfNeeded() {
    let size = 0;
    try {
      const stat = fsx.statSync(logPath);
      size = stat && typeof stat.size === 'number' ? stat.size : 0;
    } catch (error) {
      if (error && error.code === 'ENOENT') return;
      throw error;
    }
    if (size <= limit) return;
    // 先删除旧 .1，再把当前文件改名为 .1，随后由 appendFileSync 写入新文件
    try {
      fsx.unlinkSync(rotatedPath);
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }
    fsx.renameSync(logPath, rotatedPath);
  }

  function writeFileLine(line) {
    if (!logPath) return;
    ensureDir();
    rotateIfNeeded();
    fsx.appendFileSync(logPath, line, 'utf8');
  }

  function emitConsole(level, line) {
    try {
      let fn;
      if (level === 'error') fn = consoleRef.error;
      else if (level === 'warn') fn = consoleRef.warn ?? consoleRef.error;
      else fn = consoleRef.log ?? consoleRef.info;
      if (typeof fn === 'function') fn.call(consoleRef, line.replace(/\n$/, ''));
    } catch {
      // console 输出失败同样不得影响调用方
    }
  }

  function log(level, event, fields) {
    const lvl = LEVELS.has(level) ? level : 'info';
    const ev = typeof event === 'string' && event !== '' ? event : 'unknown';
    let ts;
    try {
      const value = typeof now === 'function' ? now() : Number(now);
      ts = new Date(Number.isFinite(value) ? value : Date.now()).toISOString();
    } catch {
      ts = new Date().toISOString();
    }
    const record = { ts, level: lvl, event: ev, ...sanitizeFields(fields) };
    let line;
    try {
      line = `${JSON.stringify(record)}\n`;
    } catch {
      line = `${JSON.stringify({ ts, level: lvl, event: ev })}\n`;
    }
    try {
      writeFileLine(line);
      emitConsole(lvl, line);
    } catch (error) {
      try {
        const reason = error && error.message ? error.message : String(error);
        const message = `[hoso-timetable] 日志写入失败（${logPath ?? '未配置日志目录'}）：${reason}`;
        if (consoleRef && typeof consoleRef.error === 'function') {
          consoleRef.error.call(consoleRef, message);
        }
        if (consoleRef && typeof consoleRef.log === 'function') {
          consoleRef.log.call(consoleRef, line.replace(/\n$/, ''));
        }
      } catch {
        // 日志失败绝不传播给调用方
      }
    }
  }

  return {
    info: (event, fields) => log('info', event, fields),
    warn: (event, fields) => log('warn', event, fields),
    error: (event, fields) => log('error', event, fields),
    log,
  };
}
