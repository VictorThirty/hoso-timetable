import { test, expect, type Page } from '@playwright/test';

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
 * Task 8 shell E2E（全部离线：page.route 拦截 /api/schedule，夹具仅测试数据）。
 * - [T08-SHELL] 1440 首屏四块、唯一 h1、七个日期按钮与下一部
 * - [T08-RAIL] 点周三后选中态与 live 播报更新、今天标记仍在周六
 * - [T08-BOARD-FALLBACK] 无未来有正在播出、全播完、空周三种看板句，不渲染下一部按钮
 */

const API_PATTERN = '**/api/schedule';

async function mockSchedule(page: Page, body: unknown): Promise<void> {
  await page.route(API_PATTERN, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
}

/** 固定浏览器时钟（Date.now 恒为该时刻，定时器仍运行）并打开页面，等待 ready 首屏。 */
async function openShell(page: Page, body: unknown, nowIso: string): Promise<void> {
  await page.unroute(API_PATTERN).catch(() => undefined);
  await page.clock.setFixedTime(new Date(nowIso));
  await mockSchedule(page, body);
  await page.goto('/');
  await expect(page.locator('h1')).toHaveText('本周放送');
}

function readyBody(nowIso: string = FIXTURE_NOWS.ready): ScheduleResponse {
  return makeRuntimeBody(makeScheduleDoc({ name: 'ready' }), { nowIso });
}

/** 无未来场次、但有正在播出：保留一条 19:00 开播（30 分钟）的场次，当前 19:20。 */
function airingOnlyFixture() {
  const nowIso = '2026-12-20T19:20:00+08:00';
  const doc = makeScheduleDoc({ name: 'ready' });
  const base = doc.items[0];
  const item = {
    ...base,
    airingAt: Date.parse('2026-12-20T19:00:00+08:00') / 1000,
    duration: 30,
    episode: 5,
    weekday: 7,
    date: '2026-12-20',
    time: '19:00',
  };
  doc.items = [item];
  doc.meta.weekTotal = 1;
  doc.meta.weekMediaTotal = 1;
  doc.meta.dayCounts = [0, 0, 0, 0, 0, 0, 1];
  return { body: makeRuntimeBody(doc, { nowIso }), nowIso, item };
}

test('[T08-SHELL] 1440 首屏四块、唯一 h1、七个日期按钮与下一部', async ({ page }) => {
  const nowMs = Date.parse(FIXTURE_NOWS.ready);
  const body = readyBody();
  await openShell(page, body, FIXTURE_NOWS.ready);

  // 四块都在首屏
  const header = page.locator('header');
  await expect(header).toHaveCount(1);
  const hero = page.locator('.hoso-hero');
  const board = page.locator('.hoso-board');
  const rail = page.locator('.hoso-rail');
  await expect(hero).toBeVisible();
  await expect(board).toBeVisible();
  await expect(rail).toBeVisible();
  const railBox = await rail.boundingBox();
  expect(railBox).not.toBeNull();
  expect(railBox!.y + railBox!.height).toBeLessThanOrEqual(900);

  // 唯一 h1、空心 THIS WEEK 装饰、// WEEK 51 / FALL 2026
  await expect(page.locator('h1')).toHaveCount(1);
  const h1 = page.locator('h1');
  await expect(h1).toHaveText('本周放送');
  const hollow = page.locator('.hoso-hero-hollow');
  await expect(hollow).toHaveText('THIS WEEK');
  await expect(hollow).toHaveAttribute('aria-hidden', 'true');
  await expect(page.locator('.hoso-hero-eyebrow')).toContainText('// WEEK 51 / FALL 2026');

  // 命令栏：两主题深色底、导航两个锚点、主题按钮、唯一更新按钮、右侧顺序
  await expect(header).toHaveCSS('background-color', 'rgb(22, 22, 22)');
  await expect(header).toHaveCSS('color', 'rgb(237, 237, 237)');
  const headerBox = await header.boundingBox();
  expect(headerBox).not.toBeNull();
  expect(headerBox!.height).toBeGreaterThanOrEqual(56);
  expect(headerBox!.height).toBeLessThanOrEqual(68);

  const nav = header.locator('[aria-label="页面导航"]');
  await expect(nav).toHaveCount(1);
  await expect(nav.locator('a')).toHaveCount(2);
  await expect(nav.locator('a').nth(0)).toHaveAttribute('href', '#schedule');
  await expect(nav.locator('a').nth(1)).toHaveAttribute('href', '#next');

  await expect(header).toContainText('北京时间');
  const themeBtn = header.getByRole('button', { name: '切换为深色主题' });
  await expect(themeBtn).toHaveCount(1);
  await expect(themeBtn).toBeVisible();
  const refreshBtn = header.getByRole('button', { name: '更新数据' });
  await expect(refreshBtn).toHaveCount(1);
  await expect(refreshBtn).toHaveAttribute('type', 'button');
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('button', { name: '更新数据' })).toHaveCount(1);

  const clockBox = await header.locator('.hoso-cmd-clock').boundingBox();
  const themeBox = await themeBtn.boundingBox();
  const refreshBox = await refreshBtn.boundingBox();
  expect(clockBox).not.toBeNull();
  expect(themeBox).not.toBeNull();
  expect(refreshBox).not.toBeNull();
  expect(clockBox!.x).toBeLessThan(themeBox!.x);
  expect(themeBox!.x).toBeLessThan(refreshBox!.x);

  // 看板：// TODAY / 今日、日期与两位星期号、北京时间大钟、下一部按钮、真实进度
  await expect(board).toContainText('// TODAY / 今日');
  await expect(board).toContainText('北京时间');
  await expect(board).toContainText('19:00:00');
  await expect(board).toContainText('周六');
  await expect(board).toContainText('2026.12.19');
  await expect(board).toContainText('06');
  await expect(board.locator('[aria-label="周六，本周第 6 天"]')).toBeVisible();
  await expect(page.locator('.hoso-board-shadow')).toHaveCount(1);
  await expect(page.locator('.hoso-board-shadow')).toHaveAttribute('aria-hidden', 'true');

  const nextItem = body.items
    .filter((item) => item.airingAt * 1000 > nowMs)
    .sort((a, b) => a.airingAt - b.airingAt)[0];
  const nextEpisode = nextItem.episode === null ? '集数未定' : `第 ${nextItem.episode} 话`;
  const expectedNextLabel = `下一部：${nextItem.title}，周六 12.19 19:30 ${nextEpisode}，距开播约 30 分钟`;
  const nextBtn = board.getByRole('button', { name: /^下一部：/ });
  await expect(nextBtn).toHaveCount(1);
  await expect(nextBtn).toHaveAttribute('aria-label', expectedNextLabel);
  const countdown = nextBtn.locator('.countdown-block');
  await expect(countdown).toBeVisible();
  await expect(countdown).toHaveAttribute('aria-hidden', 'true');
  await expect(countdown).toContainText('00:30:00');
  await expect(countdown).toHaveCSS('background-color', 'rgb(255, 250, 0)');

  const pastCount = body.items.filter((item) => item.airingAt * 1000 <= nowMs).length;
  const progress = board.locator('.ef-progress[role="progressbar"]');
  await expect(progress).toHaveCount(1);
  await expect(progress).toHaveAttribute('aria-valuemin', '0');
  await expect(progress).toHaveAttribute('aria-valuemax', String(body.meta.weekTotal));
  await expect(progress).toHaveAttribute('aria-valuenow', String(pastCount));
  await expect(board).toContainText(`本周已播 ${pastCount} / 81 条`);

  // 七日轨：group 内恰 7 个 aria-pressed 按钮，周六 true，其余 false
  const group = page.getByRole('group', { name: '按星期筛选' });
  await expect(group).toBeVisible();
  const dayButtons = group.locator('button[aria-pressed]');
  await expect(dayButtons).toHaveCount(7);
  await expect(group.locator('button[aria-pressed="true"]')).toHaveCount(1);
  const pressedStates = await dayButtons.evaluateAll((els) =>
    els.map((el) => el.getAttribute('aria-pressed')),
  );
  expect(pressedStates).toEqual(['false', 'false', 'false', 'false', 'false', 'true', 'false']);
  await expect(group.locator('button[aria-pressed="true"]')).toHaveAttribute(
    'aria-label',
    '周六 12.19，12 条更新，今天',
  );
  const railLabels = await dayButtons.evaluateAll((els) =>
    els.map((el) => el.getAttribute('aria-label')),
  );
  expect(railLabels).toEqual([
    '周一 12.14，12 条更新',
    '周二 12.15，9 条更新',
    '周三 12.16，13 条更新',
    '周四 12.17，11 条更新',
    '周五 12.18，15 条更新',
    '周六 12.19，12 条更新，今天',
    '周日 12.20，9 条更新',
  ]);
  await expect(group.locator('button[aria-pressed] > [aria-hidden="true"]')).toHaveCount(7);
  const barValues = await dayButtons.evaluateAll((els) =>
    els.map((el) => el.style.getPropertyValue('--bar').trim()),
  );
  const maxDayCount = Math.max(...body.meta.dayCounts);
  const expectedBars = body.meta.dayCounts.map((count) =>
    count > 0 ? `${Math.max((count / maxDayCount) * 100, 8)}%` : '0%',
  );
  expect(barValues).toEqual(expectedBars);
  await expect(rail).toContainText('// WEEK 51');
  await expect(rail).toContainText('七天放送');
  await expect(rail).toContainText('柱高 = 当日更新条数 / 点击切换日期（北京时间）');

  // Hero 字段行
  const facts = page.locator('.hoso-hero-facts');
  await expect(facts).toContainText('12.14—12.20');
  await expect(facts).toContainText('当季开播 122 部');
  await expect(facts).toContainText('本周 81 条更新');
  await expect(facts).toContainText('北京时间 UTC+8');
  await expect(facts).toHaveAttribute('aria-label', /本周/);
  await expect(page.locator('.hoso-hero-cta')).toHaveAttribute('href', '#schedule');
  await expect(page.locator('.hoso-hero-cta')).toContainText('查看本周放送');
  await expect(page.locator('.ef-marker')).toHaveCount(1);
  await expect(page.locator('.ef-marker')).toHaveText('04:00');

  // 唯一隐藏 live region
  await expect(page.locator('[role="status"]')).toHaveCount(1);
  const status = page.locator('[role="status"]');
  await expect(status).toHaveAttribute('aria-live', 'polite');
  await expect(status).toHaveCSS('position', 'absolute');

  // 入场编排：三色条扫、h1/空心推入（空心晚 140ms）、看板/字段/轨道 pov 3 组错开 100ms
  await expect(page.locator('.hoso-tri')).toHaveClass(/ef-in-sweep/);
  await expect(page.locator('.hoso-tri')).toHaveAttribute('aria-hidden', 'true');
  await expect(h1).toHaveClass(/ef-in-drive/);
  await expect(hollow).toHaveClass(/ef-in-drive/);
  await expect(hollow).toHaveCSS('animation-delay', '0.14s');
  await expect(page.locator('.hoso-board-wrap')).toHaveClass(/ef-in-power/);
  await expect(page.locator('.hoso-hero-facts')).toHaveClass(/ef-in-power/);
  await expect(rail).toHaveClass(/ef-in-power/);
  await expect(page.locator('.hoso-board-wrap')).toHaveCSS('animation-delay', '0.12s');
  await expect(page.locator('.hoso-hero-facts')).toHaveCSS('animation-delay', '0.22s');
  await expect(rail).toHaveCSS('animation-delay', '0.32s');

  // 页面文案不含中间点
  expect(await page.locator('body').innerText()).not.toContain('·');

  // 主题切换：浅 → 深，aria-label 与 data-theme 同步，命令栏仍是深色底
  await themeBtn.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(header.getByRole('button', { name: '切换为浅色主题' })).toBeVisible();
  await expect(header).toHaveCSS('background-color', 'rgb(22, 22, 22)');
  await expect(header).toHaveCSS('color', 'rgb(237, 237, 237)');
});

test('[T08-RAIL] 点周三后列选中态与 live 播报更新、今天标记仍在周六', async ({ page }) => {
  await openShell(page, readyBody(), FIXTURE_NOWS.ready);

  const group = page.getByRole('group', { name: '按星期筛选' });
  const wednesday = group.getByRole('button', { name: '周三 12.16，13 条更新', exact: true });
  const saturday = group.getByRole('button', { name: '周六 12.19，12 条更新，今天', exact: true });

  await expect(saturday).toHaveAttribute('aria-pressed', 'true');
  await expect(wednesday).toHaveAttribute('aria-pressed', 'false');

  await wednesday.click();

  await expect(wednesday).toHaveAttribute('aria-pressed', 'true');
  await expect(group.locator('button[aria-pressed="true"]')).toHaveCount(1);
  await expect(saturday).toHaveAttribute('aria-pressed', 'false');
  await expect(wednesday).toHaveCSS('background-color', 'rgb(22, 22, 22)');
  await expect(wednesday).toHaveCSS('color', 'rgb(255, 255, 255)');

  // 选中列墨底反白；今天是周六且未选中，保留顶部 3px trace 线（inset box-shadow）
  await expect(saturday).toHaveCSS('box-shadow', /0px 3px 0px 0px inset/);
  await expect(saturday).toHaveClass(/is-today/);
  await expect(saturday.locator('.hoso-rail-today')).toHaveText('今日');
  await expect(wednesday).not.toHaveClass(/is-today/);
  await expect(wednesday.locator('.hoso-rail-today')).toHaveCount(0);

  // live 播报（周三 ready 夹具 13 条）
  const status = page.locator('[role="status"]');
  await expect(status).toHaveText('已切换到周三，13 条更新');
  await expect(status).toHaveAttribute('aria-live', 'polite');

  // 切换日不滚动页面
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  // 再点回周六：恢复今天选中态并播报 12 条
  await saturday.click();
  await expect(saturday).toHaveAttribute('aria-pressed', 'true');
  await expect(wednesday).toHaveAttribute('aria-pressed', 'false');
  await expect(status).toHaveText('已切换到周六，12 条更新');
});

test('[T08-BOARD-FALLBACK] 无未来有正在播出、全播完、空周三种看板句，不渲染下一部按钮', async ({
  page,
}) => {
  const board = page.locator('.hoso-board');
  const nextButton = page.getByRole('button', { name: /^下一部：/ });

  // 1) 无未来、有正在播出：显示“正在播出”+ 最早结束的一条 + 剩余 mm:ss，不渲染按钮
  const airing = airingOnlyFixture();
  await openShell(page, airing.body, airing.nowIso);
  await expect(board).toContainText('正在播出');
  await expect(board).toContainText(airing.item.title);
  await expect(board).toContainText('剩余 10:00');
  await expect(nextButton).toHaveCount(0);
  await expect(board.locator('button')).toHaveCount(0);

  // 2) 全播完：完整句“本周更新已全部播出。”
  const allAiredIso = '2026-12-20T23:55:00+08:00';
  await openShell(page, readyBody(allAiredIso), allAiredIso);
  await expect(board).toContainText('本周更新已全部播出。');
  await expect(nextButton).toHaveCount(0);
  await expect(board.locator('button')).toHaveCount(0);
  await expect(board).toContainText('本周已播 81 / 81 条');

  // 3) 合法空周：完整句“本周没有记录到放送。”，隐藏进度
  const emptyDoc = makeScheduleDoc({ name: 'empty-week' });
  const emptyBody = makeRuntimeBody(emptyDoc, { nowIso: FIXTURE_NOWS['empty-week'] });
  await openShell(page, emptyBody, FIXTURE_NOWS['empty-week']);
  await expect(board).toContainText('本周没有记录到放送。');
  await expect(nextButton).toHaveCount(0);
  await expect(board.locator('button')).toHaveCount(0);
  await expect(board.locator('[role="progressbar"]')).toHaveCount(0);
  const group = page.getByRole('group', { name: '按星期筛选' });
  await expect(group.locator('button[aria-pressed]')).toHaveCount(7);
  await expect(group.locator('button[aria-pressed="true"]')).toHaveCount(1);
  await expect(group.locator('button[aria-pressed="true"]')).toHaveAttribute(
    'aria-label',
    '周六 12.19，0 条更新，今天',
  );
  const emptyBars = await group
    .locator('button[aria-pressed]')
    .evaluateAll((els) => els.map((el) => el.style.getPropertyValue('--bar').trim()));
  expect(emptyBars).toEqual(['0%', '0%', '0%', '0%', '0%', '0%', '0%']);
});
