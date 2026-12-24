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
  options?: { nowIso?: string },
) => ScheduleResponse;

/**
 * Task 11 追番 E2E（全部离线：page.route 拦截 /api/schedule，夹具仅测试数据）。
 * - [T11-FOLLOW-ONECLICK] 首页行尾一键追番、侧栏 #follows 顺序/计数/下次播出时间话数
 * - [T11-FOLLOW-SYNC] 详情弹窗与首页/侧栏三处实时同步，取消后同时恢复
 * - [T11-FOLLOW-PERSIST] 刷新后保留（localStorage['hoso-follows']），非法值静默降级
 * - [T11-FOLLOW-NO-PENDING] 已追但本周无排期或全部已播排在末尾标「本周无待播」，「作品 #<id>」兜底仍可取消
 * - [T11-FOLLOW-A11Y] 390/720/1440 无横向溢出、按钮 ≥44px、.sched-row 内不嵌套 button、键盘可操作
 * - [T11-FOLLOW-STICKY] 宽屏滚动时 #next/#follows/#data 三个面板两两不重叠
 */

test.describe.configure({ timeout: 180_000 });

const GET_PATTERN = '**/api/schedule';
const COVER_PATTERN = /^https:\/\/s4\.anilist\.co\//;
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const EMPTY_COPY = '还没有追番，点击放送行右侧「追番」即可加入';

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
  await page.route(GET_PATTERN, async (route) => {
    if (route.request().method() === 'GET') await json(route, 200, body);
    else await route.fulfill({ status: 405, body: '' });
  });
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

/** 无横向溢出：文档滚动宽度与可见元素边界均不越出视口（同 t09-list 约定）。 */
async function expectNoHorizontalOverflow(page: Page): Promise<void> {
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
      scrollOk: doc.scrollWidth <= vw + 0.5 && document.body.scrollWidth <= vw + 0.5,
      offenders: offenders.slice(0, 12),
    };
  });
  expect(result.offenders).toEqual([]);
  expect(result.scrollOk).toBe(true);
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

  // 行尾按钮与 .sched-row 并列；初始态「追番」/ aria-pressed=false
  const btn = rowFollow(page, index);
  await expect(btn).toHaveText('追番');
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await expect(btn).toHaveAttribute('aria-label', `追番：${target.title}`);
  expect(await page.evaluate(() => window.localStorage.getItem('hoso-follows'))).toBeNull();

  await btn.click();
  await expect(btn).toHaveText('已追');
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await expect(btn).toHaveAttribute('aria-label', `取消追番：${target.title}`);
  await expect(btn).toHaveClass(/is-following/);
  expect(await page.evaluate(() => window.localStorage.getItem('hoso-follows'))).toBe('[810076]');

  // 侧栏同步：计数 1、按 mediaId 去重展示中文标题与北京时间下次播出时间/话数
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 1 部');
  await expect(panel.locator('.hoso-follow-empty')).toHaveCount(0);
  const listItems = panel.locator('.hoso-follow-list > li');
  await expect(listItems).toHaveCount(1);
  await expect(listItems.nth(0).locator('.hoso-follow-title')).toHaveText(target.title);
  await expect(listItems.nth(0).locator('.hoso-follow-meta')).toHaveText('12.19 周六 19:30 / 第 2 话');
  const cancel = listItems.nth(0).locator('.hoso-follow-cancel');
  await expect(cancel).toHaveText('已追');
  await expect(cancel).toHaveAttribute('aria-pressed', 'true');
  await expect(cancel).toHaveAttribute('aria-label', `取消追番：${target.title}`);

  // 侧栏内取消：三处恢复空态
  await cancel.click();
  await expect(btn).toHaveText('追番');
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 0 部');
  await expect(panel.locator('.hoso-follow-empty')).toHaveText(EMPTY_COPY);
  expect(await page.evaluate(() => window.localStorage.getItem('hoso-follows'))).toBe('[]');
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
  expect(await page.evaluate(() => window.localStorage.getItem('hoso-follows'))).toBe('[]');

  // 弹窗内重新加入 → 关闭弹窗 → 侧栏详情入口打开同一作品
  await detailBtn.click();
  await expect(detailBtn).toHaveText('已追');
  await expect(rowBtn).toHaveText('已追');
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 1 部');
  await dialog.locator('.detail-actions').getByRole('button', { name: '关闭', exact: true }).click();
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

test('[T11-FOLLOW-PERSIST] 刷新页面后追番记录仍在（hoso-follows）；非法存储值不崩溃', async ({
  page,
}) => {
  const body = readyBody();
  const futureIndex = saturdayIndex(body, 810076);
  const endedIndex = saturdayIndex(body, 810001);
  await openFixed(page, FIXTURE_NOWS.ready, body);

  await rowFollow(page, futureIndex).click();
  await rowFollow(page, endedIndex).click();
  expect(await page.evaluate(() => window.localStorage.getItem('hoso-follows'))).toBe('[810001,810076]');
  await expect(followPanel(page).locator('.hoso-side-count')).toHaveText('已追 2 部');

  // 刷新后保留：本地清单、首页按钮、侧栏计数与条目全部一致
  await page.reload();
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  expect(await page.evaluate(() => window.localStorage.getItem('hoso-follows'))).toBe('[810001,810076]');
  await expect(rowFollow(page, futureIndex)).toHaveText('已追');
  await expect(rowFollow(page, futureIndex)).toHaveAttribute('aria-pressed', 'true');
  await expect(rowFollow(page, endedIndex)).toHaveText('已追');
  await expect(followPanel(page).locator('.hoso-side-count')).toHaveText('已追 2 部');
  await expect(followPanel(page).locator('.hoso-follow-list > li')).toHaveCount(2);

  // 非法值逐项静默降级为空清单，不抛错、不污染 UI
  const invalidValues = [
    '{bad-json',
    '{"810076":true}',
    '"810076"',
    'null',
    '[]',
    '[0,-1,"810076",null,NaN,Infinity]',
  ];
  for (const raw of invalidValues) {
    await page.evaluate((value) => window.localStorage.setItem('hoso-follows', value), raw);
    await page.reload();
    await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
    await expect(followPanel(page).locator('.hoso-side-count')).toHaveText('已追 0 部');
    await expect(followPanel(page).locator('.hoso-follow-empty')).toHaveText(EMPTY_COPY);
    await expect(rowFollow(page, futureIndex)).toHaveText('追番');
  }

  // 混合合法/非法值：只保留正整数并去重；后续切换写回规范化数组
  await page.evaluate(() =>
    window.localStorage.setItem('hoso-follows', '[0,-1,"810076",null,810076,810001]'),
  );
  await page.reload();
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(followPanel(page).locator('.hoso-side-count')).toHaveText('已追 2 部');
  await expect(rowFollow(page, futureIndex)).toHaveText('已追');
  await expect(rowFollow(page, endedIndex)).toHaveText('已追');
  await rowFollow(page, futureIndex).click();
  expect(await page.evaluate(() => window.localStorage.getItem('hoso-follows'))).toBe('[810001]');
});

test('[T11-FOLLOW-NO-PENDING] 已追但本周无排期/全部已播排在末尾标「本周无待播」，「作品 #<id>」仍可取消', async ({
  page,
}) => {
  const body = readyBody();
  // 810076：本周有未播；810001：仅一条且已播完；810072：周一/周二两条全部已播；999999：本周无排期
  const futureIndex = saturdayIndex(body, 810076);
  const endedItem = body.items.find((item) => item.mediaId === 810001)!;
  const multiEnded = body.items.find((item) => item.mediaId === 810072)!;
  expect(body.items.filter((item) => item.mediaId === 810072)).toHaveLength(2);
  await openFixed(page, FIXTURE_NOWS.ready, body);

  await page.evaluate(() =>
    window.localStorage.setItem('hoso-follows', JSON.stringify([810076, 810072, 999999, 810001])),
  );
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
  await expect(listItems.nth(3).locator('.hoso-follow-title')).toHaveText('作品 #999999');
  await expect(listItems.nth(3).locator('.hoso-follow-meta')).toHaveText('本周无待播');
  await expect(listItems.nth(3).locator('.hoso-follow-open.is-static')).toHaveCount(1);
  await expect(listItems.nth(3).locator('button.hoso-follow-open')).toHaveCount(0);

  // 「作品 #999999」兜底标题行可取消
  const fallbackCancel = listItems.nth(3).locator('.hoso-follow-cancel');
  await expect(fallbackCancel).toHaveAttribute('aria-label', '取消追番：作品 #999999');
  await fallbackCancel.click();
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 3 部');
  await expect(listItems).toHaveCount(3);
  expect(await page.evaluate(() => window.localStorage.getItem('hoso-follows'))).toBe(
    '[810001,810072,810076]',
  );

  // 全部已播（单播与一周多播去重）也可取消
  await listItems.nth(2).locator('.hoso-follow-cancel').click();
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 2 部');
  expect(await page.evaluate(() => window.localStorage.getItem('hoso-follows'))).toBe('[810001,810076]');
  await listItems.nth(1).locator('.hoso-follow-cancel').click();
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 1 部');
  await expect(listItems).toHaveCount(1);
  await expect(listItems.nth(0).locator('.hoso-follow-meta')).toHaveText('12.19 周六 19:30 / 第 2 话');
  await expect(rowFollow(page, futureIndex)).toHaveText('已追');
  expect(await page.evaluate(() => window.localStorage.getItem('hoso-follows'))).toBe('[810076]');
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
