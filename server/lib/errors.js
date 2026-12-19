/**
 * 刷新错误分类、默认中文提示与 API 错误响应信封。
 *
 * - ERROR_MESSAGES 覆盖 §4.5 全部上游/持久化错误码，以及计划其它任务使用的流程错误码。
 * - toErrorObject(err, extra) 返回 API 统一的 `{ error: { code, message, runId, attemptedAt?, retryAfterSec? } }`。
 * - 不把堆栈、cause 或非 RefreshError 的原始 message 暴露给调用方。
 */

export const ERROR_MESSAGES = Object.freeze({
  network_unreachable: '无法连接数据源，请检查网络或代理。',
  dns_error: '无法连接数据源，请检查网络或代理。',
  tls_error: '无法连接数据源，请检查网络或代理。',
  timeout: '数据源响应超时，已保留上次缓存。',
  budget_exceeded: '数据源响应超时，已保留上次缓存。',
  rate_limited: '数据源限流，请稍后再试。',
  upstream_5xx: '数据源暂时不可用，请稍后再试。',
  graphql_errors: '数据源返回错误，已保留上次缓存。',
  bad_payload: '数据源返回了无法识别的数据，已保留上次缓存。',
  payload_too_large: '数据源返回了无法识别的数据，已保留上次缓存。',
  empty_schedule_payload: '数据源返回了空的排期，已保留上次缓存。',
  cache_io: '无法写入本机数据目录，请运行诊断。',
  lock_busy: '已有另一个更新正在进行。',
  auth_failed: '管理口令不正确。',
  // 计划其它任务使用的流程错误码（非 §4.5 上游分类）
  cooldown: '操作太频繁，请稍后再试。',
  no_cache: '数据尚未就绪，请稍后重试。',
  invalid_request: '请求体必须为空对象。',
  not_found: '请求的资源不存在。',
  internal_error: '服务内部错误，请稍后重试。',
});

const FALLBACK_MESSAGE = '更新失败，请稍后重试。';

// 仅网络错误、单请求超时、429 与 5xx 允许重试；整轮预算耗尽不再重试。
const RETRYABLE_CODES = new Set([
  'network_unreachable',
  'dns_error',
  'tls_error',
  'timeout',
  'rate_limited',
  'upstream_5xx',
]);

export function isRetryableCode(code) {
  return typeof code === 'string' && RETRYABLE_CODES.has(code);
}

export class RefreshError extends Error {
  constructor(
    code,
    message = ERROR_MESSAGES[code] ?? FALLBACK_MESSAGE,
    {
      runId = null,
      attemptedAt = null,
      retryAfterSec = null,
      status = null,
      cause = null,
    } = {},
  ) {
    super(message);
    this.name = 'RefreshError';
    this.code = code;
    this.runId = runId;
    this.attemptedAt = attemptedAt;
    this.retryAfterSec = retryAfterSec;
    this.status = status;
    this.cause = cause ?? null;
  }
}

/**
 * 规范化为 API 错误响应体 `{ error: { code, message, runId, attemptedAt?, retryAfterSec? } }`。
 * `extra` 中的字段并入 `error`（可用于传入 attemptedAt / runId / retryAfterSec 或附加区分字段）；
 * attemptedAt / retryAfterSec 为 null 时省略。
 */
export function toErrorObject(err, extra = {}) {
  const isRefresh = err instanceof RefreshError;
  // 允许传入非 Error 的纯错误描述对象（仅限非 Error 实例，避免泄漏 Node 系统错误的原始 message）
  const descriptor =
    !isRefresh &&
    err !== null &&
    typeof err === 'object' &&
    !(err instanceof Error) &&
    typeof err.code === 'string'
      ? err
      : null;
  const source = isRefresh ? err : descriptor;
  const code = source ? source.code : 'internal_error';
  const message = source
    ? typeof source.message === 'string' && source.message.length > 0
      ? source.message
      : ERROR_MESSAGES[code] ?? FALLBACK_MESSAGE
    : ERROR_MESSAGES.internal_error;

  const extras = extra && typeof extra === 'object' ? extra : {};
  const {
    runId: extraRunId,
    attemptedAt: extraAttemptedAt,
    retryAfterSec: extraRetryAfterSec,
    ...rest
  } = extras;

  const runId = extraRunId !== undefined ? extraRunId : source && source.runId !== undefined ? source.runId : null;
  const attemptedAt =
    extraAttemptedAt !== undefined
      ? extraAttemptedAt
      : source && source.attemptedAt !== undefined
        ? source.attemptedAt
        : null;
  const retryAfterSec =
    extraRetryAfterSec !== undefined
      ? extraRetryAfterSec
      : source && source.retryAfterSec !== undefined
        ? source.retryAfterSec
        : null;

  const error = { code, message, runId };
  if (attemptedAt !== null && attemptedAt !== undefined) error.attemptedAt = attemptedAt;
  if (retryAfterSec !== null && retryAfterSec !== undefined) error.retryAfterSec = retryAfterSec;
  Object.assign(error, rest);
  return { error };
}
