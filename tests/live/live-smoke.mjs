/**
 * 可选联网冒烟测试（npm run test:live，不进默认 npm test）：
 * 顺序执行 AniList 极简查询探针与 jsDelivr bangumi-data HEAD，60 秒总超时；
 * 成功打印延迟与模式（直连/代理），失败退出码 1。不读取/写入数据目录、不输出令牌或代理 URL。
 */

import { createFetchJson, createRefreshBudget } from '../../server/lib/fetch-json.js';
import { ERROR_MESSAGES } from '../../server/lib/errors.js';
import { createProxyDispatcher, resolveProxyUrl } from '../../server/lib/proxy.js';
import { createAniListProvider } from '../../server/providers/anilist.js';
import { readBangumiVersion } from '../../server/providers/bangumi-data.js';

const TOTAL_TIMEOUT_MS = 60_000;
const SINGLE_TIMEOUT_MS = 15_000;

function formatError(error) {
  if (error && typeof error.code === 'string' && ERROR_MESSAGES[error.code]) {
    return `${error.code}：${ERROR_MESSAGES[error.code]}`;
  }
  return error && error.message ? error.message : String(error);
}

async function main() {
  const proxyUrl = resolveProxyUrl(process.env);
  const { dispatcher, enabled } = createProxyDispatcher(proxyUrl ?? '');
  const mode = enabled ? '代理' : '直连';
  const startedAt = Date.now();
  const budget = createRefreshBudget(TOTAL_TIMEOUT_MS, Date.now);
  const remaining = () => Math.max(0, TOTAL_TIMEOUT_MS - (Date.now() - startedAt));

  const { fetchJson } = createFetchJson({
    now: Date.now,
    ...(dispatcher ? { dispatcher } : {}),
  });

  try {
    // 1) AniList 极简查询
    const anilist = createAniListProvider({ fetchJson });
    const probe = await anilist.probe({ budget });
    console.log(`AniList：OK（${Math.round(probe.latencyMs)}ms，${mode}）`);

    // 2) jsDelivr bangumi-data HEAD（不下载全文）
    const left = remaining();
    if (left <= 0) throw Object.assign(new Error('总超时 60 秒已耗尽'), { code: 'timeout' });
    const version = readBangumiVersion();
    const url = `https://cdn.jsdelivr.net/npm/bangumi-data@${encodeURIComponent(version)}/dist/data.json`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(SINGLE_TIMEOUT_MS, left));
    const jsdelivrStartedAt = Date.now();
    let response;
    try {
      const init = {
        method: 'HEAD',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      };
      if (dispatcher) init.dispatcher = dispatcher;
      response = await fetch(url, init);
    } finally {
      clearTimeout(timer);
    }
    const latencyMs = Math.max(0, Date.now() - jsdelivrStartedAt);
    if (!response || response.status < 200 || response.status >= 400) {
      throw Object.assign(new Error(`jsDelivr 返回 HTTP ${response ? response.status : '无响应'}`), {
        code: 'upstream_5xx',
      });
    }
    console.log(`jsDelivr：OK（${latencyMs}ms，${mode}）`);
    console.log(`联网冒烟通过（总耗时 ${Date.now() - startedAt}ms）。`);
    return 0;
  } catch (error) {
    console.error(`联网冒烟失败：${formatError(error)}`);
    return 1;
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(`联网冒烟失败：${formatError(error)}`);
    process.exitCode = 1;
  },
);
