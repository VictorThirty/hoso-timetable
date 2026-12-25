import { test, expect, type Page, type Route } from '@playwright/test';

import {
  FIXTURE_NOWS,
  makeRuntimeBody as makeRuntimeBodyRaw,
  makeScheduleDoc as makeScheduleDocRaw,
} from '../../test/fixtures/schedule-fixtures.js';
import type { ScheduleResponse } from '../../src/types';
import { expectNoHorizontalOverflow, mockFollowsApi } from './helpers';

// 夹具 JS 工厂的 nowIso 默认参数会被 TS 推断为单一字面量；E2E 需要任意 nowIso，故收窄为显式签名。
/* eslint-disable @typescript-eslint/no-explicit-any */
const makeScheduleDoc = makeScheduleDocRaw as (options?: { name?: string }) => any;
const makeRuntimeBody = makeRuntimeBodyRaw as (
  doc: any,
  options?: { nowIso?: string },
) => ScheduleResponse;

/**
 * Task 11 追番 E2E（全部离线：page.route 拦截 /api/schedule，夹具仅测试数据）。
 * - [T11-FOLLOW-ONECLICK] 首页行尾一键追番、侧栏 #follows 顺序/计数/下次播出时间话数、图标与 hover「取消」
 * - [T11-FOLLOW-SYNC] 详情弹窗与首页/侧栏三处实时同步，取消后同时恢复；右上角 .detail-close 关闭
 * - [T11-FOLLOW-PERSIST] 刷新后保留（localStorage['hoso-follows']），非法值静默降级
 * - [T11-FOLLOW-NO-PENDING] 已追但本周无排期或全部已播排在末尾标「本周无待播」，「未收录作品」兜底仍可取消
 * - [T11-FOLLOW-A11Y] 390/720/1440 无横向溢出、按钮 ≥44px、.sched-row 内不嵌套 button、键盘可操作
 * - [T11-FOLLOW-LAYOUT] ≤900 窄屏空追番不渲染 #follows、有追番 #follows 唯一且位于列表上方（900↔901 不双挂载）
 * - [T11-FOLLOW-STICKY] 宽屏滚动时 #next/#follows/#data 三个面板两两不重叠
 */

test.describe.configure({ timeout: 180_000 });

const GET_PATTERN = '**/api/schedule';
const COVER_PATTERN = /^https:\/\/s4\.anilist\.co\//;
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const EMPTY_COPY = '还没有追番';

function json(route: Route, status: number, body: unknown): Promise<void> {
  return route.fulfill({
    status,
    contentType: 'application/json',
    headers: { 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
  });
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
  await page.route('**/api/presence', async (route) => json(route, 200, {}));
  await page.route(GET_PATTERN, async (route) => {
    if (route.request().method() === 'GET') await json(route, 200, body);
    else await route.fulfill({ status: 405, body: '' });
  });
  await mockFollowsApi(page);
  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
}

function readyBody(nowIso: string = FIXTURE_NOWS.ready): ScheduleResponse {
  return makeRuntimeBody(makeScheduleDoc({ name: 'ready' }), { nowIso });
}

function rows(page: Page) {
  return page.locator('.sched-list .sched-row');
}

function schedItems(page: Page) {
  return page.locator('.sched-list .sched-item');
}

function followPanel(page: Page) {
  return page.locator('#follows');
}

function rowFollow(page: Page, index: number) {
  return schedItems(page).nth(index).locator('.sched-follow-btn');
}

/** 周六（默认今日）可见行中按 mediaId 找行下标；列表按 airingAt 升序。 */
function saturdayIndex(body: ScheduleResponse, mediaId: number): number {
  const sat = body.items
    .filter((item) => item.weekday === 6)
    .sort((a, b) => a.airingAt - b.airingAt);
  const index = sat.findIndex((item) => item.mediaId === mediaId);
  if (index < 0) throw new Error(`周六夹具缺少 mediaId=${mediaId}`);
  return index;
}

test('[T11-FOLLOW-ONECLICK] 首页行尾一键追番、侧栏 #follows 顺序/计数/下次播出时间话数', async ({
  page,
}) => {
  const body = readyBody();
  const target = body.items.find((item) => item.mediaId === 810076 && item.weekday === 6)!;
  expect(target.title).toBe('纸飞机侦探团：序章');
  expect(target.time).toBe('19:30');
  expect(target.episode).toBe(2);
  const index = saturdayIndex(body, 810076);

  await openFixed(page, FIXTURE_NOWS.ready, body);
  await expect(rows(page)).toHaveCount(12);

  // 侧栏顺序：#next → #follows → #data；初始空态逐字
  expect(
    await page.locator('aside.hoso-aside > section').evaluateAll((els) => els.map((el) => el.id)),
  ).toEqual(['next', 'follows', 'data']);
  const panel = followPanel(page);
  await expect(panel.locator('.hoso-side-eyebrow')).toHaveText('// FOLLOWING');
  await expect(panel.locator('#follows-title')).toHaveText('我的追番');
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 0 部');
  await expect(panel.locator('.hoso-follow-empty')).toHaveText(EMPTY_COPY);
  await expect(panel.locator('.hoso-follow-list')).toHaveCount(0);

  await expect(page.locator('#follows')).toHaveCount(1);
  await expect(page.locator('#follows-title')).toHaveCount(1);

  // 行尾按钮与 .sched-row 并列；SVG 图标 + label；初始态「追番」/ aria-pressed=false
  const btn = rowFollow(page, index);
  await expect(btn).toHaveText('追番');
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await expect(btn).toHaveAttribute('aria-label', `追番：${target.title}`);
  await expect(btn.locator('svg.hoso-follow-icon')).toHaveCount(1);
  await expect(btn.locator('svg.hoso-follow-icon path.icon-plus')).toHaveCount(1);
  await expect(btn.locator('.hoso-follow-label')).toHaveText('追番');
  await expect(btn.locator('.hoso-follow-label')).toHaveAttribute('aria-hidden', 'true');
  expect(Math.abs((await btn.boundingBox())!.width - 84)).toBeLessThan(1);
  // 在线 mock 首次导入空清单后镜像规范化为 '[]'
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('hoso-follows')))
    .toBe('[]');

  await btn.click();
  await expect(btn).toHaveText('已追');
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await expect(btn).toHaveAttribute('aria-label', `取消追番：${target.title}`);
  await expect(btn).toHaveClass(/is-following/);
  await expect(btn.locator('svg.hoso-follow-icon path.icon-check')).toHaveCount(1);
  await expect(btn.locator('.hoso-follow-label')).toHaveText('已追');
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('hoso-follows')))
    .toBe('[810076]');

  // 已追按钮 hover：label 字号压为 0、::after 视觉显示「取消」，DOM textContent 仍为「已追」
  await btn.hover();
  const hoverLabel = await btn.locator('.hoso-follow-label').evaluate((el) => ({
    fontSize: getComputedStyle(el).fontSize,
    afterContent: getComputedStyle(el, '::after').content,
  }));
  expect(hoverLabel.fontSize).toBe('0px');
  expect(hoverLabel.afterContent).toContain('取消');
  await expect(btn).toHaveText('已追');
  await page.mouse.move(0, 0);

  // 侧栏同步：计数 1、按 mediaId 去重展示中文标题与北京时间下次播出时间/话数
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 1 部');
  await expect(panel.locator('.hoso-follow-empty')).toHaveCount(0);
  const listItems = panel.locator('.hoso-follow-list > li');
  await expect(listItems).toHaveCount(1);
  await expect(listItems.nth(0).locator('.hoso-follow-title')).toHaveText(target.title);
  await expect(listItems.nth(0).locator('.hoso-follow-meta')).toHaveText('12.19 周六 19:30 / 第 2 话');
  const cancel = listItems.nth(0).locator('.hoso-follow-cancel');
  await expect(cancel).toHaveText('已追');
  await expect(cancel.locator('.hoso-follow-label')).toHaveText('已追');
  await expect(cancel).toHaveAttribute('aria-pressed', 'true');
  await expect(cancel).toHaveAttribute('aria-label', `取消追番：${target.title}`);
  expect(Math.abs((await cancel.boundingBox())!.width - 84)).toBeLessThan(1);

  // 侧栏内取消：三处恢复空态
  await cancel.click();
  await expect(btn).toHaveText('追番');
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 0 部');
  await expect(panel.locator('.hoso-follow-empty')).toHaveText(EMPTY_COPY);
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('hoso-follows')))
    .toBe('[]');
});

test('[T11-FOLLOW-SYNC] 详情弹窗开关与首页/侧栏同步，取消后三处同时恢复', async ({ page }) => {
  const body = readyBody();
  const target = body.items.find((item) => item.mediaId === 810076)!;
  const index = saturdayIndex(body, 810076);
  await openFixed(page, FIXTURE_NOWS.ready, body);

  const rowBtn = rowFollow(page, index);
  const panel = followPanel(page);
  const dialog = page.locator('dialog.detail-dialog');
  const detailBtn = dialog.locator('.detail-follow-btn');

  // 首页加入 → 打开详情：三处都显示「已追」
  await rowBtn.click();
  await expect(rowBtn).toHaveText('已追');
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 1 部');
  await rows(page).nth(index).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#detail-title')).toHaveText(target.title);
  await expect(detailBtn).toHaveText('已追');
  await expect(detailBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(detailBtn).toHaveAttribute('aria-label', `取消追番：${target.title}`);

  // 从详情弹窗取消：弹窗 / 首页 / 侧栏同时恢复
  await detailBtn.click();
  await expect(detailBtn).toHaveText('追番');
  await expect(detailBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(detailBtn).toHaveAttribute('aria-label', `追番：${target.title}`);
  await expect(rowBtn).toHaveText('追番');
  await expect(rowBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 0 部');
  await expect(panel.locator('.hoso-follow-empty')).toHaveText(EMPTY_COPY);
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('hoso-follows')))
    .toBe('[]');

  // 弹窗内重新加入 → 右上角 .detail-close 关闭（底部 .detail-actions 不再有「关闭」按钮）
  await detailBtn.click();
  await expect(detailBtn).toHaveText('已追');
  await expect(detailBtn.locator('svg.hoso-follow-icon')).toHaveCount(1);
  await expect(detailBtn.locator('.hoso-follow-label')).toHaveText('已追');
  await expect(rowBtn).toHaveText('已追');
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 1 部');
  await expect(dialog.locator('.detail-actions').getByRole('button', { name: '关闭', exact: true })).toHaveCount(0);
  const closeBtn = dialog.locator('.detail-close');
  await expect(closeBtn).toHaveAttribute('aria-label', '关闭详情');
  await closeBtn.click();
  await expect(dialog).toHaveCount(0);

  const openEntry = panel.locator('.hoso-follow-open');
  await expect(openEntry).toHaveAttribute('aria-label', `查看详情：${target.title}，12.19 周六 19:30 / 第 2 话`);
  await openEntry.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#detail-title')).toHaveText(target.title);
  await expect(detailBtn).toHaveText('已追');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // 首页行尾取消 → 重开详情也为「追番」
  await rowBtn.click();
  await expect(rowBtn).toHaveText('追番');
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 0 部');
  await rows(page).nth(index).click();
  await expect(dialog).toBeVisible();
  await expect(detailBtn).toHaveText('追番');
  await expect(detailBtn).toHaveAttribute('aria-pressed', 'false');
});

test('[T11-FOLLOW-PERSIST] 刷新页面后追番记录仍在（hoso-follows）；在线模式脏 localStorage 以服务端为准', async ({
  page,
}) => {
  const body = readyBody();
  const futureIndex = saturdayIndex(body, 810076);
  const endedIndex = saturdayIndex(body, 810001);
  await openFixed(page, FIXTURE_NOWS.ready, body);
  const follows = await mockFollowsApi(page);

  await rowFollow(page, futureIndex).click();
  await rowFollow(page, endedIndex).click();
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('hoso-follows')))
    .toBe('[810001,810076]');
  // 确保服务端已收到并同步两次切换后再刷新
  await expect.poll(() => follows.getIds()).toEqual([810001, 810076]);
  await expect(followPanel(page).locator('.hoso-side-count')).toHaveText('已追 2 部');

  // 刷新后保留：服务端权威清单、首页按钮、侧栏计数与条目全部一致
  await page.reload();
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('hoso-follows')))
    .toBe('[810001,810076]');
  await expect(rowFollow(page, futureIndex)).toHaveText('已追');
  await expect(rowFollow(page, futureIndex)).toHaveAttribute('aria-pressed', 'true');
  await expect(rowFollow(page, endedIndex)).toHaveText('已追');
  await expect(followPanel(page).locator('.hoso-side-count')).toHaveText('已追 2 部');
  await expect(followPanel(page).locator('.hoso-follow-list > li')).toHaveCount(2);

  // 在线模式：服务端权威清单不被损坏的本地缓存覆盖，且本地镜像被修复回写
  const invalidValues = [
    '{bad-json',
    '{"810076":true}',
    '"810076"',
    'null',
    '[]',
    '[0,-1,"810076",null,NaN,Infinity]',
  ];
  follows.reset([810001, 810076]);
  await page.evaluate(() => {
    window.localStorage.setItem('hoso-follows-imported-v1', '1');
    window.localStorage.removeItem('hoso-follows-pending-v1');
  });
  for (const raw of invalidValues) {
    await page.evaluate((value) => window.localStorage.setItem('hoso-follows', value), raw);
    await page.reload();
    await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
    await expect(followPanel(page).locator('.hoso-side-count')).toHaveText('已追 2 部');
    await expect(rowFollow(page, futureIndex)).toHaveText('已追');
    await expect(rowFollow(page, endedIndex)).toHaveText('已追');
    await expect
      .poll(() => page.evaluate(() => window.localStorage.getItem('hoso-follows')))
      .toBe('[810001,810076]');
  }

  // 首次导入：flag 不存在且服务端为空时，只并集导入过滤后的合法正整数并去重
  follows.reset([]);
  await page.evaluate(() => {
    window.localStorage.setItem('hoso-follows', '[0,-1,"810076",null,810076,810001]');
    window.localStorage.removeItem('hoso-follows-imported-v1');
    window.localStorage.removeItem('hoso-follows-pending-v1');
  });
  await page.reload();
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(followPanel(page).locator('.hoso-side-count')).toHaveText('已追 2 部');
  await expect(rowFollow(page, futureIndex)).toHaveText('已追');
  await expect(rowFollow(page, endedIndex)).toHaveText('已追');
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('hoso-follows')))
    .toBe('[810001,810076]');
  await rowFollow(page, futureIndex).click();
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('hoso-follows')))
    .toBe('[810001]');
  await expect.poll(() => follows.getIds()).toEqual([810001]);
});

test('[T11-FOLLOW-PERSIST-LOCAL] 旧版后端无追番接口（404）退化纯本地：非法存储值静默降级', async ({
  page,
}) => {
  const body = readyBody();
  const futureIndex = saturdayIndex(body, 810076);
  const endedIndex = saturdayIndex(body, 810001);
  await openFixed(page, FIXTURE_NOWS.ready, body);

  // 后注册覆盖 mockFollowsApi：模拟不支持 /api/follows 的旧版后端（useFollows 走 legacyLocal 纯本地）
  await page.route('**/api/follows**', async (route) => {
    await json(route, 404, { error: { code: 'not_found', message: '无追番接口' } });
  });
  await page.reload();
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');

  const invalidValues = [
    '{bad-json',
    '{"810076":true}',
    '"810076"',
    'null',
    '[]',
    '[0,-1,"810076",null,NaN,Infinity]',
  ];
  for (const raw of invalidValues) {
    await page.evaluate((value) => {
      window.localStorage.setItem('hoso-follows', value);
      window.localStorage.removeItem('hoso-follows-pending-v1');
    }, raw);
    await page.reload();
    await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
    await expect(followPanel(page).locator('.hoso-side-count')).toHaveText('已追 0 部');
    await expect(followPanel(page).locator('.hoso-follow-empty')).toHaveText(EMPTY_COPY);
    await expect(rowFollow(page, futureIndex)).toHaveText('追番');
  }

  // 混合合法/非法值：只保留正整数并去重；后续切换写回规范化数组
  await page.evaluate(() => {
    window.localStorage.setItem('hoso-follows', '[0,-1,"810076",null,810076,810001]');
    window.localStorage.removeItem('hoso-follows-pending-v1');
  });
  await page.reload();
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(followPanel(page).locator('.hoso-side-count')).toHaveText('已追 2 部');
  await expect(rowFollow(page, futureIndex)).toHaveText('已追');
  await expect(rowFollow(page, endedIndex)).toHaveText('已追');
  await rowFollow(page, futureIndex).click();
  expect(await page.evaluate(() => window.localStorage.getItem('hoso-follows'))).toBe('[810001]');
});

test('[T11-FOLLOW-NO-PENDING] 已追但本周无排期/全部已播排在末尾标「本周无待播」，「未收录作品」仍可取消', async ({
  page,
}) => {
  const body = readyBody();
  // 810076：本周有未播；810001：仅一条且已播完；810072：周一/周二两条全部已播；999999：本周无排期
  const futureIndex = saturdayIndex(body, 810076);
  const endedItem = body.items.find((item) => item.mediaId === 810001)!;
  const multiEnded = body.items.find((item) => item.mediaId === 810072)!;
  expect(body.items.filter((item) => item.mediaId === 810072)).toHaveLength(2);
  await openFixed(page, FIXTURE_NOWS.ready, body);
  const follows = await mockFollowsApi(page);

  // 用 init script 在新文档任何业务脚本运行前播种，避免上一次挂载尚未结束的同步回写覆盖种子
  await page.addInitScript(() => {
    window.localStorage.setItem('hoso-follows', JSON.stringify([810076, 810072, 999999, 810001]));
    window.localStorage.removeItem('hoso-follows-imported-v1');
    window.localStorage.removeItem('hoso-follows-pending-v1');
  });
  follows.reset([]);
  await page.reload();
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');

  const panel = followPanel(page);
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 4 部');
  const listItems = panel.locator('.hoso-follow-list > li');
  await expect(listItems).toHaveCount(4);
  await expect(listItems.nth(0).locator('.hoso-follow-title')).toHaveText('纸飞机侦探团：序章');
  await expect(listItems.nth(0).locator('.hoso-follow-meta')).toHaveText('12.19 周六 19:30 / 第 2 话');

  // 无待播按 mediaId 升序排在末尾，静态行不是按钮，但取消按钮可用
  await expect(listItems.nth(1).locator('.hoso-follow-title')).toHaveText(endedItem.title);
  await expect(listItems.nth(1).locator('.hoso-follow-meta')).toHaveText('本周无待播');
  await expect(listItems.nth(2).locator('.hoso-follow-title')).toHaveText(multiEnded.title);
  await expect(listItems.nth(2).locator('.hoso-follow-meta')).toHaveText('本周无待播');
  await expect(listItems.nth(3).locator('.hoso-follow-title')).toHaveText('未收录作品');
  await expect(listItems.nth(3).locator('.hoso-follow-meta')).toHaveText('本周无待播');
  await expect(listItems.nth(3).locator('.hoso-follow-open.is-static')).toHaveCount(1);
  await expect(listItems.nth(3).locator('button.hoso-follow-open')).toHaveCount(0);

  // 「未收录作品」兜底标题行可取消
  const fallbackCancel = listItems.nth(3).locator('.hoso-follow-cancel');
  await expect(fallbackCancel).toHaveAttribute('aria-label', '取消追番：未收录作品');
  await expect(fallbackCancel).toHaveText('已追');
  await fallbackCancel.click();
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 3 部');
  await expect(listItems).toHaveCount(3);
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('hoso-follows')))
    .toBe('[810001,810072,810076]');

  // 全部已播（单播与一周多播去重）也可取消
  await listItems.nth(2).locator('.hoso-follow-cancel').click();
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 2 部');
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('hoso-follows')))
    .toBe('[810001,810076]');
  await listItems.nth(1).locator('.hoso-follow-cancel').click();
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 1 部');
  await expect(listItems).toHaveCount(1);
  await expect(listItems.nth(0).locator('.hoso-follow-meta')).toHaveText('12.19 周六 19:30 / 第 2 话');
  await expect(rowFollow(page, futureIndex)).toHaveText('已追');
  await expect
    .poll(() => page.evaluate(() => window.localStorage.getItem('hoso-follows')))
    .toBe('[810076]');
  await expect.poll(() => follows.getIds()).toEqual([810076]);
});

test('[T11-FOLLOW-A11Y] 390/720/1440 无横向溢出、按钮 ≥44px、.sched-row 内不嵌套 button、键盘可操作', async ({
  page,
}) => {
  const body = readyBody();
  const futureIndex = saturdayIndex(body, 810076);
  const endedIndex = saturdayIndex(body, 810001);
  await openFixed(page, FIXTURE_NOWS.ready, body);
  await rowFollow(page, futureIndex).click();
  await rowFollow(page, endedIndex).click();

  // .sched-row 内禁止嵌套任何 button/a；追番按钮是 .sched-item 内与 .sched-row 并列的兄弟
  const structure = await page.evaluate(() => ({
    nested: document.querySelectorAll('.sched-row button, .sched-row a').length,
    siblingMismatch: Array.from(document.querySelectorAll('.sched-list .sched-item')).filter(
      (li) =>
        li.querySelector(':scope > button.sched-row') === null ||
        li.querySelector(':scope > button.sched-follow-btn') === null,
    ).length,
  }));
  expect(structure).toEqual({ nested: 0, siblingMismatch: 0 });

  for (const width of [390, 720, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoHorizontalOverflow(page);

    const metrics = await page.evaluate(() => {
      const list = Array.from(document.querySelectorAll('.sched-follow-btn, .hoso-follow-cancel, .sched-row'));
      return list.map((el) => ({
        cls: el.getAttribute('class') ?? '',
        width: el.getBoundingClientRect().width,
        height: el.getBoundingClientRect().height,
      }));
    });
    expect(metrics.length).toBeGreaterThan(0);
    for (const box of metrics) {
      expect(box.width, `${box.cls} 宽度 @${width}`).toBeGreaterThanOrEqual(44);
      expect(box.height, `${box.cls} 高度 @${width}`).toBeGreaterThanOrEqual(44);
    }
    const followWidths = await page.locator('.sched-follow-btn').evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect().width),
    );
    const expectedWidth = width <= 720 ? 73.6 : 84;
    for (const w of followWidths) {
      expect(Math.abs(w - expectedWidth), `行尾追番按钮宽度 @${width}`).toBeLessThan(1);
    }
  }

  // 键盘：Tab 从 .sched-row 到并列追番按钮，focus 环可见，Enter/Space 切换
  await page.setViewportSize({ width: 390, height: 900 });
  const keyboardIndex = saturdayIndex(body, 810054);
  const firstRow = rows(page).nth(keyboardIndex);
  const firstFollow = rowFollow(page, keyboardIndex);
  await firstRow.focus();
  await expect(firstRow).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(firstFollow).toBeFocused();
  const focusStyle = await firstFollow.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth };
  });
  expect(focusStyle.outlineStyle).not.toBe('none');
  expect(focusStyle.outlineWidth).toBe('2px');
  await expect(firstFollow).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Enter');
  await expect(firstFollow).toHaveAttribute('aria-pressed', 'true');
  await expect(firstFollow).toHaveText('已追');
  await page.keyboard.press('Space');
  await expect(firstFollow).toHaveAttribute('aria-pressed', 'false');
  await expect(firstFollow).toHaveText('追番');

  // 侧栏取消按钮同样可键盘操作
  const cancel = followPanel(page).locator('.hoso-follow-cancel').first();
  await cancel.focus();
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(followPanel(page).locator('.hoso-side-count')).toHaveText('已追 1 部');
});

test('[T11-FOLLOW-LAYOUT] 窄屏 #follows 位置/唯一性规则与 768 侧栏 2 列、Tab 顺序在列表前', async ({ page }) => {
  const body = readyBody();
  await page.setViewportSize({ width: 375, height: 812 });
  await openFixed(page, FIXTURE_NOWS.ready, body);

  // ≤900 且 0 追番：全 DOM 无 #follows，侧栏只剩 #next 与 #data
  for (const width of [375, 768, 900]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(followPanel(page)).toHaveCount(0);
    await expect(page.locator('#follows-title')).toHaveCount(0);
    expect(
      await page.locator('aside.hoso-aside > section').evaluateAll((els) => els.map((el) => el.id)),
    ).toEqual(['next', 'data']);
    if (width === 768) {
      const asideCols = await page
        .locator('.hoso-aside')
        .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length);
      expect(asideCols).toBe(2);
      await expect(page.locator('aside.hoso-aside > section')).toHaveCount(2);
    }
  }

  // 900px 有追番：唯一 #follows 在列表上方 .hoso-follow-top（#schedule 之前），侧栏不再渲染
  await rowFollow(page, saturdayIndex(body, 810076)).click();
  const topPanel = page.locator('.hoso-follow-top #follows');
  await expect(topPanel).toHaveCount(1);
  await expect(followPanel(page)).toHaveCount(1);
  await expect(page.locator('#follows-title')).toHaveCount(1);
  await expect(page.locator('.hoso-aside #follows')).toHaveCount(0);
  await expect(page.locator('aside.hoso-aside > section')).toHaveCount(2);
  await expect(topPanel.locator('.hoso-side-count')).toHaveText('已追 1 部');
  const placement = await page.evaluate(() => {
    const panel = document.querySelector('.hoso-follow-top');
    const schedule = document.getElementById('schedule');
    return Boolean(
      panel && schedule && (panel.compareDocumentPosition(schedule) & Node.DOCUMENT_POSITION_FOLLOWING),
    );
  });
  expect(placement).toBe(true);
  await expectNoHorizontalOverflow(page);

  // Tab 顺序：从七日轨最后一个按钮向后 Tab，先进入 #follows 而不是 #schedule；DOM Tab 停靠点也连续且先于列表行
  await page.locator('.hoso-rail-day').last().focus();
  await expect(page.locator('.hoso-rail-day').last()).toBeFocused();
  let enteredFollows = false;
  let reachedScheduleFirst = false;
  for (let i = 0; i < 20; i += 1) {
    await page.keyboard.press('Tab');
    const where = await page.evaluate(() => {
      const active = document.activeElement;
      if (!active) return 'other';
      if (active.closest('#follows')) return 'follows';
      if (active.closest('#schedule')) return 'schedule';
      return 'other';
    });
    if (where === 'follows') {
      enteredFollows = true;
      break;
    }
    if (where === 'schedule') {
      reachedScheduleFirst = true;
      break;
    }
  }
  expect(reachedScheduleFirst).toBe(false);
  expect(enteredFollows).toBe(true);

  const tabMetrics = await page.evaluate(() => {
    const els = Array.from(
      document.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
    const panelIdxs = els.map((el, i) => (el.closest('#follows') ? i : -1)).filter((i) => i >= 0);
    const firstRowIdx = els.findIndex((el) => el.classList.contains('sched-row'));
    return {
      count: panelIdxs.length,
      firstPanelIdx: panelIdxs[0] ?? -1,
      firstRowIdx,
      contiguous: panelIdxs.every((v, i) => v === panelIdxs[0] + i),
    };
  });
  expect(tabMetrics.count).toBe(2); // 详情入口按钮 + 取消追番按钮
  expect(tabMetrics.firstPanelIdx).toBeGreaterThanOrEqual(0);
  expect(tabMetrics.firstPanelIdx).toBeLessThan(tabMetrics.firstRowIdx);
  expect(tabMetrics.contiguous).toBe(true);

  // 900 → 901 → 900：任一时刻只有一个 #follows 和 #follows-title，跨断点换位无双挂载
  await page.setViewportSize({ width: 901, height: 900 });
  await expect(followPanel(page)).toHaveCount(1);
  await expect(page.locator('#follows-title')).toHaveCount(1);
  await expect(page.locator('.hoso-follow-top')).toHaveCount(0);
  await expect(page.locator('aside.hoso-aside #follows')).toHaveCount(1);
  expect(
    await page.locator('aside.hoso-aside > section').evaluateAll((els) => els.map((el) => el.id)),
  ).toEqual(['next', 'follows', 'data']);

  await page.setViewportSize({ width: 900, height: 900 });
  await expect(followPanel(page)).toHaveCount(1);
  await expect(page.locator('#follows-title')).toHaveCount(1);
  await expect(topPanel).toHaveCount(1);
  await expect(page.locator('.hoso-aside #follows')).toHaveCount(0);

  await page.setViewportSize({ width: 375, height: 812 });
  await expect(topPanel).toHaveCount(1);
  await expectNoHorizontalOverflow(page);
});

test('[T11-FOLLOW-STICKY] 宽屏滚动时 #next/#follows/#data 三个面板两两不重叠', async ({ page }) => {
  const body = readyBody();
  await page.setViewportSize({ width: 1440, height: 700 });
  await openFixed(page, FIXTURE_NOWS.ready, body);
  for (const id of [810076, 810001, 810054]) {
    await rowFollow(page, saturdayIndex(body, id)).click();
  }

  const maxScroll = await page.evaluate(
    () => document.documentElement.scrollHeight - window.innerHeight,
  );
  const offsets = [0, 300, 600, Math.min(900, maxScroll), maxScroll];
  for (const y of offsets) {
    await page.evaluate((scrollY) => window.scrollTo(0, scrollY), y);
    const rects = await page.evaluate(() => {
      const out: Record<string, { top: number; bottom: number }> = {};
      for (const id of ['next', 'follows', 'data']) {
        const r = document.getElementById(id)!.getBoundingClientRect();
        out[id] = { top: r.top, bottom: r.bottom };
      }
      return out;
    });
    const pairs: Array<[string, string]> = [
      ['next', 'follows'],
      ['follows', 'data'],
      ['next', 'data'],
    ];
    for (const [a, b] of pairs) {
      const overlap =
        Math.min(rects[a].bottom, rects[b].bottom) - Math.max(rects[a].top, rects[b].top);
      expect(overlap, `#${a} 与 #${b} 在 scrollY=${y} 重叠 ${overlap}px`).toBeLessThanOrEqual(0);
    }
  }
});
