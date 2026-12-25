/**
 * HTTP 安全边界纯函数（§6.4）：Host 白名单、POST Origin/Sec-Fetch-Site 校验、
 * CLI 触发识别与安全响应头。全部无副作用，便于 app.js 与单测复用。
 */

const LOOPBACK_HOSTNAMES = new Set(['localhost', '::1', '0:0:0:0:0:0:0:1']);
const POST_FETCH_SITES = new Set(['same-origin', 'none']);

const CSP_HEADER =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.anilist.co; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";

function normalizeHost(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeOrigin(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.origin.toLowerCase();
  } catch {
    return '';
  }
}

/** Host 头是否属于配置白名单：127.0.0.1:<port> / localhost:<port> / [::1]:<port> 等。 */
export function isAllowedHost(hostHeader, config) {
  const host = normalizeHost(hostHeader);
  if (!host) return false;
  const allowed = Array.isArray(config?.allowedHosts) ? config.allowedHosts : [];
  for (const entry of allowed) {
    if (normalizeHost(entry) === host) return true;
  }
  return false;
}

/**
 * POST 来源校验：
 * - Origin 若存在：其 host 必须等于请求 Host，或 Origin 命中 allowedOrigins（devApi 才含 5173）；
 * - Sec-Fetch-Site 若存在：只允许 same-origin / none；
 * - 两者都不存在（本机 CLI/curl）→ 允许进入后续 token/冷却检查。
 */
export function isAllowedPostRequest({ origin, secFetchSite, host } = {}, config) {
  const originValue = typeof origin === 'string' ? origin.trim() : '';
  if (originValue !== '') {
    const normalizedOrigin = normalizeOrigin(originValue);
    if (!normalizedOrigin) return false;
    const requestHost = normalizeHost(host);
    let originHost = '';
    try {
      originHost = new URL(originValue).host.toLowerCase();
    } catch {
      return false;
    }
    const hostMatches = requestHost !== '' && originHost === requestHost;
    const allowedOrigins = Array.isArray(config?.allowedOrigins) ? config.allowedOrigins : [];
    const inAllowList = allowedOrigins.some((entry) => normalizeOrigin(entry) === normalizedOrigin);
    if (!hostMatches && !inAllowList) return false;
  }

  const fetchSite = typeof secFetchSite === 'string' ? secFetchSite.trim().toLowerCase() : '';
  if (fetchSite !== '' && !POST_FETCH_SITES.has(fetchSite)) return false;
  return true;
}

function getHeaderValue(headers, name) {
  if (!headers || typeof headers !== 'object') return undefined;
  const lower = name.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(headers, lower)) return headers[lower];
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return headers[key];
  }
  return undefined;
}

export function isLoopbackAddress(address) {
  if (typeof address !== 'string') return false;
  let value = address.trim().toLowerCase();
  if (!value) return false;
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);
  if (value.startsWith('::ffff:')) value = value.slice('::ffff:'.length);
  if (LOOPBACK_HOSTNAMES.has(value)) return true;
  const match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (!match) return false;
  return match.slice(1).every((octet) => Number(octet) <= 255);
}

/**
 * 是否为本机 CLI 触发：必须同时满足
 * - X-Hoso-Cli: 1；
 * - 无 Origin；
 * - 无 Sec-Fetch-Site；
 * - remoteAddress 属于 loopback。
 * 浏览器跨站请求无法满足（Origin / Sec-Fetch-Site 由浏览器强制附加）。
 */
export function isCliTrigger({ headers, origin, secFetchSite, remoteAddress } = {}) {
  const headerValue = getHeaderValue(headers, 'x-hoso-cli');
  const cliFlag = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (String(cliFlag ?? '').trim() !== '1') return false;

  const originValue = origin !== undefined ? origin : getHeaderValue(headers, 'origin');
  const fetchSiteValue = secFetchSite !== undefined ? secFetchSite : getHeaderValue(headers, 'sec-fetch-site');
  if (typeof originValue === 'string' && originValue.trim() !== '') return false;
  if (originValue !== undefined && originValue !== null && typeof originValue !== 'string') return false;
  if (typeof fetchSiteValue === 'string' && fetchSiteValue.trim() !== '') return false;
  if (fetchSiteValue !== undefined && fetchSiteValue !== null && typeof fetchSiteValue !== 'string') return false;

  return isLoopbackAddress(remoteAddress);
}

/** 判断 Content-Type 头的媒体类型是否为 application/json（忽略参数与大小写）。 */
export function isApplicationJsonContentType(value) {
  return typeof value === 'string' && value.split(';')[0].trim().toLowerCase() === 'application/json';
}

/** 生产静态与 API 共用的安全响应头（逐字，见 §6.4）。 */
export function securityHeaders() {
  return {
    'Content-Security-Policy': CSP_HEADER,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  };
}
