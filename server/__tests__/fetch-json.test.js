import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createFetchJson,
  createRefreshBudget,
  parseRetryAfter,
} from '../lib/fetch-json.js';
import { createProxyDispatcher } from '../lib/proxy.js';
import { RefreshError } from '../lib/errors.js';

const encoder = new TextEncoder();

function makeResponse({ status = 200, headers = {}, body = '', failBodyRead = false } = {}) {
  const hdrs = new Headers(headers);
  return {
    status,
    headers: hdrs,
    async arrayBuffer() {
      if (failBodyRead) throw new Error('body should not be read');
      const text = typeof body === 'string' ? body : JSON.stringify(body);
      const buf = encoder.encode(text);
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
  };
}

function jsonHeaders(extra = {}) {
  return { 'content-type': 'application/json; charset=utf-8', ...extra };
}

test('429 按 Retry-After 秒数等待，503 退避，最多 3 次尝试', async () => {
  const calls = [];
  const responses = [
    () => makeResponse({ status: 429, headers: jsonHeaders({ 'retry-after': '2' }), body: '{"error":"rate"}' }),
    () => makeResponse({ status: 503, headers: jsonHeaders(), body: '{}' }),
    () =>
      makeResponse({
        status: 200,
        headers: jsonHeaders({ date: 'Sat, 19 Dec 2026 04:00:00 GMT' }),
        body: '{"data":1}',
      }),
  ];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return responses[calls.length - 1]();
  };
  const sleeps = [];
  const sleep = async (ms) => {
    sleeps.push(ms);
  };
  const nowMs = 1_000_000;
  const { fetchJson } = createFetchJson({ fetchImpl, sleep, random: () => 0, now: () => nowMs });
  const budget = createRefreshBudget(55_000, () => nowMs);
  const res = await fetchJson({
    url: 'https://example.test/graphql',
    method: 'POST',
    body: '{}',
    headers: { 'Content-Type': 'application/json' },
    budget,
    maxBytes: 1024,
  });

  assert.equal(res.attempts, 3);
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { data: 1 });
  assert.equal(res.dateHeader, 'Sat, 19 Dec 2026 04:00:00 GMT');
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [2000, 3000]);
  assert.equal(budget.requests, 3);
  // 默认请求头 Accept / User-Agent，且调用方头保留
  assert.equal(calls[0].init.headers.Accept, 'application/json');
  assert.match(calls[0].init.headers['User-Agent'], /^HosoTimetable\//);
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
});

test('429 重试带 0–250ms 抖动，Retry-After 上限 10s，HTTP 日期按 now 解析', async () => {
  const nowMs = Date.parse('2026-12-19T04:00:00.000Z');
  const retryDate = new Date(nowMs + 3000).toUTCString();
  const sleeps = [];
  const sleep = async (ms) => {
    sleeps.push(ms);
  };
  const fetchImpl = (() => {
    let n = 0;
    return async () => {
      n += 1;
      if (n === 1) {
        return makeResponse({ status: 429, headers: jsonHeaders({ 'retry-after': retryDate }), body: '{}' });
      }
      return makeResponse({ status: 200, headers: jsonHeaders(), body: '{"ok":true}' });
    };
  })();
  const { fetchJson } = createFetchJson({ fetchImpl, sleep, random: () => 0, now: () => nowMs });
  const budget = createRefreshBudget(55_000, () => nowMs);
  const res = await fetchJson({ url: 'https://example.test/x', budget, maxBytes: 1024 });
  assert.equal(res.attempts, 2);
  assert.deepEqual(sleeps, [3000]);

  // 抖动：random=0.4 → floor(0.4*251)=100
  const sleeps2 = [];
  const fetchImpl2 = (() => {
    let n = 0;
    return async () => {
      n += 1;
      if (n === 1) {
        return makeResponse({ status: 429, headers: jsonHeaders({ 'retry-after': '2' }), body: '{}' });
      }
      if (n === 2) {
        return makeResponse({ status: 503, headers: jsonHeaders(), body: '{}' });
      }
      return makeResponse({ status: 200, headers: jsonHeaders(), body: '{}' });
    };
  })();
  const { fetchJson: fetchJson2 } = createFetchJson({
    fetchImpl: fetchImpl2,
    sleep: async (ms) => sleeps2.push(ms),
    random: () => 0.4,
    now: () => nowMs,
  });
  await fetchJson2({ url: 'https://example.test/x', budget: createRefreshBudget(55_000, () => nowMs), maxBytes: 1024 });
  assert.deepEqual(sleeps2, [2100, 3100]);

  // Retry-After 30s → 上限 10s
  const sleeps3 = [];
  const { fetchJson: fetchJson3 } = createFetchJson({
    fetchImpl: (() => {
      let n = 0;
      return async () => {
        n += 1;
        if (n === 1) {
          return makeResponse({ status: 429, headers: jsonHeaders({ 'retry-after': '30' }), body: '{}' });
        }
        return makeResponse({ status: 200, headers: jsonHeaders(), body: '{}' });
      };
    })(),
    sleep: async (ms) => sleeps3.push(ms),
    random: () => 0,
    now: () => nowMs,
  });
  await fetchJson3({ url: 'https://example.test/x', budget: createRefreshBudget(55_000, () => nowMs), maxBytes: 1024 });
  assert.deepEqual(sleeps3, [10_000]);
});

test('429 重试耗尽抛 rate_limited 并带 status/retryAfterSec', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return makeResponse({ status: 429, headers: jsonHeaders({ 'retry-after': '2' }), body: '{}' });
  };
  const { fetchJson } = createFetchJson({
    fetchImpl,
    sleep: async () => {},
    random: () => 0,
    now: () => 1_000_000,
  });
  await assert.rejects(
    fetchJson({ url: 'https://example.test/x', budget: createRefreshBudget(55_000, () => 1_000_000), maxBytes: 1024 }),
    (err) => {
      assert.ok(err instanceof RefreshError);
      assert.equal(err.code, 'rate_limited');
      assert.equal(err.status, 429);
      assert.equal(err.retryAfterSec, 2);
      return true;
    },
  );
  assert.equal(calls, 3);
});

test('GraphQL 200 且 errors 非空抛 graphql_errors 且不重试', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return makeResponse({
      status: 200,
      headers: jsonHeaders(),
      body: JSON.stringify({ data: null, errors: [{ message: 'boom' }] }),
    });
  };
  const { fetchJson } = createFetchJson({
    fetchImpl,
    sleep: async () => {},
    random: () => 0,
    now: () => 1_000_000,
  });
  await assert.rejects(
    fetchJson({
      url: 'https://example.test/graphql',
      method: 'POST',
      body: '{}',
      graphql: true,
      budget: createRefreshBudget(55_000, () => 1_000_000),
      maxBytes: 1024,
    }),
    (err) => err instanceof RefreshError && err.code === 'graphql_errors',
  );
  assert.equal(calls, 1);
});

test('非 JSON Content-Type / 超大响应 / 坏 JSON / 预算不足均正确分类且不污染重试', async () => {
  // 非 JSON Content-Type
  let calls = 0;
  const fetchText = async () => {
    calls += 1;
    return makeResponse({ status: 200, headers: { 'content-type': 'text/html' }, body: '<html>' });
  };
  const { fetchJson: fj1 } = createFetchJson({ fetchImpl: fetchText, sleep: async () => {}, now: () => 1_000_000 });
  await assert.rejects(
    fj1({ url: 'https://example.test/x', budget: createRefreshBudget(55_000, () => 1_000_000), maxBytes: 1024 }),
    (err) => err.code === 'bad_payload',
  );
  assert.equal(calls, 1);

  // 超大响应
  let calls2 = 0;
  const fetchBig = async () => {
    calls2 += 1;
    return makeResponse({ status: 200, headers: jsonHeaders(), body: '{"x":"0123456789"}' });
  };
  const { fetchJson: fj2 } = createFetchJson({ fetchImpl: fetchBig, sleep: async () => {}, now: () => 1_000_000 });
  await assert.rejects(
    fj2({ url: 'https://example.test/x', budget: createRefreshBudget(55_000, () => 1_000_000), maxBytes: 5 }),
    (err) => err.code === 'payload_too_large',
  );
  assert.equal(calls2, 1);

  // 坏 JSON
  let calls3 = 0;
  const fetchBad = async () => {
    calls3 += 1;
    return makeResponse({ status: 200, headers: jsonHeaders(), body: '{not json' });
  };
  const { fetchJson: fj3 } = createFetchJson({ fetchImpl: fetchBad, sleep: async () => {}, now: () => 1_000_000 });
  await assert.rejects(
    fj3({ url: 'https://example.test/x', budget: createRefreshBudget(55_000, () => 1_000_000), maxBytes: 1024 }),
    (err) => err.code === 'bad_payload',
  );
  assert.equal(calls3, 1);

  // 预算为 0：不发请求
  let calls4 = 0;
  const fetchNever = async () => {
    calls4 += 1;
    return makeResponse({ status: 200, headers: jsonHeaders(), body: '{}' });
  };
  const { fetchJson: fj4 } = createFetchJson({ fetchImpl: fetchNever, sleep: async () => {}, now: () => 1_000_000 });
  const zeroBudget = createRefreshBudget(0, () => 1_000_000);
  await assert.rejects(
    fj4({ url: 'https://example.test/x', budget: zeroBudget, maxBytes: 1024 }),
    (err) => err.code === 'budget_exceeded',
  );
  assert.equal(calls4, 0);

  // 304 且 allowNotModified：不读正文
  let calls5 = 0;
  const fetch304 = async () => {
    calls5 += 1;
    return makeResponse({ status: 304, headers: {}, body: '', failBodyRead: true });
  };
  const { fetchJson: fj5 } = createFetchJson({ fetchImpl: fetch304, sleep: async () => {}, now: () => 1_000_000 });
  const res304 = await fj5({
    url: 'https://example.test/x',
    budget: createRefreshBudget(55_000, () => 1_000_000),
    maxBytes: 1024,
    allowNotModified: true,
  });
  assert.equal(res304.status, 304);
  assert.equal(res304.json, null);
  assert.equal(res304.attempts, 1);
  assert.equal(calls5, 1);

  // 304 未允许时按 bad_payload 处理
  const { fetchJson: fj6 } = createFetchJson({
    fetchImpl: async () => makeResponse({ status: 304, headers: {}, body: '', failBodyRead: true }),
    sleep: async () => {},
    now: () => 1_000_000,
  });
  await assert.rejects(
    fj6({ url: 'https://example.test/x', budget: createRefreshBudget(55_000, () => 1_000_000), maxBytes: 1024 }),
    (err) => err.code === 'bad_payload',
  );

  // 400 类错误不重试
  let calls7 = 0;
  const { fetchJson: fj7 } = createFetchJson({
    fetchImpl: async () => {
      calls7 += 1;
      return makeResponse({ status: 400, headers: jsonHeaders(), body: '{}' });
    },
    sleep: async () => {},
    now: () => 1_000_000,
  });
  await assert.rejects(
    fj7({ url: 'https://example.test/x', budget: createRefreshBudget(55_000, () => 1_000_000), maxBytes: 1024 }),
    (err) => err.code === 'bad_payload' && err.status === 400,
  );
  assert.equal(calls7, 1);
});

test('网络错误分类 dns_error/tls_error/network_unreachable，单请求超时 timeout 可重试', async () => {
  const classify = async (code) => {
    const err = Object.assign(new Error('fetch failed'), {
      cause: Object.assign(new Error('inner'), { code }),
    });
    const { fetchJson } = createFetchJson({
      fetchImpl: async () => {
        throw err;
      },
      sleep: async () => {},
      random: () => 0,
      now: () => 1_000_000,
    });
    try {
      await fetchJson({
        url: 'https://example.test/x',
        budget: createRefreshBudget(55_000, () => 1_000_000),
        maxBytes: 1024,
        retries: 1,
      });
      assert.fail('should throw');
    } catch (caught) {
      assert.ok(caught instanceof RefreshError);
      return caught.code;
    }
  };

  assert.equal(await classify('ENOTFOUND'), 'dns_error');
  assert.equal(await classify('EAI_AGAIN'), 'dns_error');
  assert.equal(await classify('CERT_HAS_EXPIRED'), 'tls_error');
  assert.equal(await classify('DEPTH_ZERO_SELF_SIGNED_CERT'), 'tls_error');
  assert.equal(await classify('ECONNREFUSED'), 'network_unreachable');
  assert.equal(await classify('ENETUNREACH'), 'network_unreachable');

  // 超时可重试：第 1 次永不返回（由超时中止），第 2 次 200
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return new Promise(() => {});
    return makeResponse({ status: 200, headers: jsonHeaders(), body: '{"ok":true}' });
  };
  const { fetchJson } = createFetchJson({
    fetchImpl,
    sleep: async () => {},
    random: () => 0,
    now: () => 1_000_000,
  });
  const res = await fetchJson({
    url: 'https://example.test/x',
    budget: createRefreshBudget(55_000, () => 1_000_000),
    maxBytes: 1024,
    timeoutMs: 20,
    retries: 2,
  });
  assert.equal(res.attempts, 2);
  assert.equal(calls, 2);
  assert.deepEqual(res.json, { ok: true });
});

test('每请求超时取 min(15000, 剩余预算)，重试延迟不越过整轮截止', async () => {
  let current = 1_000_000;
  const now = () => current;
  const timeouts = [];
  const { fetchJson } = createFetchJson({
    fetchImpl: (() => {
      let n = 0;
      return async () => {
        n += 1;
        if (n === 1) return makeResponse({ status: 503, headers: jsonHeaders(), body: '{}' });
        return makeResponse({ status: 200, headers: jsonHeaders(), body: '{"ok":true}' });
      };
    })(),
    sleep: async (ms) => {
      current += ms;
    },
    random: () => 0,
    now,
    setTimeoutImpl: (fn, ms) => {
      timeouts.push(ms);
      return setTimeout(fn, ms);
    },
    clearTimeoutImpl: clearTimeout,
  });
  const budget = createRefreshBudget(55_000, now);
  current += 50_000; // 剩余 5000
  const res = await fetchJson({ url: 'https://example.test/x', budget, maxBytes: 1024 });
  assert.equal(res.attempts, 2);
  assert.deepEqual(timeouts, [5000, 3500]);

  // 延迟+抖动超过剩余预算：直接抛最后错误，不再等待/重试
  let current2 = 2_000_000;
  const now2 = () => current2;
  let fetchCalls2 = 0;
  const sleeps2 = [];
  const { fetchJson: fj2 } = createFetchJson({
    fetchImpl: async () => {
      fetchCalls2 += 1;
      return makeResponse({ status: 503, headers: jsonHeaders(), body: '{}' });
    },
    sleep: async (ms) => sleeps2.push(ms),
    random: () => 0,
    now: now2,
  });
  const budget2 = createRefreshBudget(55_000, now2);
  current2 += 54_000; // 剩余 1000 < 1500
  await assert.rejects(
    fj2({ url: 'https://example.test/x', budget: budget2, maxBytes: 1024 }),
    (err) => err.code === 'upstream_5xx',
  );
  assert.equal(fetchCalls2, 1);
  assert.deepEqual(sleeps2, []);

  // 重试前预算已耗尽：抛 budget_exceeded
  let current3 = 3_000_000;
  const now3 = () => current3;
  let fetchCalls3 = 0;
  const sleeps3 = [];
  const { fetchJson: fj3 } = createFetchJson({
    fetchImpl: async () => {
      fetchCalls3 += 1;
      current3 += 5000; // 本次尝试耗尽 5000 预算
      return makeResponse({ status: 503, headers: jsonHeaders(), body: '{}' });
    },
    sleep: async (ms) => sleeps3.push(ms),
    random: () => 0,
    now: now3,
  });
  const budget3 = createRefreshBudget(5000, now3);
  await assert.rejects(
    fj3({ url: 'https://example.test/x', budget: budget3, maxBytes: 1024 }),
    (err) => err.code === 'budget_exceeded',
  );
  assert.equal(fetchCalls3, 1);
  assert.deepEqual(sleeps3, []);

  // 429 Retry-After 超过剩余预算：抛 rate_limited 不等待
  let current4 = 4_000_000;
  const now4 = () => current4;
  let fetchCalls4 = 0;
  const { fetchJson: fj4 } = createFetchJson({
    fetchImpl: async () => {
      fetchCalls4 += 1;
      return makeResponse({ status: 429, headers: jsonHeaders({ 'retry-after': '30' }), body: '{}' });
    },
    sleep: async () => {},
    random: () => 0,
    now: now4,
  });
  const budget4 = createRefreshBudget(55_000, now4);
  current4 += 50_000; // 剩余 5000 < 10000
  await assert.rejects(
    fj4({ url: 'https://example.test/x', budget: budget4, maxBytes: 1024 }),
    (err) => err.code === 'rate_limited' && err.retryAfterSec === 30,
  );
  assert.equal(fetchCalls4, 1);
});

test('createRefreshBudget 记录 limitMs/deadline/requests 与 remainingMs', () => {
  let current = 1000;
  const budget = createRefreshBudget(55_000, () => current);
  assert.equal(budget.limitMs, 55_000);
  assert.equal(budget.deadline, 56_000);
  assert.equal(budget.requests, 0);
  assert.equal(budget.remainingMs(), 55_000);
  budget.addRequest();
  budget.addRequest();
  assert.equal(budget.requests, 2);
  current = 60_000;
  assert.equal(budget.remainingMs(), 0);
});

test('parseRetryAfter 支持秒数与 HTTP 日期', () => {
  const nowMs = Date.parse('2026-12-19T04:00:00.000Z');
  assert.equal(parseRetryAfter('2', nowMs), 2000);
  assert.equal(parseRetryAfter(' 0 ', nowMs), 0);
  assert.equal(parseRetryAfter(new Date(nowMs + 3000).toUTCString(), nowMs), 3000);
  assert.equal(parseRetryAfter(new Date(nowMs - 3000).toUTCString(), nowMs), 0);
  assert.equal(parseRetryAfter('garbage', nowMs), null);
  assert.equal(parseRetryAfter('', nowMs), null);
  assert.equal(parseRetryAfter(null, nowMs), null);
  assert.equal(parseRetryAfter(undefined, nowMs), null);
});

test('createProxyDispatcher 仅返回 dispatcher 与 enabled，不暴露凭据 URL', () => {
  assert.deepEqual(createProxyDispatcher(''), { dispatcher: null, enabled: false });
  assert.deepEqual(createProxyDispatcher('   '), { dispatcher: null, enabled: false });
  assert.deepEqual(createProxyDispatcher(undefined), { dispatcher: null, enabled: false });

  const result = createProxyDispatcher('http://user:secret@proxy.local:8080');
  assert.equal(result.enabled, true);
  assert.ok(result.dispatcher);
  assert.deepEqual(Object.keys(result).sort(), ['dispatcher', 'enabled']);
  assert.equal('url' in result, false);
  assert.equal(JSON.stringify(result).includes('secret'), false);
});
