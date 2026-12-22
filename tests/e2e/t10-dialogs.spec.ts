import { test, expect, type Page, type Route } from '@playwright/test';

import {
  FIXTURE_NOWS,
  makeRuntimeBody as makeRuntimeBodyRaw,
  makeScheduleDoc as makeScheduleDocRaw,
} from '../../test/fixtures/schedule-fixtures.js';
import type { ScheduleResponse } from '../../src/types';

// 夹具 JS 工厂的 nowIso 默认参数会被 TS 推断为单一字面量；E2E 需要任意 nowIso，故收窄为显式签名。
/* eslint-disable @typescript-eslint/no-explicit-any */
const makeScheduleDoc = makeScheduleDocRaw as (options?: { name?: string }) => any;
const makeRuntimeBody = makeRuntimeBodyRaw as (
  doc: any,
  options?: {
    nowIso?: string;
    isStale?: boolean;
    lastError?: { code: string; message: string } | null;
    refreshing?: boolean;
    manualCooldownSec?: number;
    manualRefreshAvailableAt?: string | null;
    authRequired?: boolean;
    lastAttemptAt?: string | null;
  },
) => ScheduleResponse;

/**
 * Task 10 弹窗 / 全量 UI 状态机 / 跨周轮询 / 减少动效 E2E（全部离线：page.route 拦截 /api/*，夹具仅测试数据）。
 * - [T10-DETAIL] 详情字段回退、外链安全属性、断点、焦点锁在模态内且关闭回原行
 * - [T10-REFRESH-OK] 同周更新成功：工作态、成功摘要、toast 真实条数、完成态一次、黄旗消失、冷却后自动开始
 * - [T10-REFRESH-FAIL] 502 黄旗与旧数据保留、冷却重试；关闭后后台继续并以新周完成
 * - [T10-AUTH] authRequired 口令表单、401 可改正、token 不落 storage/URL
 * - [T10-INIT] 无缓存 202→202→200（200ms 内不闪骨架、2s 轮询）；503 面板 + 重试更新/重新载入
 * - [T10-ROLLOVER] 周一 00:00 后旧周 200/202 不改列表，匹配新周后重置今天；15s 超时停止轮询并出黄旗
 * - [T10-RM] prefers-reduced-motion：未知进度静态 24 格（前 6 格黄）+ 文案，无循环动画；toast 无过渡
 * - [T10-FIX-BUSY] 冻结 meta.refreshing:true 的 200 快照不产生永久忙碌态；忙碌只由客户端 working 驱动
 * - [T10-FIX-ROLLOVER-REFRESH] 跨周等待期间手动更新返回旧周：冻结 UI 不变，仍按成功收尾且轮询继续
 * - [T10-DESC-ZH] 中文简介优先、英文折叠、来源标注与缺失回退
 */

test.describe.configure({ timeout: 180_000 });

const GET_PATTERN = '**/api/schedule';
const POST_PATTERN = '**/api/refresh';
const COVER_PATTERN = /^https:\/\/s4\.anilist\.co\//;
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

type Gate = { promise: Promise<void>; release: () => void };

function makeGate(): Gate {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function json(route: Route, status: number, body: unknown): Promise<void> {
  return route.fulfill({
    status,
    contentType: 'application/json',
    headers: { 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
  });
}

function errorBody(code: string, message: string, extra: Record<string, unknown> = {}) {
  return {
    error: {
      code,
      message,
      runId: 'run-e2e',
      attemptedAt: '2026-12-19T11:00:00.000Z',
      ...extra,
    },
  };
}

async function mockCovers(page: Page): Promise<void> {
  await page.route(COVER_PATTERN, async (route) => {
    await route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG });
  });
}

/** 固定浏览器时钟（Date.now 恒定、定时器真实运行）并打开页面。 */
async function openFixed(page: Page, nowIso: string, body: unknown): Promise<void> {
  await mockCovers(page);
  await page.clock.setFixedTime(new Date(nowIso));
  await page.route(GET_PATTERN, async (route) => {
    if (route.request().method() === 'GET') await json(route, 200, body);
    else await route.fulfill({ status: 405, body: '' });
  });
  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
}

/** 安装可控时钟并暂停（页面 JS 定时器只在 runFor 时触发）。 */
async function openPaused(page: Page, nowIso: string): Promise<void> {
  await page.clock.install({ time: new Date(nowIso) });
  await page.clock.pauseAt(new Date(nowIso));
}

function readyBody(
  nowIso: string = FIXTURE_NOWS.ready,
  options: Parameters<typeof makeRuntimeBody>[1] = {},
): ScheduleResponse {
  return makeRuntimeBody(makeScheduleDoc({ name: 'ready' }), { nowIso, ...options });
}

function globalNotice(page: Page) {
  return page.locator('.hoso-sched-col .ef-notice');
}

function rows(page: Page) {
  return page.locator('.sched-list .sched-row');
}

test('[T10-DETAIL] 详情字段回退、外链安全属性、断点、焦点锁在模态内且关闭回原行', async ({ page }) => {
  const body = readyBody();
  // 周一 810002 去掉 bangumiUrl，用于验证 Bangumi 搜索回退链接（仍保留别名/官方站/简介/评分）。
  const fallbackItem = body.items.find((item) => item.mediaId === 810002)!;
  fallbackItem.bangumiUrl = null;
  fallbackItem.bangumiId = null;
  const satItems = body.items
    .filter((item) => item.weekday === 6)
    .sort((a, b) => a.airingAt - b.airingAt);
  const blankItem = satItems[0];
  expect(blankItem.mediaId).toBe(810001);
  expect(blankItem.cover).toBeNull();
  expect(blankItem.averageScore).toBeNull();
  expect(blankItem.description).toBe('');
  expect(blankItem.episodes).toBeNull();
  expect(blankItem.duration).toBeNull();

  await openFixed(page, FIXTURE_NOWS.ready, body);
  const listRows = rows(page);
  await expect(listRows).toHaveCount(12);

  // 键盘 Enter 打开第一条（全空字段夹具）
  const firstRow = listRows.nth(0);
  await firstRow.focus();
  await expect(firstRow).toBeFocused();
  await page.keyboard.press('Enter');

  const dialog = page.locator('dialog.detail-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('open', '');
  expect(await dialog.evaluate((el) => (el as HTMLDialogElement).matches(':modal'))).toBe(true);

  // 打开时锁 body 滚动；初始焦点落在关闭按钮
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden');
  const closeBtn = dialog.getByRole('button', { name: '关闭详情' });
  await expect(closeBtn).toBeFocused();
  const closeBox = await closeBtn.boundingBox();
  expect(closeBox).not.toBeNull();
  expect(Math.round(closeBox!.width)).toBe(44);
  expect(Math.round(closeBox!.height)).toBe(44);

  // 头部眉标与标题/原名/罗马字语言标注
  await expect(dialog.locator('.detail-eyebrow')).toHaveText('// ANIME FILE / #810001');
  const title = dialog.locator('#detail-title');
  await expect(title).toHaveText(blankItem.title);
  await expect(dialog.locator('.detail-native')).toHaveText(blankItem.titleNative);
  await expect(dialog.locator('.detail-native')).toHaveAttribute('lang', 'ja');
  await expect(dialog.locator('.detail-romaji')).toHaveText(blankItem.titleRomaji);
  await expect(dialog.locator('.detail-romaji')).toHaveAttribute('lang', 'en');
  await expect(dialog.locator('.detail-tri')).toHaveCount(1);
  await expect(dialog.locator('.detail-tri')).toHaveAttribute('aria-hidden', 'true');
  await expect(dialog.locator('.detail-tri i')).toHaveCount(3);

  // 封面占位（role=img + aria-label，无裂图）
  const coverPlaceholder = dialog.getByRole('img', { name: '暂无封面' });
  await expect(coverPlaceholder).toHaveCount(1);
  await expect(dialog.locator('img')).toHaveCount(0);

  // 字段与空态逐字
  const fields = dialog.locator('.detail-fields');
  await expect(fields).toContainText('本周播出时间');
  await expect(fields).toContainText('2026.12.19 周六 09:00');
  await expect(fields).toContainText('第 1 话');
  await expect(fields).toContainText('状态');
  await expect(fields).toContainText('已播出');
  await expect(fields).toContainText('评分');
  await expect(fields).toContainText('暂无评分');
  await expect(fields).toContainText('总话数');
  await expect(fields).toContainText('全话数未定');
  await expect(fields).toContainText('单集时长');
  await expect(fields).toContainText('未标注');
  await expect(fields).toContainText('类型');
  await expect(fields).toContainText('日常');
  await expect(fields).toContainText('制作公司');
  await expect(fields).toContainText('长标题工房');
  await expect(fields).toContainText('开播季');
  await expect(fields).toContainText('2026 秋');
  await expect(fields).toContainText('开播日');
  await expect(fields).toContainText('2026.10.02');

  // 简介：加粗标签 + 空态
  await expect(dialog.locator('.detail-desc')).toContainText('简介');
  await expect(dialog.locator('.detail-desc-text')).toHaveText('暂无简介。');

  // 外链：AniList + 真实 Bangumi 条目；无官方网站不渲染该按钮
  const actions = dialog.locator('.detail-actions');
  const anilist = actions.getByRole('link', { name: '在 AniList 查看' });
  await expect(anilist).toHaveAttribute('href', blankItem.siteUrl);
  await expect(anilist).toHaveAttribute('target', '_blank');
  await expect(anilist).toHaveAttribute('rel', 'noopener noreferrer');
  const bangumi = actions.getByRole('link', { name: 'Bangumi 条目' });
  await expect(bangumi).toHaveAttribute('href', blankItem.bangumiUrl!);
  await expect(bangumi).toHaveAttribute('target', '_blank');
  await expect(bangumi).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(actions.getByRole('link', { name: '官方网站' })).toHaveCount(0);
  const bottomClose = actions.getByRole('button', { name: '关闭', exact: true });
  await expect(bottomClose).toHaveCount(1);
  const allLinks = dialog.locator('a[href^="http"]');
  const linkCount = await allLinks.count();
  expect(linkCount).toBeGreaterThanOrEqual(2);
  for (let i = 0; i < linkCount; i += 1) {
    await expect(allLinks.nth(i)).toHaveAttribute('target', '_blank');
    await expect(allLinks.nth(i)).toHaveAttribute('rel', 'noopener noreferrer');
  }
  expect(await dialog.innerText()).not.toContain('·');

  // 焦点锁在模态内：从关闭按钮连续 Tab 不逃出 dialog
  await closeBtn.focus();
  for (let i = 0; i < 10; i += 1) {
    await page.keyboard.press('Tab');
    const inside = await dialog.evaluate((el) => el.contains(document.activeElement));
    expect(inside).toBe(true);
  }

  // Esc 关闭：等待退出动画结束；焦点回原触发行；body 滚动恢复
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(firstRow).toBeFocused();
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('');

  // 第二条：有封面 / 评分 / 简介 / 官方网站 / Bangumi 条目（周六 10:00）
  const richItem = satItems.find((item) => item.mediaId === 810054)!;
  expect(richItem).toBeTruthy();
  expect(richItem.officialSite).toBeTruthy();
  expect(richItem.cover).toBeTruthy();
  const richIndex = satItems.findIndex((item) => item.mediaId === 810054);
  const richRow = listRows.nth(richIndex);
  await richRow.click();
  await expect(dialog).toBeVisible();
  const coverImg = dialog.locator('img.hoso-cover.is-detail');
  await expect(coverImg).toHaveCount(1);
  await expect(coverImg).toHaveAttribute('alt', `《${richItem.title}》封面`);
  await expect(title).toHaveText(richItem.title);
  await expect(dialog.locator('.detail-fields')).toContainText('94 / 100');
  await expect(dialog.locator('.detail-fields')).toContainText('全 13 话');
  await expect(dialog.locator('.detail-fields')).toContainText('23 分钟');
  await expect(dialog.locator('.detail-fields')).toContainText('J.C.STAFF');
  await expect(dialog.locator('.detail-desc-text')).toHaveText(richItem.description);
  await expect(dialog.locator('.detail-aliases')).toHaveCount(0);
  const official = dialog.locator('.detail-actions').getByRole('link', { name: '官方网站' });
  await expect(official).toHaveAttribute('href', richItem.officialSite!);
  await expect(official).toHaveAttribute('target', '_blank');
  await expect(official).toHaveAttribute('rel', 'noopener noreferrer');
  const bangumiEntry = dialog.locator('.detail-actions').getByRole('link', { name: 'Bangumi 条目' });
  await expect(bangumiEntry).toHaveAttribute('href', richItem.bangumiUrl!);
  const coverBox = await coverImg.boundingBox();
  expect(coverBox).not.toBeNull();
  expect(coverBox!.width / coverBox!.height).toBeCloseTo(2 / 3, 1);

  // 断点：≥720 两列 11rem；641–719 窄双列 8.5rem + 标题 1.4rem；≤640 单列（头部 6.5rem + 1fr）且无横向溢出
  const gridInfo = () =>
    dialog.evaluate((el) => {
      const scroll = el.querySelector('.detail-scroll') as HTMLElement;
      const titleEl = el.querySelector('#detail-title') as HTMLElement;
      const cs = getComputedStyle(scroll);
      return {
        columns: cs.gridTemplateColumns.split(' ').filter(Boolean),
        areas: cs.gridTemplateAreas,
        titleFont: parseFloat(getComputedStyle(titleEl).fontSize),
        scrollOverflowY: cs.overflowY,
        dialogBox: (el as HTMLElement).getBoundingClientRect().toJSON() as DOMRect,
        closeBox: (el.querySelector('.detail-close') as HTMLElement).getBoundingClientRect().toJSON() as DOMRect,
        vw: document.documentElement.clientWidth,
      };
    });

  const at1440 = await gridInfo();
  expect(at1440.columns).toHaveLength(2);
  expect(parseFloat(at1440.columns[0])).toBeCloseTo(176, 0); // 11rem
  expect(at1440.scrollOverflowY).toBe('auto');

  await page.setViewportSize({ width: 720, height: 900 });
  const at720 = await gridInfo();
  expect(at720.columns).toHaveLength(2);
  expect(parseFloat(at720.columns[0])).toBeCloseTo(176, 0);

  await page.setViewportSize({ width: 719, height: 900 });
  const at719 = await gridInfo();
  expect(at719.columns).toHaveLength(2);
  expect(parseFloat(at719.columns[0])).toBeCloseTo(136, 0); // 8.5rem
  expect(at719.titleFont).toBeCloseTo(22.4, 1); // 1.4rem

  await page.setViewportSize({ width: 641, height: 900 });
  const at641 = await gridInfo();
  expect(at641.columns).toHaveLength(2);
  expect(parseFloat(at641.columns[0])).toBeCloseTo(136, 0);

  await page.setViewportSize({ width: 640, height: 900 });
  const at640 = await gridInfo();
  expect(at640.areas).toContain('cover heading');
  expect(at640.areas).toContain('fields fields');
  expect(parseFloat(at640.columns[0])).toBeCloseTo(104, 0); // 6.5rem
  expect(at640.dialogBox.left).toBeGreaterThanOrEqual(0);
  expect(at640.dialogBox.right).toBeLessThanOrEqual(at640.vw + 0.5);
  expect(at640.closeBox.bottom).toBeLessThanOrEqual(900);
  expect(at640.closeBox.right).toBeLessThanOrEqual(at640.vw + 0.5);

  await page.setViewportSize({ width: 375, height: 812 });
  const at375 = await gridInfo();
  expect(at375.areas).toContain('cover heading');
  expect(at375.areas).toContain('fields fields');
  expect(at375.dialogBox.left).toBeGreaterThanOrEqual(0);
  expect(at375.dialogBox.right).toBeLessThanOrEqual(375 + 0.5);
  expect(at375.closeBox.right).toBeLessThanOrEqual(375 + 0.5);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

  await page.setViewportSize({ width: 1440, height: 900 });

  // 点击遮罩（event.target === dialog）关闭；焦点回第二行
  await dialog.evaluate((el) => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await expect(dialog).toHaveCount(0);
  await expect(richRow).toBeFocused();
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('');

  // 第三条（周一 810002）：别名 + 无 bangumiUrl 时回退 Bangumi 搜索链接；底部“关闭”按钮关闭并回焦
  const rail = page.getByRole('group', { name: '按星期筛选' });
  await rail.getByRole('button', { name: '周一 12.14，12 条更新', exact: true }).click();
  await expect(page.locator('#schedule-title')).toHaveText('周一更新');
  const mondayItems = body.items
    .filter((item) => item.weekday === 1)
    .sort((a, b) => a.airingAt - b.airingAt);
  const mondayIndex = mondayItems.findIndex((item) => item.mediaId === 810002);
  const mondayRow = rows(page).nth(mondayIndex);
  await mondayRow.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#detail-title')).toHaveText(fallbackItem.title);
  await expect(dialog.locator('.detail-aliases')).toContainText('别名');
  await expect(dialog.locator('.detail-aliases')).toContainText('藥屋少女的呢喃');
  const bangumiSearch = dialog.locator('.detail-actions').getByRole('link', { name: 'Bangumi 搜索' });
  await expect(bangumiSearch).toHaveAttribute(
    'href',
    `https://bgm.tv/subject_search/${encodeURIComponent(fallbackItem.title)}?cat=2`,
  );
  await expect(bangumiSearch).toHaveAttribute('target', '_blank');
  await expect(bangumiSearch).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(dialog.locator('.detail-actions').getByRole('link', { name: 'Bangumi 条目' })).toHaveCount(0);
  await dialog.locator('.detail-actions').getByRole('button', { name: '关闭', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(mondayRow).toBeFocused();
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('');
});

test('[T10-REFRESH-OK] 更新成功替换数据、toast 真实条数、命令栏完成态一次、黄旗消失与冷却后自动开始', async ({
  page,
}) => {
  const nowIso = FIXTURE_NOWS.ready;
  await openPaused(page, nowIso);
  await mockCovers(page);

  const initialBody = readyBody(nowIso, {
    lastError: { code: 'upstream_5xx', message: '数据源暂时不可用，请稍后再试。' },
  });
  // 同周更新后的响应：generatedAt 前进 5 分钟，不再带 lastError
  const nextBody = readyBody('2026-12-19T19:05:00+08:00');
  nextBody.meta.generatedAt = '2026-12-19T11:05:00.000Z';

  let getCount = 0;
  await page.route(GET_PATTERN, async (route) => {
    getCount += 1;
    await json(route, 200, initialBody);
  });
  const firstGate = makeGate();
  let postCount = 0;
  await page.route(POST_PATTERN, async (route) => {
    postCount += 1;
    if (postCount === 1) await firstGate.promise;
    await json(route, 200, nextBody);
  });

  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  expect(getCount).toBe(1);

  // 初始黄旗：优先级 5（本周内自动更新失败）
  const notice = globalNotice(page);
  await expect(notice).toHaveCount(1);
  await expect(notice).toHaveText(
    '每天 04:00 的自动更新失败：数据源暂时不可用，请稍后再试。正在使用 2026.12.19 19:00 的数据。',
  );
  await expect(notice).toHaveAttribute('data-flag', '失败');
  await expect(notice).toHaveAttribute('role', 'alert');

  // 先切到周三（同周更新后应保留日期）
  const rail = page.getByRole('group', { name: '按星期筛选' });
  await rail.getByRole('button', { name: '周三 12.16，13 条更新', exact: true }).click();
  await expect(page.locator('#schedule-title')).toHaveText('周三更新');
  await expect(rows(page)).toHaveCount(13);

  // 监听命令栏“更新数据”按钮的 ef-done 次数
  await page.evaluate(() => {
    const btn = document.querySelector('.hoso-refresh-btn');
    if (!btn) throw new Error('缺少命令栏更新按钮');
    const store = window as unknown as { __hosoDone: number };
    store.__hosoDone = 0;
    new MutationObserver(() => {
      if (btn.classList.contains('ef-done')) store.__hosoDone += 1;
    }).observe(btn, { attributes: true, attributeFilter: ['class'] });
  });

  // 点击命令栏更新数据：冷却 0 且无需口令 → 立即 POST，弹窗进入工作态
  await page.locator('header').getByRole('button', { name: '更新数据' }).click();
  expect(postCount).toBe(1);
  const dialog = page.locator('dialog.refresh-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.refresh-eyebrow')).toHaveText('// DATA REFRESH / 数据更新');
  await expect(dialog.locator('.refresh-facts')).toContainText('AniList');
  await expect(dialog.locator('.refresh-facts')).toContainText('bangumi-data');
  await expect(dialog.locator('.refresh-facts')).toContainText('2026.12.19 19:00');
  await expect(dialog.locator('.refresh-facts')).toContainText('04:00');

  const working = dialog.locator('.refresh-working');
  await expect(working).toBeVisible();
  const progress = working.locator('.ef-progress.is-unknown');
  await expect(progress).toHaveAttribute('role', 'progressbar');
  await expect(progress).toHaveAttribute('aria-valuetext', '进度未知');
  await expect(progress).toHaveAttribute('aria-label', '正在更新数据');
  await expect(working).toContainText('正在拉取当季排期与本周放送…');
  const workingBtn = working.locator('.refresh-working-btn');
  await expect(workingBtn).toHaveText('更新中');
  await expect(workingBtn).toHaveAttribute('aria-busy', 'true');
  await expect(workingBtn).toBeDisabled();
  await expect(page.locator('header').getByRole('button', { name: '更新数据' })).toHaveAttribute(
    'aria-busy',
    'true',
  );
  // 弹窗打开时优先级 5 黄旗被模态遮挡但仍在 DOM；不出现优先级 6 文案
  await expect(dialog).not.toContainText('正在更新数据，当前显示的是上次缓存。');

  // 放行：成功面板 + 摘要 + 来源模式
  firstGate.release();
  const success = dialog.locator('.refresh-success');
  await expect(success).toBeVisible();
  await expect(dialog.locator('.refresh-success-summary')).toHaveText('当季开播 122 部 / 本周 81 条更新');
  await expect(dialog.locator('.refresh-source')).toContainText('AniList');
  await expect(dialog.locator('.refresh-source')).toContainText('bangumi-data');
  const doneBtn = dialog.locator('.refresh-done-btn');
  await expect(doneBtn).toHaveText('完成');
  await expect(doneBtn).toBeFocused();

  // 主数据替换（同周：保留周三 13 条；上次成功时间前进到 19:05），黄旗消失
  await expect(page.locator('#schedule-title')).toHaveText('周三更新');
  await expect(rows(page)).toHaveCount(13);
  await expect(page.locator('#data')).toContainText('2026.12.19 19:05');
  await expect(globalNotice(page)).toHaveCount(0);

  // toast 真实条数，2 秒后自动消失
  const toast = page.locator('.ef-toast');
  await expect(toast).toBeVisible();
  await expect(toast).toHaveText('数据已更新：本周 81 条更新。');

  // 命令栏完成态只触发一次；完成后按钮恢复可用
  const doneCount = () =>
    page.evaluate(() => (window as unknown as { __hosoDone: number }).__hosoDone);
  await expect.poll(doneCount).toBe(1);
  const headerRefresh = page.locator('header').getByRole('button', { name: '更新数据' });
  await expect(headerRefresh).toHaveAttribute('aria-busy', 'false');
  await expect(headerRefresh).toBeEnabled();
  // 完成态 600ms 后只移除一次（clock 由 runFor 推进）
  await page.clock.runFor(700);
  await expect(page.locator('.hoso-refresh-btn')).not.toHaveClass(/ef-done/);
  expect(await doneCount()).toBe(1);
  await expect(toast).toBeVisible();

  // 点“完成”关闭弹窗；toast 2 秒后消失（clock 由 runFor 推进）
  await doneBtn.click();
  await expect(dialog).toHaveCount(0);
  await page.clock.runFor(2100);
  await expect(toast).toHaveCount(0);
  expect(await doneCount()).toBe(1);

  // 冷却内重开：显示“操作太频繁，请 N 秒后再试。”按钮禁用；冷却到 0 自动发起更新一次
  await headerRefresh.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.refresh-cooldown')).toContainText('操作太频繁，请');
  await expect(dialog.locator('.refresh-cooldown')).toContainText('秒后再试。');
  const startBtn = dialog.locator('.refresh-start-btn');
  await expect(startBtn).toBeDisabled();
  expect(postCount).toBe(1);

  await page.clock.runFor(10_500);
  await expect.poll(() => postCount).toBe(2);
  await expect(dialog.locator('.refresh-success-summary')).toHaveText('当季开播 122 部 / 本周 81 条更新');
  // 自动开始只发起一次
  await page.clock.runFor(3_000);
  expect(postCount).toBe(2);
  await expect(dialog.locator('.refresh-done-btn')).toBeVisible();
});

test('[T10-REFRESH-FAIL] 502 黄旗与旧数据保留、冷却重试；关闭后后台继续并以新周完成', async ({
  page,
}) => {
  const nowIso = FIXTURE_NOWS.ready;
  await openPaused(page, nowIso);
  await mockCovers(page);

  const initialBody = readyBody(nowIso);
  const newWeekBody = makeRuntimeBody(makeScheduleDoc({ name: 'new-week' }), {
    nowIso: FIXTURE_NOWS['new-week'],
  });

  await page.route(GET_PATTERN, async (route) => {
    await json(route, 200, initialBody);
  });
  const failGate = makeGate();
  const okGate = makeGate();
  const postAuth: string[] = [];
  let postCount = 0;
  await page.route(POST_PATTERN, async (route) => {
    postCount += 1;
    postAuth.push(route.request().headers()['authorization'] ?? '');
    if (postCount === 1) {
      await failGate.promise;
      await json(route, 502, errorBody('upstream_5xx', '数据源暂时不可用，请稍后再试。'));
      return;
    }
    await okGate.promise;
    await json(route, 200, newWeekBody);
  });

  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('.hoso-hero-facts')).toContainText('本周 81 条更新');
  await expect(rows(page)).toHaveCount(12);
  await expect(globalNotice(page)).toHaveCount(0);

  // 第一次更新：工作态 → 502
  const headerRefresh = page.locator('header').getByRole('button', { name: '更新数据' });
  await headerRefresh.click();
  const dialog = page.locator('dialog.refresh-dialog');
  await expect(dialog.locator('.refresh-working')).toBeVisible();
  failGate.release();

  // 错误面板：黄旗失败 Notice + 原因 + 上次成功时间 + 重试/关闭；冷却中重试禁用并显示剩余秒
  await expect(dialog.locator('.refresh-error')).toBeVisible();
  const errNotice = dialog.locator('.refresh-error-notice');
  await expect(errNotice).toHaveAttribute('data-flag', '失败');
  await expect(errNotice).toHaveText('数据源暂时不可用，请稍后再试。');
  await expect(dialog.locator('.refresh-error')).toContainText('上次成功更新');
  await expect(dialog.locator('.refresh-error')).toContainText('2026.12.19 19:00');
  const retryBtn = dialog.locator('.refresh-retry-btn');
  await expect(retryBtn).toHaveText('重试');
  await expect(retryBtn).toBeDisabled();
  await expect(dialog.locator('.refresh-retry-cooldown')).toContainText('秒');
  const closeBtn = dialog.locator('.refresh-close-btn');
  await expect(closeBtn).toHaveText('关闭');

  // 主数据保留旧 81 条与今日 12 行；全局黄旗出现（优先级 5）
  await expect(rows(page)).toHaveCount(12);
  await expect(page.locator('.hoso-hero-facts')).toContainText('本周 81 条更新');
  const notice = globalNotice(page);
  await expect(notice).toHaveCount(1);
  await expect(notice).toHaveAttribute('data-flag', '失败');
  await expect(notice).toContainText('更新失败');
  await expect(notice).toContainText('数据源暂时不可用，请稍后再试。');
  await expect(notice).toContainText('2026.12.19 19:00');

  // 冷却结束：重试恢复可用
  await page.clock.runFor(10_200);
  await expect(retryBtn).toBeEnabled();
  await expect(dialog.locator('.refresh-retry-cooldown')).toHaveCount(0);

  // 重试：POST #2 工作态；工作态允许关闭，后台继续（不取消请求）
  await retryBtn.click();
  await expect.poll(() => postCount).toBe(2);
  await expect(dialog.locator('.refresh-working')).toBeVisible();
  await expect(dialog.locator('.refresh-working .ef-progress')).toHaveAttribute('aria-valuetext', '进度未知');
  await expect(dialog.locator('.refresh-working-btn')).toHaveAttribute('aria-busy', 'true');
  await dialog.locator('.refresh-close').click();
  await expect(dialog).toHaveCount(0);

  // 关闭后：命令栏按钮忙碌、黄旗切到优先级 6
  await expect(headerRefresh).toHaveAttribute('aria-busy', 'true');
  await expect(headerRefresh).toBeDisabled();
  await expect(page.locator('.hoso-refresh-btn')).toContainText('更新中');
  await expect(notice).toHaveText('正在更新数据，当前显示的是上次缓存。');
  await expect(notice).toHaveAttribute('data-flag', '注意');
  // 旧数据仍可浏览
  await expect(rows(page)).toHaveCount(12);
  // 关闭时弹窗内 token 不出现
  expect(await page.evaluate(() => JSON.stringify(window.localStorage))).not.toContain('secret');

  // 后台完成：新周数据替换（周一 00:00:05 → 重置为今天周一，2 行）
  okGate.release();
  await expect(page.locator('#schedule-title')).toHaveText('周一更新');
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator('.hoso-board')).toContainText('2026.12.21');
  await expect(page.locator('.hoso-hero-facts')).toContainText('12.21—12.27');
  await expect(page.locator('.hoso-hero-facts')).toContainText('本周 4 条更新');
  await expect(globalNotice(page)).toHaveCount(0);
  await expect(headerRefresh).toHaveAttribute('aria-busy', 'false');
  await expect(headerRefresh).toBeEnabled();

  // toast 真实条数，2 秒后消失；命令栏完成态只一次
  const toast = page.locator('.ef-toast');
  await expect(toast).toBeVisible();
  await expect(toast).toHaveText('数据已更新：本周 4 条更新。');
  await page.clock.runFor(2100);
  await expect(toast).toHaveCount(0);
  expect(postAuth.every((value) => value === '')).toBe(true);
});

test('[T10-AUTH] authRequired 口令表单、401 可改正、token 不落 storage/URL', async ({ page }) => {
  const nowIso = FIXTURE_NOWS.ready;
  await openPaused(page, nowIso);
  await mockCovers(page);

  const body = readyBody(nowIso, { authRequired: true });
  await page.route(GET_PATTERN, async (route) => {
    await json(route, 200, body);
  });
  const seenTokens: string[] = [];
  const okGate = makeGate();
  let postCount = 0;
  await page.route(POST_PATTERN, async (route) => {
    postCount += 1;
    const header = route.request().headers()['authorization'] ?? '';
    seenTokens.push(header);
    if (header !== 'Bearer correct-secret') {
      await json(route, 401, errorBody('auth_failed', '管理口令不正确。'));
      return;
    }
    await okGate.promise;
    await json(route, 200, readyBody('2026-12-19T19:02:00+08:00', { authRequired: true }));
  });

  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');

  // authRequired：打开弹窗只显示口令表单，不自动 POST
  await page.locator('header').getByRole('button', { name: '更新数据' }).click();
  const dialog = page.locator('dialog.refresh-dialog');
  await expect(dialog).toBeVisible();
  expect(postCount).toBe(0);
  const input = dialog.getByLabel('管理口令');
  await expect(input).toHaveAttribute('type', 'password');
  await expect(input).toHaveAttribute('autocomplete', 'current-password');
  const submit = dialog.locator('.refresh-start-btn');
  await expect(submit).toHaveText('开始更新');

  // 错误口令 → 401：提示“管理口令不正确。”并允许继续编辑口令
  await input.fill('wrong-secret-123');
  await submit.click();
  expect(postCount).toBe(1);
  expect(seenTokens[0]).toBe('Bearer wrong-secret-123');
  await expect(dialog.locator('.refresh-auth-error')).toHaveText('管理口令不正确。');
  await expect(input).toBeEnabled();
  await expect(input).toHaveValue('wrong-secret-123');
  await expect(submit).toBeEnabled();
  expect(await dialog.locator('.refresh-auth').innerText()).not.toContain('wrong-secret-123');
  expect(await page.evaluate(() => JSON.stringify(window.localStorage))).not.toContain('wrong-secret-123');
  expect(await page.evaluate(() => JSON.stringify(window.sessionStorage))).not.toContain('wrong-secret-123');
  expect(page.url()).not.toContain('wrong-secret-123');

  // 正确口令 → 工作态 → 成功面板；token 只存在于组件 state
  await input.fill('correct-secret');
  await submit.click();
  await expect.poll(() => postCount).toBe(2);
  expect(seenTokens[1]).toBe('Bearer correct-secret');
  await expect(dialog.locator('.refresh-working')).toBeVisible();
  await expect(dialog.locator('.refresh-working-btn')).toBeDisabled();
  okGate.release();
  await expect(dialog.locator('.refresh-success-summary')).toHaveText('当季开播 122 部 / 本周 81 条更新');
  expect(await page.evaluate(() => JSON.stringify(window.localStorage))).not.toContain('correct-secret');
  expect(await page.evaluate(() => document.body.innerText)).not.toContain('correct-secret');
  expect(page.url()).not.toContain('correct-secret');

  // 关闭后重新打开：口令已丢弃（空输入）
  await dialog.getByRole('button', { name: '完成' }).click();
  await expect(dialog).toHaveCount(0);
  // 冷却中仍可看到表单与口令为空
  await page.locator('header').getByRole('button', { name: '更新数据' }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('管理口令')).toHaveValue('');
  expect(await page.evaluate(() => JSON.stringify(window.localStorage))).not.toContain('correct-secret');
});

test('[T10-INIT] 无缓存 202→202→200（200ms 内不闪骨架、preparing 2s 轮询）；503 面板与重试', async ({
  page,
}) => {
  const nowIso = FIXTURE_NOWS.ready;
  await openPaused(page, nowIso);
  await mockCovers(page);

  // ---------- 分支 A：202 → 202 → 200 ----------
  const firstGetGate = makeGate();
  const readyBodyForInit = readyBody(nowIso);
  let getCount = 0;
  await page.route(GET_PATTERN, async (route) => {
    getCount += 1;
    const n = getCount;
    if (n === 1) {
      await firstGetGate.promise;
      await json(route, 202, {
        status: 'preparing',
        message: '正在准备第一份数据。',
        runId: 'run-init',
        serverNow: new Date(nowIso).toISOString(),
      });
      return;
    }
    if (n === 2) {
      await json(route, 202, {
        status: 'preparing',
        message: '正在准备第一份数据。',
        runId: 'run-init',
        serverNow: new Date('2026-12-19T19:00:02+08:00').toISOString(),
      });
      return;
    }
    await json(route, 200, readyBodyForInit);
  });

  await page.goto('/');
  await expect.poll(() => getCount).toBe(1);

  // 200ms 内不显示骨架，也不显示 preparing
  await page.clock.runFor(150);
  await expect(page.locator('.hoso-skeleton')).toHaveCount(0);
  await expect(page.locator('.hoso-preparing')).toHaveCount(0);

  // 超过 200ms 仍无响应 → 骨架出现（命令栏正常、role=status 文案）
  await page.clock.runFor(80);
  const skeleton = page.locator('.hoso-skeleton');
  await expect(skeleton).toBeVisible();
  await expect(page.locator('header')).toBeVisible();
  await expect(skeleton).toContainText('正在载入本周放送');
  await expect(skeleton).toHaveAttribute('role', 'status');
  expect(await page.locator('.hoso-app').getAttribute('data-ready')).toBeNull();

  // 202 preparing：全页“正在准备第一份数据” + 24 格不确定进度 + 文案；不出现骨架
  firstGetGate.release();
  const preparing = page.locator('.hoso-preparing');
  await expect(preparing).toBeVisible();
  await expect(preparing).toContainText('正在准备第一份数据');
  await expect(preparing).toContainText('正在拉取当季排期与本周放送…');
  const prepProgress = preparing.locator('.ef-progress.is-unknown');
  await expect(prepProgress).toHaveAttribute('role', 'progressbar');
  await expect(prepProgress).toHaveAttribute('aria-valuetext', '进度未知');
  await expect(prepProgress).toHaveAttribute('aria-label', '正在准备数据');
  await expect(page.locator('.hoso-skeleton')).toHaveCount(0);
  expect(await page.locator('.hoso-app').getAttribute('data-ready')).toBeNull();
  // 2s 内不轮询
  await page.clock.runFor(1900);
  expect(getCount).toBe(1);

  // 2s 后第二次 GET → 仍 202
  await page.clock.runFor(200);
  await expect.poll(() => getCount).toBe(2);
  await expect(preparing).toBeVisible();
  // 再 2s → 第三次 GET → 200 ready
  await page.clock.runFor(2000);
  await expect.poll(() => getCount).toBe(3);
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('h1')).toHaveText('本周放送');
  await expect(preparing).toHaveCount(0);
  await expect(rows(page)).toHaveCount(12);

  // ---------- 分支 B：新页面，无缓存 503 → 错误面板 → 重新载入 / 重试更新 ----------
  const page2 = await page.context().newPage();
  await openPaused(page2, nowIso);
  await mockCovers(page2);
  let get2 = 0;
  let post2 = 0;
  const retryGate = makeGate();
  const okBody = readyBody(nowIso);
  await page2.route(GET_PATTERN, async (route) => {
    get2 += 1;
    await json(
      route,
      503,
      errorBody('internal_error', '更新服务暂时不可用，请稍后再试。', {
        attemptedAt: '2026-12-19T11:00:00.000Z',
      }),
    );
  });
  await page2.route(POST_PATTERN, async (route) => {
    post2 += 1;
    await retryGate.promise;
    await json(route, 200, okBody);
  });

  await page2.goto('/');
  const failed = page2.locator('.hoso-failed');
  await expect(failed).toBeVisible();
  await expect(page2.locator('.hoso-skeleton')).toHaveCount(0);
  await expect(failed.locator('h2')).toHaveText('数据暂时没有到达');
  const failedNotice = failed.locator('.ef-notice');
  await expect(failedNotice).toHaveAttribute('data-flag', '失败');
  await expect(failedNotice).toHaveAttribute('role', 'alert');
  await expect(failedNotice).toHaveText('更新服务暂时不可用，请稍后再试。');
  await expect(failed).toContainText('上次尝试');
  await expect(failed).toContainText('2026.12.19 19:00');
  await expect(failed.getByRole('button', { name: '重试更新' })).toBeVisible();
  await expect(failed.getByRole('button', { name: '重新载入' })).toBeVisible();
  expect(get2).toBe(1);

  // 重新载入（GET）：再次 503 → 仍错误面板
  await failed.getByRole('button', { name: '重新载入' }).click();
  await expect.poll(() => get2).toBe(2);
  await expect(failed).toBeVisible();

  // 重试更新（POST）：aria-busy 工作态 → 200 ready
  const retryBtn = failed.getByRole('button', { name: '重试更新' });
  await retryBtn.click();
  await expect.poll(() => post2).toBe(1);
  await expect(page2.locator('.hoso-failed').getByRole('button', { name: /更新中|重试更新/ })).toHaveAttribute(
    'aria-busy',
    'true',
  );
  retryGate.release();
  await expect(page2.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(page2.locator('h1')).toHaveText('本周放送');
  await expect(rows(page2)).toHaveCount(12);
  await expect(failed).toHaveCount(0);
  await page2.close();
});

test('[T10-ROLLOVER] 周一 00:00 后旧周 200/202 不改列表，匹配新周后重置今天；15s 超时停止轮询并出黄旗', async ({
  page,
  context,
}) => {
  // ---------- 分支 A：旧周 200 → 202 → 新周 200 ----------
  const startIso = '2026-12-20T23:59:58+08:00'; // 周日 23:59:58
  const initialBody = readyBody(startIso);
  const oldWeek200 = readyBody('2026-12-21T00:00:03+08:00', { isStale: true });
  const newWeekBody = makeRuntimeBody(makeScheduleDoc({ name: 'new-week' }), {
    nowIso: '2026-12-21T00:00:07+08:00',
  });

  await mockCovers(page);
  await page.clock.setFixedTime(new Date(startIso));
  let getCount = 0;
  await page.route(GET_PATTERN, async (route) => {
    getCount += 1;
    const n = getCount;
    if (n === 1) return json(route, 200, initialBody);
    if (n === 2) return json(route, 200, oldWeek200);
    if (n === 3) {
      return json(route, 202, {
        status: 'preparing',
        message: '正在准备第一份数据。',
        runId: 'run-rollover',
        serverNow: new Date('2026-12-21T00:00:05+08:00').toISOString(),
      });
    }
    return json(route, 200, newWeekBody);
  });

  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  // 周日 23:59:58：今天周日，9 行；标题与看板日期
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);
  await expect(page.locator('.hoso-board')).toContainText('2026.12.20');
  await expect(page.locator('.hoso-hero-facts')).toContainText('本周 81 条更新');
  expect(getCount).toBe(1);

  // 推过周一 00:00：进入等待态，旧标题/日期/列表不变，黄旗提示“正在载入本周数据…”
  await page.clock.setFixedTime(new Date('2026-12-21T00:00:02+08:00'));
  const notice = globalNotice(page);
  await expect(notice).toHaveText('缓存还属于上一周，正在载入本周数据…', { timeout: 8000 });
  await expect(notice).toHaveAttribute('data-flag', '注意');
  await expect(notice).not.toHaveAttribute('role', 'alert');
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);
  await expect(page.locator('.hoso-board')).toContainText('2026.12.20');
  await expect(page.locator('.hoso-board')).toContainText('周日');
  await expect(page.locator('.hoso-hero-facts')).toContainText('12.14—12.20');
  await expect(page.locator('.hoso-hero-facts')).toContainText('本周 81 条更新');

  // 2s 轮询：第 2 次为旧周 200（isStale=true）→ 忽略，不改列表/标题/日期
  await expect.poll(() => getCount, { timeout: 8000 }).toBe(2);
  await page.waitForTimeout(150);
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);
  await expect(page.locator('.hoso-board')).toContainText('2026.12.20');
  await expect(page.locator('.hoso-hero-facts')).toContainText('本周 81 条更新');
  await expect(notice).toHaveText('缓存还属于上一周，正在载入本周数据…');

  // 第 3 次 202 → 仍忽略并继续
  await expect.poll(() => getCount, { timeout: 8000 }).toBe(3);
  await page.waitForTimeout(150);
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);

  // 第 4 次新周 200 → 替换数据、重置为今天（周一）、清空状态、退出等待
  await expect.poll(() => getCount, { timeout: 8000 }).toBe(4);
  await expect(page.locator('#schedule-title')).toHaveText('周一更新', { timeout: 5000 });
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator('.hoso-board')).toContainText('2026.12.21');
  await expect(page.locator('.hoso-board')).toContainText('周一');
  await expect(page.locator('.hoso-hero-facts')).toContainText('12.21—12.27');
  await expect(page.locator('.hoso-hero-facts')).toContainText('本周 4 条更新');
  await expect(notice).toHaveCount(0);
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');

  // ---------- 分支 B：15s 超时 → 停止轮询，保留旧列表并显示超时黄旗 ----------
  const page2 = await context.newPage();
  await mockCovers(page2);
  await page2.clock.setFixedTime(new Date(startIso));
  let get2 = 0;
  await page2.route(GET_PATTERN, async (route) => {
    get2 += 1;
    if (get2 === 1) return json(route, 200, initialBody);
    return json(route, 200, oldWeek200);
  });
  await page2.goto('/');
  await expect(page2.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(page2.locator('#schedule-title')).toHaveText('周日更新');

  await page2.clock.setFixedTime(new Date('2026-12-21T00:00:02+08:00'));
  const notice2 = globalNotice(page2);
  await expect(notice2).toHaveText('缓存还属于上一周，正在载入本周数据…', { timeout: 8000 });
  // 超时前至少轮询了 2 次（2s 间隔）
  await expect.poll(() => get2, { timeout: 8000 }).toBe(2);

  // 15s 后停止并切到超时文案；旧列表、旧标题、旧日期保留
  await expect(notice2).toHaveText('缓存还属于上一周，等待新数据超时，可点击更新数据。', {
    timeout: 22_000,
  });
  await expect(notice2).toHaveAttribute('data-flag', '注意');
  await expect(page2.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page2)).toHaveCount(9);
  await expect(page2.locator('.hoso-hero-facts')).toContainText('12.14—12.20');
  const countAtTimeout = get2;
  await page2.waitForTimeout(4500);
  expect(get2).toBe(countAtTimeout);
  await expect(page2.locator('#schedule-title')).toHaveText('周日更新');
  await page2.close();
});

test('[T10-RM] prefers-reduced-motion：未知进度静态 24 格（前 6 格黄）+ 文案，无循环动画', async ({
  page,
}) => {
  const nowIso = FIXTURE_NOWS.ready;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openFixed(page, nowIso, readyBody(nowIso));
  await mockCovers(page);

  const gate = makeGate();
  let postCount = 0;
  await page.route(POST_PATTERN, async (route) => {
    postCount += 1;
    await gate.promise;
    await json(route, 200, readyBody('2026-12-19T19:01:00+08:00'));
  });

  await page.locator('header').getByRole('button', { name: '更新数据' }).click();
  await expect.poll(() => postCount).toBe(1);
  const dialog = page.locator('dialog.refresh-dialog');
  await expect(dialog).toBeVisible();
  const working = dialog.locator('.refresh-working');
  await expect(working).toBeVisible();
  const progress = working.locator('.ef-progress.is-unknown');
  await expect(progress).toHaveAttribute('role', 'progressbar');
  await expect(progress).toHaveAttribute('aria-valuetext', '进度未知');
  await expect(progress).toHaveAttribute('aria-label', '正在更新数据');

  // 减少动效：静态 24 格、前 6 格黄（25%），并显示“正在更新（进度未知）”
  const rmText = working.locator('.hoso-rm-only');
  await expect(rmText).toBeVisible();
  await expect(rmText).toHaveText('正在更新（进度未知）');
  const barStyle = await working.locator('.ef-progress.is-unknown > i').evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      cells: cs.getPropertyValue('--cells').trim(),
      backgroundImage: cs.backgroundImage,
      maskImage: cs.maskImage || cs.webkitMaskImage,
      animationName: cs.animationName,
      animationDuration: cs.animationDuration,
    };
  });
  expect(barStyle.cells).toBe('24');
  expect(barStyle.backgroundImage).toContain('rgb(255, 250, 0)');
  expect(barStyle.backgroundImage).toContain('25%');
  expect(barStyle.maskImage).toContain('repeating-linear-gradient');
  expect(barStyle.animationName).toBe('none');

  // 按钮仍 aria-busy + disabled
  const workingBtn = working.locator('.refresh-working-btn');
  await expect(workingBtn).toHaveText('更新中');
  await expect(workingBtn).toHaveAttribute('aria-busy', 'true');
  await expect(workingBtn).toBeDisabled();

  // 无任何运行中的动画（含无限循环）
  const runningAnimations = await page.evaluate(() =>
    document
      .getAnimations()
      .filter((animation) => animation.playState === 'running')
      .map((animation) => (animation as CSSAnimation).animationName ?? 'unknown'),
  );
  expect(runningAnimations).toEqual([]);

  // 放行成功：toast 仍显示（无动画）并在约 2 秒后消失
  gate.release();
  await expect(dialog.locator('.refresh-success-summary')).toHaveText('当季开播 122 部 / 本周 81 条更新');
  const toast = page.locator('.ef-toast');
  await expect(toast).toBeVisible();
  await expect(toast).toHaveText('数据已更新：本周 81 条更新。');
  const toastAnimations = await page.evaluate(() => {
    const el = document.querySelector('.ef-toast');
    if (!el) return ['missing'];
    return getComputedStyle(el).animationName === 'none' ? [] : [getComputedStyle(el).animationName];
  });
  expect(toastAnimations).toEqual([]);
  await expect(dialog.getByRole('button', { name: '完成' })).toBeVisible();
  await expect(toast).toHaveCount(0, { timeout: 4000 });
});

test('[T10-FIX-BUSY] 冻结 meta.refreshing:true 不产生永久忙碌态，忙碌只由客户端 working 驱动', async ({
  page,
}) => {
  const nowIso = FIXTURE_NOWS.ready;
  // 200 快照恰好拍到服务端正在刷新：ready 之后不再 GET，该值是冻结的。
  await openFixed(page, nowIso, readyBody(nowIso, { refreshing: true }));

  const headerRefresh = page.locator('header').getByRole('button', { name: '更新数据' });
  await expect(headerRefresh).toHaveAttribute('aria-busy', 'false');
  await expect(headerRefresh).toBeEnabled();
  await expect(page.locator('.hoso-refresh-btn')).toContainText('更新数据');
  await expect(page.locator('.hoso-refresh-btn')).not.toHaveClass(/ef-done/);
  await expect(globalNotice(page)).toHaveCount(0); // 无优先级 6「正在更新数据…」黄旗
  // 停留一段时间，确认不会出现永久忙碌态 / 永久优先级 6 提示
  await page.waitForTimeout(600);
  await expect(headerRefresh).toHaveAttribute('aria-busy', 'false');
  await expect(headerRefresh).toBeEnabled();
  await expect(globalNotice(page)).toHaveCount(0);

  // 客户端 working 仍必须驱动命令栏忙碌态与弹窗关闭时的优先级 6 提示
  const gate = makeGate();
  let postCount = 0;
  await page.route(POST_PATTERN, async (route) => {
    postCount += 1;
    await gate.promise;
    await json(route, 200, readyBody('2026-12-19T19:01:00+08:00'));
  });
  await headerRefresh.click();
  await expect.poll(() => postCount).toBe(1);
  await expect(headerRefresh).toHaveAttribute('aria-busy', 'true');
  await expect(headerRefresh).toBeDisabled();
  await expect(page.locator('.hoso-refresh-btn')).toContainText('更新中');
  const dialog = page.locator('dialog.refresh-dialog');
  await expect(dialog.locator('.refresh-working')).toBeVisible();
  await dialog.locator('.refresh-close').click();
  await expect(dialog).toHaveCount(0);
  await expect(globalNotice(page)).toHaveText('正在更新数据，当前显示的是上次缓存。');
  await expect(globalNotice(page)).toHaveAttribute('data-flag', '注意');

  // 完成后忙碌态与优先级 6 提示一起消失
  gate.release();
  await expect(headerRefresh).toHaveAttribute('aria-busy', 'false');
  await expect(headerRefresh).toBeEnabled();
  await expect(globalNotice(page)).toHaveCount(0);
  await expect(page.locator('.ef-toast')).toHaveText('数据已更新：本周 81 条更新。');
});

test('[T10-FIX-ROLLOVER-REFRESH] 跨周等待期间手动更新返回旧周：冻结 UI 不变，成功收尾且轮询继续', async ({
  page,
}) => {
  const startIso = '2026-12-20T23:59:58+08:00'; // 旧周周日 23:59:58
  const initialBody = readyBody(startIso);
  const oldWeek200 = readyBody('2026-12-21T00:00:03+08:00', { isStale: true });
  const oldWeekPost = readyBody('2026-12-21T00:00:04+08:00', { isStale: true });
  // 给 POST 响应打上可辨识标记，用于证明 data/offset/ui 完全没有被提交
  oldWeekPost.meta.weekTotal = 7;
  oldWeekPost.meta.generatedAt = '2026-12-20T15:31:00.000Z'; // 北京时间 23:31

  await mockCovers(page);
  await page.clock.setFixedTime(new Date(startIso));
  let getCount = 0;
  await page.route(GET_PATTERN, async (route) => {
    getCount += 1;
    if (getCount === 1) return json(route, 200, initialBody);
    return json(route, 200, oldWeek200); // 轮询始终拿到旧周 200
  });
  const postGate = makeGate();
  let postCount = 0;
  await page.route(POST_PATTERN, async (route) => {
    postCount += 1;
    await postGate.promise;
    await json(route, 200, oldWeekPost); // 手动更新成功，但仍是旧周
  });

  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);
  await expect(page.locator('.hoso-board')).toContainText('2026.12.20');
  await expect(page.locator('#data')).toContainText('2026.12.19 19:00');
  expect(getCount).toBe(1);

  // 推过周一 00:00 进入跨周等待态：冻结旧周周日，标题/日期/列表不变
  await page.clock.setFixedTime(new Date('2026-12-21T00:00:02+08:00'));
  const notice = globalNotice(page);
  await expect(notice).toHaveText('缓存还属于上一周，正在载入本周数据…', { timeout: 8000 });
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);
  await expect(page.locator('.hoso-board')).toContainText('周日');

  await page.evaluate(() => {
    const btn = document.querySelector('.hoso-refresh-btn');
    if (!btn) throw new Error('缺少命令栏更新按钮');
    const store = window as unknown as { __hosoDone: number };
    store.__hosoDone = 0;
    new MutationObserver(() => {
      if (btn.classList.contains('ef-done')) store.__hosoDone += 1;
    }).observe(btn, { attributes: true, attributeFilter: ['class'] });
  });
  const doneCount = () => page.evaluate(() => (window as unknown as { __hosoDone: number }).__hosoDone);

  // 手动更新：POST 成功但返回的仍是旧周
  await page.locator('header').getByRole('button', { name: '更新数据' }).click();
  await expect.poll(() => postCount).toBe(1);
  const dialog = page.locator('dialog.refresh-dialog');
  await expect(dialog.locator('.refresh-working')).toBeVisible();
  postGate.release();

  // 仍按成功收尾：成功摘要、10s 冷却、toast、doneNonce
  await expect(dialog.locator('.refresh-success-summary')).toHaveText('当季开播 122 部 / 本周 7 条更新');
  await expect(page.locator('.ef-toast')).toHaveText('数据已更新：本周 7 条更新。');
  await expect.poll(doneCount).toBe(1);
  await expect(dialog.getByRole('button', { name: '完成' })).toBeVisible();

  // 冻结 UI 完全不变：今日（旧周周日）、标题、日期、列表、上次成功时间与本周条数
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);
  await expect(page.locator('.hoso-board')).toContainText('2026.12.20');
  await expect(page.locator('.hoso-board')).toContainText('周日');
  await expect(page.locator('.hoso-hero-facts')).toContainText('12.14—12.20');
  await expect(page.locator('.hoso-hero-facts')).toContainText('本周 81 条更新');
  await expect(page.locator('#data')).toContainText('2026.12.19 19:00');
  await expect(page.locator('#data')).not.toContainText('23:31');
  await expect(notice).toHaveText('缓存还属于上一周，正在载入本周数据…');
  await expect(page.locator('header').getByRole('button', { name: '更新数据' })).toHaveAttribute(
    'aria-busy',
    'false',
  );

  // 冷却确实已生效
  await dialog.getByRole('button', { name: '完成' }).click();
  await expect(dialog).toHaveCount(0);
  await page.locator('header').getByRole('button', { name: '更新数据' }).click();
  await expect(dialog.locator('.refresh-cooldown')).toContainText('操作太频繁，请');
  await expect(dialog.locator('.refresh-start-btn')).toBeDisabled();

  // 等待态未被退出：2s 轮询继续，旧周 200 依旧被忽略
  const countBefore = getCount;
  await expect.poll(() => getCount, { timeout: 6000 }).toBeGreaterThan(countBefore);
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);
  await expect(page.locator('.hoso-board')).toContainText('2026.12.20');
});

test('[T10-DESC-ZH] 中文简介优先、英文折叠、来源标注与缺失回退', async ({ page }) => {
  const body = readyBody();
  const satItems = body.items
    .filter((item) => item.weekday === 6)
    .sort((a, b) => a.airingAt - b.airingAt);
  expect(satItems).toHaveLength(12);

  // 行 A：有中文 + Bangumi 来源；保留夹具原 description（占位文案不影响断言）
  const rowA = satItems[1];
  const englishA = rowA.description;
  expect(englishA.trim()).not.toBe('');
  rowA.descriptionZh = '中文剧情简介甲。';
  rowA.descriptionSource = 'bangumi';
  rowA.descriptionSourceUrl = 'https://bgm.tv/subject/12345';

  // 行 B：中文 + 自译（无来源链接）
  const rowB = satItems[2];
  rowB.descriptionZh = '中文剧情简介乙。';
  rowB.descriptionSource = 'self';
  rowB.descriptionSourceUrl = null;

  // 行 C：只有英文
  const rowC = satItems[3];
  rowC.descriptionZh = '';
  rowC.descriptionSource = null;
  rowC.descriptionSourceUrl = null;
  rowC.description = 'English synopsis only.';

  // 行 D：中文与英文皆空
  const rowD = satItems[4];
  rowD.descriptionZh = '';
  rowD.descriptionSource = null;
  rowD.descriptionSourceUrl = null;
  rowD.description = '';

  await openFixed(page, FIXTURE_NOWS.ready, body);
  const listRows = rows(page);
  await expect(listRows).toHaveCount(12);
  const dialog = page.locator('dialog.detail-dialog');
  const descText = () => dialog.locator('.detail-desc > .detail-desc-text');
  const openRow = async (index: number) => {
    await listRows.nth(index).click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('open', '');
  };
  const closeDialog = async () => {
    await dialog.locator('.detail-actions').getByRole('button', { name: '关闭', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  };

  // 行 A：中文简介优先、英文默认折叠、来源可点
  await openRow(1);
  await expect(descText()).toHaveText('中文剧情简介甲。');
  await expect(dialog.locator('.detail-desc-note')).toHaveCount(0);

  const detailsA = dialog.locator('details.detail-desc-original');
  await expect(detailsA).toHaveCount(1);
  await expect(detailsA).not.toHaveAttribute('open', '');
  const summaryA = detailsA.locator('summary.detail-desc-original-summary');
  await expect(summaryA).toHaveText('查看英文原文');
  const originalTextA = detailsA.locator('p.detail-desc-original-text');
  await expect(originalTextA).toHaveAttribute('lang', 'en');
  await expect(originalTextA).toHaveText(englishA.trim());

  // 键盘可达 summary：焦点圈 2px 可见，触控高度 ≥44
  await expect(dialog.locator('.detail-close')).toBeFocused();
  for (let i = 0; i < 6 && !(await summaryA.evaluate((el) => el === document.activeElement)); i += 1) {
    await page.keyboard.press('Tab');
  }
  await expect(summaryA).toBeFocused();
  const summaryFocus = await summaryA.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth };
  });
  expect(summaryFocus.outlineStyle).not.toBe('none');
  expect(summaryFocus.outlineWidth).toBe('2px');
  const summaryBox = await summaryA.boundingBox();
  expect(summaryBox).not.toBeNull();
  expect(summaryBox!.height).toBeGreaterThanOrEqual(44);

  // 点击展开英文原文；375 宽下不横向溢出、面板不越出视口
  await summaryA.click();
  await expect(detailsA).toHaveAttribute('open', '');
  await expect(originalTextA).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  const narrow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(narrow.scrollWidth).toBeLessThanOrEqual(narrow.clientWidth);
  const panelBox = await dialog.locator('.detail-panel').boundingBox();
  expect(panelBox).not.toBeNull();
  expect(panelBox!.x).toBeGreaterThanOrEqual(-0.5);
  expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(375 + 0.5);
  await page.setViewportSize({ width: 1440, height: 900 });

  // Enter 收起英文原文
  await summaryA.focus();
  await page.keyboard.press('Enter');
  await expect(detailsA).not.toHaveAttribute('open', '');
  await expect(originalTextA).toBeHidden();

  const sourceA = dialog.locator('.detail-desc-source');
  await expect(sourceA).toHaveCount(1);
  await expect(sourceA).toHaveText('简介来源：Bangumi');
  const sourceLinkA = sourceA.locator('a.detail-desc-source-link');
  await expect(sourceLinkA).toHaveCount(1);
  await expect(sourceLinkA).toHaveAttribute('href', 'https://bgm.tv/subject/12345');
  await expect(sourceLinkA).toHaveAttribute('target', '_blank');
  await expect(sourceLinkA).toHaveAttribute('rel', 'noopener noreferrer');
  const sourceLinkBoxA = await sourceLinkA.boundingBox();
  expect(sourceLinkBoxA).not.toBeNull();
  expect(sourceLinkBoxA!.height).toBeGreaterThanOrEqual(44);
  await closeDialog();

  // 行 B：自译来源只显示文字，不渲染链接
  await openRow(2);
  await expect(descText()).toHaveText('中文剧情简介乙。');
  await expect(dialog.locator('.detail-desc-note')).toHaveCount(0);
  const sourceB = dialog.locator('.detail-desc-source');
  await expect(sourceB).toHaveText('简介来源：自译');
  await expect(sourceB.locator('a')).toHaveCount(0);
  await closeDialog();

  // 行 C：只有英文 → 英文回退 + 暂无中文简介，无折叠无来源
  await openRow(3);
  await expect(descText()).toHaveText('English synopsis only.');
  await expect(dialog.locator('.detail-desc-note')).toHaveText('暂无中文简介');
  await expect(dialog.locator('details.detail-desc-original')).toHaveCount(0);
  await expect(dialog.locator('.detail-desc-source')).toHaveCount(0);
  await closeDialog();

  // 行 D：中英文皆空 → 仅占位文案
  await openRow(4);
  await expect(descText()).toHaveText('暂无简介。');
  await expect(dialog.locator('.detail-desc-note')).toHaveCount(0);
  await expect(dialog.locator('details.detail-desc-original')).toHaveCount(0);
  await expect(dialog.locator('.detail-desc-source')).toHaveCount(0);
  await closeDialog();

  // 非法来源链接：只保留来源文字，不渲染可点击链接
  rowA.descriptionSourceUrl = 'javascript:alert(1)';
  await openFixed(page, FIXTURE_NOWS.ready, body);
  await expect(listRows).toHaveCount(12);
  await openRow(1);
  await expect(descText()).toHaveText('中文剧情简介甲。');
  await expect(dialog.locator('details.detail-desc-original')).toHaveCount(1);
  const sourceInvalid = dialog.locator('.detail-desc-source');
  await expect(sourceInvalid).toHaveText('简介来源：Bangumi');
  await expect(sourceInvalid.locator('a')).toHaveCount(0);
  await closeDialog();

  // 无主机 URL（https:///path）：只保留来源文字，不渲染可点击链接
  rowA.descriptionSourceUrl = 'https:///path';
  await openFixed(page, FIXTURE_NOWS.ready, body);
  await expect(listRows).toHaveCount(12);
  await openRow(1);
  await expect(descText()).toHaveText('中文剧情简介甲。');
  const sourceNoHost = dialog.locator('.detail-desc-source');
  await expect(sourceNoHost).toHaveText('简介来源：Bangumi');
  await expect(sourceNoHost.locator('a')).toHaveCount(0);
  await closeDialog();
});
