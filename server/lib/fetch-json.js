/**
 * 统一外部 JSON 抓取：整轮刷新预算、单请求超时、有限重试、Retry-After、响应体上限与错误分类。
 *
 * - 仅网络错误、单请求超时、HTTP 429、HTTP 5xx 重试（最多 retries 次尝试，默认 3）。
 * - 基础退避 1.5s / 3s + 0–250ms 抖动；429 有 Retry-After（秒数或 HTTP 日期）时
 *   delay = min(Retry-After, 10s) + 抖动。
 * - 每请求超时 = min(timeoutMs, 整轮剩余预算)；整轮 deadline 到点记 budget_exceeded 不重试。
 * - GraphQL 200 且 errors 非空 → graphql_errors（不重试）；非 JSON Content-Type / 坏 JSON → bad_payload；
 *   超过 maxBytes → payload_too_large；均不重试。
 * - allowNotModified 且 304 → 不读正文，返回 {json:null, status:304}。
 */

import { readFileSync } from 'node:fs';

import { RefreshError, isRetryableCode } from './errors.js';

const DEFAULT_LIMIT_MS = 55_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const BASE_RETRY_DELAYS = [1_500, 3_000];
const MAX_RETRY_AFTER_MS = 10_000;
const JITTER_MAX_MS = 250;

let cachedVersion = null;

function packageVersion() {
  if (cachedVersion !== null) return cachedVersion;
  try {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    cachedVersion = typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0';
  } catch {
    cachedVersion = '0.0.0';
  }
  return cachedVersion;
}

/**
 * 整轮刷新预算：固定 deadline，统计实际请求次数。
 */
export function createRefreshBudget(limitMs = DEFAULT_LIMIT_MS, now = Date.now) {
  const limit = Number.isFinite(limitMs) && limitMs >= 0 ? limitMs : DEFAULT_LIMIT_MS;
  const nowFn = typeof now === 'function' ? now : () => Number(now);
  return {
    limitMs: limit,
    deadline: nowFn() + limit,
    requests: 0,
    remainingMs() {
      const remaining = this.deadline - nowFn();
      return remaining > 0 ? remaining : 0;
    },
    addRequest() {
      this.requests += 1;
      return this.requests;
    },
  };
}

/**
 * 解析 Retry-After 头（秒数或 HTTP-date）为毫秒；无法解析返回 null。
 * HTTP-date 与 nowMs 的差值下限为 0。
 */
export function parseRetryAfter(value, nowMs = Date.now()) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (text === '') return null;
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  if (/^\d+\.\d+$/.test(text)) return Math.round(Number(text) * 1000);
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, parsed - nowMs);
}

function collectErrorCodes(error) {
  const codes = [];
  let current = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (typeof current.code === 'string') codes.push(current.code);
    current = current.cause;
  }
  return codes.join(' ').toUpperCase();
}

function classifyNetworkError(error) {
  const codes = collectErrorCodes(error);
  if (/(ENOTFOUND|EAI_AGAIN|EAI_NONAME|EAI_NODATA|EAI_FAIL)/.test(codes)) return 'dns_error';
  if (
    /(CERT_|ERR_TLS|TLS_|SSL_|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|DEPTH_ZERO|HOSTNAME_MISMATCH)/.test(
      codes,
    )
  ) {
    return 'tls_error';
  }
  if (
    /(ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|ABORTERROR)/.test(
      codes,
    ) ||
    error?.name === 'AbortError' ||
    error?.name === 'TimeoutError'
  ) {
    return 'timeout';
  }
  return 'network_unreachable';
}

function hasGraphqlErrors(json) {
  if (json === null || typeof json !== 'object' || Array.isArray(json)) return false;
  const errors = json.errors;
  if (errors === null || errors === undefined) return false;
  if (Array.isArray(errors)) return errors.length > 0;
  if (typeof errors === 'string') return errors.length > 0;
  return Boolean(errors);
}

function discardBody(res) {
  try {
    if (res && res.body && typeof res.body.cancel === 'function') {
      Promise.resolve(res.body.cancel()).catch(() => {});
    }
  } catch {
    // 忽略：释放连接失败不影响错误分类
  }
}

function toUint8Array(buffer) {
  if (buffer instanceof Uint8Array) return buffer;
  if (buffer instanceof ArrayBuffer) return new Uint8Array(buffer);
  if (ArrayBuffer.isView(buffer)) {
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }
  return new Uint8Array(0);
}

/**
 * 创建 fetchJson 函数。所有依赖可注入以支持完全离线单测。
 */
export function createFetchJson({
  fetchImpl = globalThis.fetch,
  now = Date.now,
  sleep,
  random = Math.random,
  dispatcher = undefined,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
} = {}) {
  const nowFn = typeof now === 'function' ? now : () => Number(now);
  const randomFn = typeof random === 'function' ? random : () => 0;
  const sleepFn =
    typeof sleep === 'function'
      ? sleep
      : (ms) =>
          new Promise((resolve) => {
            setTimeoutImpl(resolve, ms);
          });

  async function fetchJson(req = {}) {
    const {
      url,
      method = 'GET',
      headers = {},
      body,
      maxBytes,
      budget,
      timeoutMs = DEFAULT_TIMEOUT_MS,
      retries = 3,
      graphql = false,
      allowNotModified = false,
    } = req;

    const maxAttempts = Number.isInteger(retries) && retries > 0 ? retries : 1;
    const hasBudget = budget && typeof budget.remainingMs === 'function';
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (hasBudget && budget.remainingMs() <= 0) {
        throw new RefreshError('budget_exceeded');
      }
      if (budget && typeof budget.addRequest === 'function') budget.addRequest();

      const remainingBefore = hasBudget ? budget.remainingMs() : Number.POSITIVE_INFINITY;
      const effectiveTimeout = Math.max(1, Math.min(timeoutMs, remainingBefore));

      const controller = new AbortController();
      let timerId = null;
      let timedOut = false;
      const timeoutPromise = new Promise((_, reject) => {
        timerId = setTimeoutImpl(() => {
          timedOut = true;
          try {
            controller.abort();
          } catch {
            // 忽略中止异常
          }
          reject(Object.assign(new Error('请求超时'), { name: 'AbortError' }));
        }, effectiveTimeout);
      });

      const requestHeaders = {
        Accept: 'application/json',
        'User-Agent': `HosoTimetable/${packageVersion()}`,
        ...headers,
      };
      const init = { method, headers: requestHeaders, signal: controller.signal };
      if (body !== undefined) init.body = body;
      if (dispatcher !== undefined && dispatcher !== null) init.dispatcher = dispatcher;

      const runAttempt = async () => {
        const res = await fetchImpl(url, init);
        const status = typeof res?.status === 'number' ? res.status : 0;
        const resHeaders = res?.headers ?? new Headers();
        const getHeader = (name) =>
          typeof resHeaders.get === 'function' ? resHeaders.get(name) : null;
        const dateHeader = getHeader('date');

        if (allowNotModified && status === 304) {
          return { json: null, status, headers: resHeaders, attempts: attempt, dateHeader };
        }

        if (status === 429) {
          discardBody(res);
          const retryAfterMs = parseRetryAfter(getHeader('retry-after'), nowFn());
          const retryAfterSec = retryAfterMs === null ? null : Math.ceil(retryAfterMs / 1000);
          const error = new RefreshError('rate_limited', undefined, { status, retryAfterSec });
          error.retryAfterMs = retryAfterMs;
          throw error;
        }

        if (status >= 500 && status <= 599) {
          discardBody(res);
          throw new RefreshError('upstream_5xx', undefined, { status });
        }

        if (status < 200 || status >= 300) {
          discardBody(res);
          throw new RefreshError('bad_payload', undefined, { status });
        }

        const contentType = String(getHeader('content-type') ?? '').toLowerCase();
        if (!contentType.includes('json')) {
          discardBody(res);
          throw new RefreshError('bad_payload', undefined, { status });
        }

        let raw;
        if (typeof res.arrayBuffer === 'function') {
          const bytes = toUint8Array(await res.arrayBuffer());
          if (Number.isFinite(maxBytes) && maxBytes > 0 && bytes.byteLength > maxBytes) {
            throw new RefreshError('payload_too_large', undefined, { status });
          }
          raw = new TextDecoder('utf-8').decode(bytes);
        } else if (typeof res.text === 'function') {
          raw = await res.text();
          if (Number.isFinite(maxBytes) && maxBytes > 0 && Buffer.byteLength(raw, 'utf8') > maxBytes) {
            throw new RefreshError('payload_too_large', undefined, { status });
          }
        } else {
          throw new RefreshError('bad_payload', undefined, { status });
        }

        if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
        let json;
        try {
          json = JSON.parse(raw);
        } catch (error) {
          throw new RefreshError('bad_payload', undefined, { status, cause: error });
        }

        if (graphql && hasGraphqlErrors(json)) {
          throw new RefreshError('graphql_errors', undefined, { status });
        }

        return { json, status, headers: resHeaders, attempts: attempt, dateHeader };
      };

      try {
        return await Promise.race([runAttempt(), timeoutPromise]);
      } catch (error) {
        if (timedOut) {
          const budgetExhausted = hasBudget && budget.remainingMs() <= 0;
          lastError = new RefreshError(budgetExhausted ? 'budget_exceeded' : 'timeout');
        } else if (error instanceof RefreshError) {
          lastError = error;
        } else {
          const code = classifyNetworkError(error);
          lastError = new RefreshError(code, undefined, { cause: error });
        }
      } finally {
        if (timerId !== null) clearTimeoutImpl(timerId);
      }

      if (!isRetryableCode(lastError.code) || attempt >= maxAttempts) {
        throw lastError;
      }

      const budgetRemaining = hasBudget ? budget.remainingMs() : Number.POSITIVE_INFINITY;
      if (budgetRemaining <= 0) {
        throw new RefreshError('budget_exceeded', undefined, { cause: lastError });
      }

      const jitter = Math.floor(randomFn() * (JITTER_MAX_MS + 1));
      let delay;
      if (lastError.code === 'rate_limited' && typeof lastError.retryAfterMs === 'number') {
        delay = Math.min(lastError.retryAfterMs, MAX_RETRY_AFTER_MS) + jitter;
      } else {
        const base =
          BASE_RETRY_DELAYS[Math.min(attempt - 1, BASE_RETRY_DELAYS.length - 1)];
        delay = base + jitter;
      }
      if (Number.isFinite(budgetRemaining) && delay >= budgetRemaining) {
        throw lastError;
      }
      await sleepFn(delay);
    }

    throw lastError ?? new RefreshError('internal_error');
  }

  return { fetchJson };
}
