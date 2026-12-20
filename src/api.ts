/**
 * 本机 API 客户端（不设置额外超时、不读 localStorage；依赖服务端 90 秒请求超时）。
 *
 * - getSchedule(signal?)：200 → ready；202 preparing → preparing；503/其它错误/网络错 → 抛 ApiError。
 * - postRefresh(token?)：固定体 `{}` + `Content-Type: application/json`；成功返回 ScheduleResponse；
 *   429 优先读 Retry-After 头再回退 error.retryAfterSec；网络错 code='service_unreachable'。
 */

import type {
  ErrorBody,
  PreparingBody,
  ScheduleResponse,
} from './types';

export const SERVICE_UNREACHABLE_MESSAGE = '无法连接本机更新服务，请确认后台程序正在运行。';
export const UNRECOGNIZED_RESPONSE_MESSAGE = '更新服务返回了无法识别的数据，请稍后重试。';
export const PREPARING_FALLBACK_MESSAGE = '正在准备第一份数据。';

export interface ApiErrorInit {
  status?: number | null;
  code?: string;
  runId?: string | null;
  attemptedAt?: string | null;
  retryAfterSec?: number | null;
  payload?: unknown;
}

export class ApiError extends Error {
  status: number | null;
  code: string;
  runId: string | null;
  attemptedAt: string | null;
  retryAfterSec: number | null;
  payload: unknown;

  constructor(message: string, init: ApiErrorInit = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = init.status ?? null;
    this.code = init.code ?? 'http_error';
    this.runId = init.runId ?? null;
    this.attemptedAt = init.attemptedAt ?? null;
    this.retryAfterSec = init.retryAfterSec ?? null;
    this.payload = init.payload ?? null;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface PreparingResult {
  kind: 'preparing';
  message: string;
  runId: string | null;
  serverNow: string;
}

export type ScheduleResult = { kind: 'ready'; data: ScheduleResponse } | PreparingResult;

interface ErrorFields {
  code: string;
  message: string | null;
  runId: string | null;
  attemptedAt: string | null;
  retryAfterSec: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isScheduleResponse(value: unknown): value is ScheduleResponse {
  return (
    isRecord(value) &&
    isRecord(value.meta) &&
    Array.isArray(value.items) &&
    typeof value.serverNow === 'string'
  );
}

/**
 * 单文件快照模式：生成时把一份排期写进 HTML 的 window.__HOSO_STANDALONE_DATA__。
 * 双击打开时没有后端，直接返回这份数据；serverNow 用当前时刻，避免旧快照造成跨日偏移。
 */
function getEmbeddedSchedule(): ScheduleResponse | null {
  if (typeof window === 'undefined') return null;
  const raw = (window as Window & { __HOSO_STANDALONE_DATA__?: unknown })
    .__HOSO_STANDALONE_DATA__;
  // 内嵌快照来自缓存，可能不带 serverNow；该字段应由运行时提供，
  // 因此先补齐再套统一校验，避免旧版快照缺字段时整份数据被判无效。
  if (!isRecord(raw) || !isRecord(raw.meta) || !Array.isArray(raw.items)) return null;
  const withNow = { ...raw, serverNow: new Date().toISOString() };
  if (!isScheduleResponse(withNow)) return null;
  return withNow;
}

function isAbortError(error: unknown): boolean {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError') {
    return true;
  }
  return isRecord(error) && error.name === 'AbortError';
}

function createServiceUnreachableError(): ApiError {
  return new ApiError(SERVICE_UNREACHABLE_MESSAGE, {
    status: null,
    code: 'service_unreachable',
    runId: null,
    attemptedAt: null,
    retryAfterSec: null,
    payload: null,
  });
}

function createUnrecognizedError(status: number | null, payload: unknown): ApiError {
  return new ApiError(UNRECOGNIZED_RESPONSE_MESSAGE, {
    status,
    code: 'bad_payload',
    payload,
  });
}

async function readJson(res: Response): Promise<unknown> {
  try {
    const text = await res.text();
    if (text === '') return null;
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** Retry-After 头：秒数或 HTTP 日期 → 剩余秒数；无效返回 null。 */
function parseRetryAfterHeader(value: string | null): number | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) ? seconds : null;
  }
  const at = Date.parse(trimmed);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

function readErrorEnvelope(body: unknown): ErrorFields | null {
  if (!isRecord(body)) return null;
  const raw = (body as Partial<ErrorBody>).error;
  if (!isRecord(raw)) return null;
  const code = typeof raw.code === 'string' && raw.code.trim() !== '' ? raw.code : 'http_error';
  const message = typeof raw.message === 'string' && raw.message.trim() !== '' ? raw.message : null;
  const runId = typeof raw.runId === 'string' ? raw.runId : null;
  const attemptedAt = typeof raw.attemptedAt === 'string' ? raw.attemptedAt : null;
  const retryAfterSec =
    typeof raw.retryAfterSec === 'number' && Number.isFinite(raw.retryAfterSec)
      ? Math.max(0, Math.ceil(raw.retryAfterSec))
      : null;
  return { code, message, runId, attemptedAt, retryAfterSec };
}

function errorFromResponse(res: Response, body: unknown): ApiError {
  const fields = readErrorEnvelope(body);
  let retryAfterSec = fields?.retryAfterSec ?? null;
  if (res.status === 429) {
    const headerValue =
      typeof res.headers?.get === 'function' ? res.headers.get('Retry-After') : null;
    const headerSeconds = parseRetryAfterHeader(headerValue);
    // 429 以 Retry-After 头为准，缺失/无效时回退 error.retryAfterSec
    if (headerSeconds !== null) retryAfterSec = headerSeconds;
  }
  return new ApiError(fields?.message ?? `更新服务返回错误（HTTP ${res.status}）。`, {
    status: res.status,
    code: fields?.code ?? 'http_error',
    runId: fields?.runId ?? null,
    attemptedAt: fields?.attemptedAt ?? null,
    retryAfterSec,
    payload: body,
  });
}

/**
 * GET /api/schedule
 * - 200 → {kind:'ready', data}
 * - 202 → {kind:'preparing', message, runId, serverNow}
 * - 503/其它非预期状态/网络错误 → 抛 ApiError（AbortError 原样抛出）
 */
export async function getSchedule(signal?: AbortSignal): Promise<ScheduleResult> {
  const embedded = getEmbeddedSchedule();
  if (embedded) return { kind: 'ready', data: embedded };

  let res: Response;
  try {
    res = await fetch('/api/schedule', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw createServiceUnreachableError();
  }

  const body = await readJson(res);

  if (res.status === 200) {
    if (!isScheduleResponse(body)) throw createUnrecognizedError(200, body);
    return { kind: 'ready', data: body };
  }

  if (res.status === 202) {
    if (isRecord(body) && body.status === 'preparing') {
      const preparing = body as unknown as Partial<PreparingBody>;
      return {
        kind: 'preparing',
        message:
          typeof preparing.message === 'string' && preparing.message.trim() !== ''
            ? preparing.message
            : PREPARING_FALLBACK_MESSAGE,
        runId: typeof preparing.runId === 'string' ? preparing.runId : null,
        serverNow: typeof preparing.serverNow === 'string' ? preparing.serverNow : '',
      };
    }
    if (readErrorEnvelope(body) !== null) throw errorFromResponse(res, body);
    throw createUnrecognizedError(202, body);
  }

  throw errorFromResponse(res, body);
}

/**
 * POST /api/refresh：请求体固定 `{}`，Content-Type 为 application/json。
 * 成功（200）返回 ScheduleResponse；其它状态或网络错抛 ApiError。
 */
export async function postRefresh(token?: string): Promise<ScheduleResponse> {
  if (getEmbeddedSchedule()) {
    throw new ApiError('离线快照不能更新数据，请打开 http://127.0.0.1:8787 使用在线版。', {
      status: null,
      code: 'standalone_mode',
    });
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (typeof token === 'string' && token !== '') {
    headers.Authorization = `Bearer ${token}`;
  }

  let res: Response;
  try {
    res = await fetch('/api/refresh', {
      method: 'POST',
      headers,
      body: '{}',
      cache: 'no-store',
    });
  } catch {
    throw createServiceUnreachableError();
  }

  const body = await readJson(res);

  if (res.status === 200) {
    if (!isScheduleResponse(body)) throw createUnrecognizedError(200, body);
    return body;
  }

  throw errorFromResponse(res, body);
}
