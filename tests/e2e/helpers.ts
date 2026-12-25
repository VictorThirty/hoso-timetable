import path from 'node:path';

import { expect, type Page, type Route } from '@playwright/test';

import {
  FIXTURE_NOWS,
  makeRuntimeBody as makeRuntimeBodyRaw,
  makeScheduleDoc as makeScheduleDocRaw,
} from '../../test/fixtures/schedule-fixtures.js';
import type { ScheduleResponse } from '../../src/types';

export { FIXTURE_NOWS };

/**
 * Task 11 离线验收公共助手（测试数据只在 test/fixtures/ 与 tests/e2e/）。
 * - page.route 拦截所有 /api/* 与封面图，永不访问真实网络；
 * - 设备时钟 + 响应 serverNow 决定业务时间；
 * - 统一 LCP/CLS 观察、无横向溢出判定、对比度与形状审计工具。
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
const makeScheduleDoc = makeScheduleDocRaw as (options?: { name?: string }) => any;
const makeRuntimeBody = makeRuntimeBodyRaw as (doc: any, options?: RuntimeOptions) => ScheduleResponse;

export const GET_PATTERN = '**/api/schedule**';
export const POST_PATTERN = '**/api/refresh**';
export const API_PATTERN = '**/api/*';
export const COVER_PATTERN = /^https:\/\/s4\.anilist\.co\//;
export const SCREENSHOT_DIR = path.resolve('test-results/screenshots');

/** 1×1 透明 PNG：离线满足封面请求。 */
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

export type FixtureName =
  | 'ready'
  | 'empty-today'
  | 'multi-edge'
  | 'empty-week'
  | 'stale'
  | 'new-week';

export interface RuntimeOptions {
  nowIso?: string;
  isStale?: boolean;
  lastError?: { code: string; message: string } | null;
  refreshing?: boolean;
  manualCooldownSec?: number;
  manualRefreshAvailableAt?: string | null;
  authRequired?: boolean;
  lastAttemptAt?: string | null;
  lastOk?: boolean;
}

export type RouteResolver = (route: Route, count: number) => void | Promise<void>;

export interface RouteHandle {
  count(): number;
}

export interface PerformanceMetrics {
  lcp: number | null;
  cls: number;
}

export interface ReadyHandle {
  body: ScheduleResponse | null;
  consoleErrors: string[];
  getCount(): number;
  metrics(): Promise<PerformanceMetrics>;
}

/** 生成固定名称夹具的 200 运行时响应体（默认 nowIso 取该夹具的固定时刻）。 */
export function makeBody(
  name: FixtureName = 'ready',
  nowIso: string = FIXTURE_NOWS[name],
  options: RuntimeOptions = {},
): ScheduleResponse {
  return makeRuntimeBody(makeScheduleDoc({ name }), { ...options, nowIso });
}

/** 统一的 JSON 响应（no-store，避免浏览器缓存干扰轮询计数）。 */
export function json(route: Route, status: number, body: unknown, headers: Record<string, string> = {}): Promise<void> {
  return route.fulfill({
    status,
    contentType: 'application/json',
    headers: { 'Cache-Control': 'no-store', ...headers },
    body: JSON.stringify(body),
  });
}

/** 503 / 错误信封（ruling：{error:{code,message,runId,attemptedAt?,retryAfterSec?}}）。 */
export function errorBody(
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
): { error: Record<string, unknown> } {
  return {
    error: {
      code,
      message,
      runId: 'run-e2e-t11',
      attemptedAt: '2026-12-19T11:00:00.000Z',
      ...extra,
    },
  };
}

/** 202 preparing 信封（ruling：{status:'preparing',message,runId,serverNow}）。 */
export function preparingBody(nowIso: string, message = '正在准备第一份数据。'): Record<string, unknown> {
  return { status: 'preparing', message, runId: 'run-e2e-t11', serverNow: new Date(nowIso).toISOString() };
}

export interface FollowsMockControl {
  /** 重置“服务端”清单与 revision（用于重新播种 localStorage 后模拟全新服务端）。 */
  reset(ids?: number[]): void;
  getIds(): number[];
  getRevision(): number;
}

interface FollowsMockState {
  mediaIds: number[];
  revision: number;
  control: FollowsMockControl;
}

const followsMocks = new WeakMap<Page, FollowsMockState>();

function normalizePositiveIds(values: unknown): number[] {
  if (!Array.isArray(values)) return [];
  const out = new Set<number>();
  for (const value of values) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) out.add(value);
  }
  return [...out].sort((a, b) => a - b);
}

/** 跨源（如 file:// Origin null → 127.0.0.1）route.fulfill 所需的 CORS 响应头。 */
export function corsHeaders(request: { headers(): Record<string, string> }): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': request.headers()['origin'] ?? '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Hoso-Local-Client, Accept',
    'Access-Control-Allow-Private-Network': 'true',
  };
}

/**
 * 有状态的本机追番 API stub（GET/import/sync/PUT/DELETE），按 page 用 WeakMap 隔离状态。
 * 注册在离线兜底路由之后以优先匹配（Playwright 后注册优先）；重复调用同一 page 复用原状态与控制对象。
 */
export async function mockFollowsApi(page: Page, initialIds: number[] = []): Promise<FollowsMockControl> {
  const existing = followsMocks.get(page);
  if (existing) return existing.control;

  const state: FollowsMockState = {
    mediaIds: normalizePositiveIds(initialIds),
    revision: 0,
    control: {
      reset(ids: number[] = []) {
        state.mediaIds = normalizePositiveIds(ids);
        state.revision = 0;
      },
      getIds: () => [...state.mediaIds],
      getRevision: () => state.revision,
    },
  };
  followsMocks.set(page, state);

  const envelope = () => ({
    mediaIds: [...state.mediaIds],
    revision: state.revision,
    serverNow: new Date().toISOString(),
  });
  const respond = (route: Route, status: number, body: unknown) =>
    route.fulfill({
      status,
      contentType: 'application/json',
      headers: { ...corsHeaders(route.request()), 'Cache-Control': 'no-store' },
      body: JSON.stringify(body),
    });

  await page.route('**/api/follows**', async (route) => {
    const request = route.request();
    const method = request.method();
    const pathname = new URL(request.url()).pathname;

    if (method === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders(request), body: '' });
      return;
    }

    if (method === 'GET' && pathname === '/api/follows') {
      await respond(route, 200, envelope());
      return;
    }

    if (method === 'POST' && pathname === '/api/follows/import') {
      let parsed: { mediaIds?: unknown } = {};
      try {
        parsed = JSON.parse(request.postData() || '{}');
      } catch {
        parsed = {};
      }
      const merged = new Set(state.mediaIds);
      let changed = false;
      for (const id of normalizePositiveIds(parsed.mediaIds)) {
        if (!merged.has(id)) {
          merged.add(id);
          changed = true;
        }
      }
      if (changed) {
        state.mediaIds = [...merged].sort((a, b) => a - b);
        state.revision += 1;
      }
      await respond(route, 200, envelope());
      return;
    }

    if (method === 'POST' && pathname === '/api/follows/sync') {
      let parsed: { ops?: unknown } = {};
      try {
        parsed = JSON.parse(request.postData() || '{}');
      } catch {
        parsed = {};
      }
      const set = new Set(state.mediaIds);
      let changed = false;
      if (Array.isArray(parsed.ops)) {
        for (const op of parsed.ops) {
          if (!op || typeof op !== 'object') continue;
          const { mediaId, followed } = op as { mediaId?: unknown; followed?: unknown };
          if (typeof mediaId !== 'number' || !Number.isSafeInteger(mediaId) || mediaId <= 0) continue;
          if (typeof followed !== 'boolean') continue;
          if (followed && !set.has(mediaId)) {
            set.add(mediaId);
            changed = true;
          } else if (!followed && set.has(mediaId)) {
            set.delete(mediaId);
            changed = true;
          }
        }
      }
      if (changed) {
        state.mediaIds = [...set].sort((a, b) => a - b);
        state.revision += 1;
      }
      await respond(route, 200, envelope());
      return;
    }

    const itemMatch = /^\/api\/follows\/(\d+)$/.exec(pathname);
    if (itemMatch && (method === 'PUT' || method === 'DELETE')) {
      const mediaId = Number(itemMatch[1]);
      let followed = false;
      if (method === 'PUT') {
        try {
          const body = JSON.parse(request.postData() || '{}') as { followed?: unknown };
          followed = body.followed === true;
        } catch {
          followed = false;
        }
      }
      const set = new Set(state.mediaIds);
      const had = set.has(mediaId);
      if (followed) set.add(mediaId);
      else set.delete(mediaId);
      if (had !== followed) {
        state.mediaIds = [...set].sort((a, b) => a - b);
        state.revision += 1;
      }
      await respond(route, 200, envelope());
      return;
    }

    await respond(route, 405, { error: { code: 'method_not_allowed', message: '不支持的追番接口请求。' } });
  });

  return state.control;
}

/**
 * 先装离线兜底路由：任何未单独拦截的 /api/* 返回 404 JSON，封面图返回本地微小 PNG，
 * 并默认挂上有状态追番 stub（避免 /api/follows 404 产生 console error 或落入本地模式）。
 * Playwright 路由按后注册优先匹配，故必须在 mockSchedule/mockRefresh 之前调用。
 */
export async function installOfflineRoutes(page: Page): Promise<void> {
  await page.route('**/api/presence**', async (route) => {
    await json(route, 200, { ok: true });
  });
  await page.route(API_PATTERN, async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const headers = { 'Access-Control-Allow-Origin': route.request().headers()['origin'] ?? '*' };
    if (pathname === '/api/presence') {
      await json(route, 200, { ok: true }, headers);
      return;
    }
    if (pathname === '/api/health') {
      // presence.ts 每 30s 探测 GET /api/health；与 fixture-server 一致返回 200，避免控制台 404 报错
      await json(route, 200, { app: 'hoso-timetable' }, headers);
      return;
    }
    await json(route, 404, errorBody('not_found', '夹具不提供该接口。'), headers);
  });
  await page.route(COVER_PATTERN, async (route) => {
    await route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG });
  });
  await mockFollowsApi(page);
}

/** 拦截 GET /api/schedule：可传固定响应体或按请求序号逐步返回的 resolver。 */
export async function mockSchedule(
  page: Page,
  resolverOrBody: RouteResolver | object,
): Promise<RouteHandle> {
  let count = 0;
  await page.route(GET_PATTERN, async (route) => {
    count += 1;
    if (typeof resolverOrBody === 'function') {
      await (resolverOrBody as RouteResolver)(route, count);
      return;
    }
    await json(route, 200, resolverOrBody);
  });
  return { count: () => count };
}

/** 拦截 POST /api/refresh：handler 收到 route 与请求序号。 */
export async function mockRefresh(page: Page, handler: RouteResolver): Promise<RouteHandle> {
  let count = 0;
  await page.route(POST_PATTERN, async (route) => {
    count += 1;
    await handler(route, count);
  });
  return { count: () => count };
}

/**
 * 在页面脚本执行前安装 LCP / CLS 观察器（buffered，避免错过首屏条目）。
 * 结果留在 window.__hosoPerf 上，任何时刻可读。
 */
export async function installLcpObserver(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const store = { lcp: null as number | null, cls: 0, shifts: 0 };
    (window as unknown as { __hosoPerf: typeof store }).__hosoPerf = store;
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const lcp = entry as PerformanceEntry & { startTime: number };
          store.lcp = store.lcp === null ? lcp.startTime : Math.max(store.lcp, lcp.startTime);
        }
      }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
          if (shift.hadRecentInput) continue;
          store.cls += shift.value ?? 0;
          store.shifts += 1;
        }
      }).observe({ type: 'layout-shift', buffered: true });
    } catch {
      // 不支持 PerformanceObserver 的浏览器由 metrics() 暴露 null/0。
    }
  });
}

/**
 * 等待首屏布局稳定：自托管字体加载与 .ef-in-power 入场动画（520ms + 延迟，
 * transform 期间点击命中点会落在 main 上）都会让 Playwright 的
 * scrollIntoViewIfNeeded 反复滚动（实测 424px），令“切日不滚动”断言误报。
 * 只等字体与有限时长的动画结束（排除无限循环动画），不改变任何断言语义。
 */
export async function waitForLayout(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const root = document.querySelector('.hoso-app') ?? document.documentElement;
    const animations = root
      .getAnimations({ subtree: true })
      .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime));
    await Promise.all(animations.map((animation) => animation.finished.catch(() => undefined)));
  });
}

/** 读取 LCP（ms）与累计 CLS。 */
export async function readPerformance(page: Page): Promise<PerformanceMetrics> {
  return page.evaluate(() => {
    const store = (window as unknown as { __hosoPerf?: { lcp: number | null; cls: number } }).__hosoPerf;
    return { lcp: store?.lcp ?? null, cls: store?.cls ?? 0 };
  });
}

/**
 * 安装设备时钟、离线路由、API 夹具并打开 ready 首屏。
 * - clock='fixed'（默认）：install + setFixedTime，Date 恒定但定时器真实运行；
 * - clock='paused'：install + pauseAt，定时器只由 page.clock.runFor 推进；
 * - clock='flowing'：只 install，时间自然流动。
 * 返回体、GET 计数、LCP/CLS 读取器与 console error 收集器。
 */
export async function gotoReady(
  page: Page,
  fixtureName: FixtureName = 'ready',
  nowIso: string = FIXTURE_NOWS[fixtureName],
  options: RuntimeOptions & {
    clock?: 'fixed' | 'paused' | 'flowing';
    body?: ScheduleResponse | null;
    schedule?: RouteResolver;
  } = {},
): Promise<ReadyHandle> {
  const { clock = 'fixed', schedule, ...runtime } = options;
  const body = 'body' in options ? (options.body ?? null) : makeBody(fixtureName, nowIso, runtime);
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(error.message));

  await page.clock.install({ time: new Date(nowIso) });
  if (clock === 'fixed') await page.clock.setFixedTime(new Date(nowIso));
  if (clock === 'paused') await page.clock.pauseAt(new Date(nowIso));
  await installLcpObserver(page);
  await installOfflineRoutes(page);
  const handle = await mockSchedule(page, schedule ?? body ?? {});
  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await waitForLayout(page);
  return {
    body,
    consoleErrors,
    getCount: handle.count,
    metrics: () => readPerformance(page),
  };
}

/**
 * Windows 经典滚动条 + `scrollbar-gutter: stable` 下的“无横向溢出”统一判定：
 * `documentElement.scrollWidth <= documentElement.clientWidth`（+0.5px 容差），
 * 且 scrollWidth <= innerWidth，且 main/footer/header 内可见元素不越出视口左右边界。
 * `innerWidth - clientWidth` 是预留滚动条槽，不算溢出。
 */
export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const result = await page.evaluate(() => {
    const vw = window.innerWidth;
    const doc = document.documentElement;
    const offenders: string[] = [];
    for (const el of Array.from(document.querySelectorAll('main *, footer *, header *'))) {
      if (el.closest('.hoso-sr-only')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right > vw + 0.5 || rect.left < -0.5) {
        const cls = (el.getAttribute('class') ?? '').split(' ')[0];
        offenders.push(`${el.tagName}.${cls}@${Math.round(rect.left)}-${Math.round(rect.right)}`);
      }
    }
    return {
      scrollOk: doc.scrollWidth <= doc.clientWidth + 0.5 && doc.scrollWidth <= vw + 0.5,
      bodyOk: document.body.scrollWidth <= vw + 0.5,
      scrollWidth: doc.scrollWidth,
      clientWidth: doc.clientWidth,
      offenders: offenders.slice(0, 12),
    };
  });
  expect(result.offenders, `横向溢出元素：${result.offenders.join(', ')}`).toEqual([]);
  expect(result.scrollOk, `scrollWidth=${result.scrollWidth} clientWidth=${result.clientWidth}`).toBe(true);
  expect(result.bodyOk).toBe(true);
}

/** 键盘 Enter 打开详情弹窗（整行是唯一停靠点）。 */
export async function openDetailByKeyboard(page: Page, rowIndex = 0) {
  const row = page.locator('.sched-list .sched-row').nth(rowIndex);
  await row.focus();
  await expect(row).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog = page.locator('dialog.detail-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('open', '');
  return { row, dialog };
}

// ---------- 对比度 / 有效背景色 ----------

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** 解析 computed color / background-color 的 rgb()/rgba()/#hex；透明返回 alpha=0。 */
export function parseColor(value: string): Rgba {
  const text = (value ?? '').trim().toLowerCase();
  if (text === '' || text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (text === 'none') return { r: 0, g: 0, b: 0, a: 0 };
  const rgb = /^rgba?\(([^)]+)\)$/.exec(text);
  if (rgb) {
    const parts = rgb[1].split(/[,/\s]+/).filter(Boolean).map((part) => Number.parseFloat(part));
    return { r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0, a: parts[3] ?? 1 };
  }
  const hex = /^#([0-9a-f]{3,8})$/.exec(text);
  if (hex) {
    let h = hex[1];
    if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
    return {
      r: Number.parseInt(h.slice(0, 2), 16),
      g: Number.parseInt(h.slice(2, 4), 16),
      b: Number.parseInt(h.slice(4, 6), 16),
      a: h.length === 8 ? Number.parseInt(h.slice(6, 8), 16) / 255 : 1,
    };
  }
  return { r: 0, g: 0, b: 0, a: 1 };
}

/** alpha 合成：把 fg 叠在 bg 上。 */
export function blend(fg: Rgba, bg: Rgba): Rgba {
  const a = Math.min(1, Math.max(0, fg.a));
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function luminance(color: Rgba): number {
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

/** WCAG 2.x 对比度（1..21），输入 computed rgb()/rgba() 字符串。 */
export function contrast(fg: string, bg: string): number {
  const a = luminance(blend(parseColor(fg), parseColor(bg)));
  const b = luminance(parseColor(bg));
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * 取元素的有效背景色：沿祖先链找到第一个非透明 backgroundColor 并逐层 alpha 合成，
 * 最终落在 html/body 的纸色上。返回 computed `rgb(r, g, b)` 字符串。
 */
export async function effectiveBackground(page: Page, selector: string): Promise<string> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error(`缺少元素 ${sel}`);
    const parse = (value: string) => {
      const m = /^rgba?\(([^)]+)\)$/.exec((value ?? '').trim().toLowerCase());
      if (!m) return { r: 0, g: 0, b: 0, a: 0 };
      const p = m[1].split(/[,/\s]+/).filter(Boolean).map(Number.parseFloat);
      return { r: p[0] ?? 0, g: p[1] ?? 0, b: p[2] ?? 0, a: p[3] ?? 1 };
    };
    const stack: { r: number; g: number; b: number; a: number }[] = [];
    let node: Element | null = el;
    while (node) {
      const c = parse(getComputedStyle(node).backgroundColor);
      if (c.a > 0) stack.push(c);
      if (c.a >= 1) break;
      node = node.parentElement;
    }
    let out = { r: 255, g: 255, b: 255, a: 1 };
    for (const c of stack.reverse()) {
      out = {
        r: c.r * c.a + out.r * (1 - c.a),
        g: c.g * c.a + out.g * (1 - c.a),
        b: c.b * c.a + out.b * (1 - c.a),
        a: 1,
      };
    }
    return `rgb(${Math.round(out.r)}, ${Math.round(out.g)}, ${Math.round(out.b)})`;
  }, selector);
}

/** 读取元素前景色与有效背景色，便于在 Node 侧调用 contrast()。 */
export async function colorPair(page: Page, selector: string): Promise<{ fg: string; bg: string }> {
  const fg = await page.locator(selector).first().evaluate((el) => getComputedStyle(el).color);
  return { fg, bg: await effectiveBackground(page, selector) };
}

/** 记录隐藏 live region 的每次实际文本变化（断言“不每秒改 / 只播报一次”）。 */
export async function watchLiveRegion(page: Page): Promise<void> {
  await page.evaluate(() => {
    const el = document.querySelector('.hoso-app > [role="status"]');
    if (!el) throw new Error('缺少隐藏 role="status" live region');
    const store = window as unknown as { __hosoLive: string[] };
    store.__hosoLive = [];
    let last = el.textContent ?? '';
    new MutationObserver(() => {
      const current = el.textContent ?? '';
      if (current !== last) {
        last = current;
        store.__hosoLive.push(current);
      }
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });
}

export async function readLiveSequence(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __hosoLive?: string[] }).__hosoLive ?? []);
}
