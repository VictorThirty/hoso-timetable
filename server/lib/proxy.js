/**
 * 代理配置：仅当代理 URL 非空时创建 undici ProxyAgent。
 *
 * 只返回 `{ dispatcher, enabled }`，不保存、不打印、不序列化带凭据的代理 URL；
 * 日志与错误只应描述“已启用代理”。
 */

import { ProxyAgent } from 'undici';

/**
 * 从环境变量解析代理 URL：优先 HOSO_HTTPS_PROXY，其次标准 HTTPS_PROXY / https_proxy。
 * 返回去除首尾空白后的非空字符串，否则 null。
 */
export function resolveProxyUrl(env = process.env) {
  if (!env || typeof env !== 'object') return null;
  for (const key of ['HOSO_HTTPS_PROXY', 'HTTPS_PROXY', 'https_proxy']) {
    const value = env[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return null;
}

/**
 * 创建代理 dispatcher。`proxyUrl` 为空/空白时返回 `{dispatcher: null, enabled: false}`。
 */
export function createProxyDispatcher(proxyUrl) {
  if (typeof proxyUrl !== 'string' || proxyUrl.trim() === '') {
    return { dispatcher: null, enabled: false };
  }
  return { dispatcher: new ProxyAgent(proxyUrl.trim()), enabled: true };
}
