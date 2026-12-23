import { test, expect, type Page } from '@playwright/test';

import {
  FIXTURE_NOWS,
  makeRuntimeBody as makeRuntimeBodyRaw,
  makeScheduleDoc as makeScheduleDocRaw,
} from '../../test/fixtures/schedule-fixtures.js';
import type { ScheduleItem, ScheduleResponse } from '../../src/types';
import { waitForLayout } from './helpers';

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
 * - [T08-LIVE-START] 跨过下一部开播时刻播报一次：mode 仍为 next 与 next→airing 两种情况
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
  await waitForLayout(page);
}

/** 记录隐藏 live region 的每次实际文本变化（用于断言“只播报一次、不每秒改”）。 */
async function watchLiveRegion(page: Page): Promise<void> {
  await page.evaluate(() => {
    const el = document.querySelector('[role="status"]');
    if (!el) throw new Error('缺少 role="status" live region');
    const store = window as unknown as { __hosoLive: string[] };
    store.__hosoLive = [];
    let last = el.textContent ?? '';
    const observer = new MutationObserver(() => {
      const current = el.textContent ?? '';
      if (current !== last) {
        last = current;
        store.__hosoLive.push(current);
      }
    });
    observer.observe(el, { childList: true, characterData: true, subtree: true });
  });
}

async function readLiveSequence(page: Page): Promise<string[]> {
  return page.evaluate(
    () => (window as unknown as { __hosoLive?: string[] }).__hosoLive ?? [],
  );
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

  // 命令栏：两主题深色底、导航单锚点、主题按钮、唯一更新按钮、右侧顺序
  await expect(header).toHaveCSS('background-color', 'rgb(22, 22, 22)');
  await expect(header).toHaveCSS('color', 'rgb(237, 237, 237)');
  const headerBox = await header.boundingBox();
  expect(headerBox).not.toBeNull();
  expect(headerBox!.height).toBeGreaterThanOrEqual(56);
  expect(headerBox!.height).toBeLessThanOrEqual(68);

  const nav = header.locator('[aria-label="页面导航"]');
  await expect(nav).toHaveCount(1);
  await expect(nav.locator('a')).toHaveCount(1);
  await expect(nav.locator('a').nth(0)).toHaveAttribute('href', '#rail');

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
  await expect(page.locator('.hoso-hero-cta')).toHaveAttribute('href', '#rail');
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

test('[T08-NAV-JUMP] 本周放送两个入口都落在七日轨眉标且阴影完全不可见', async ({ page }) => {
  await openShell(page, readyBody(), FIXTURE_NOWS.ready);
  const navLink = page.locator('header [aria-label="页面导航"] a');
  const heroCta = page.locator('.hoso-hero-cta');
  await expect(navLink).toHaveCount(1);
  await expect(navLink).toHaveAttribute('href', '#rail');
  await expect(heroCta).toHaveAttribute('href', '#rail');

  const assertLanding = async () => {
    await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBeGreaterThan(0);
    const state = await page.evaluate(() => {
      const rect = (s: string) => {
        const el = document.querySelector(s);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: Math.round(r.top), bottom: Math.round(r.bottom) };
      };
      return {
        header: rect('header.hoso-cmdbar'),
        eyebrow: rect('.hoso-rail-eyebrow'),
        shadow: rect('.hoso-board-shadow'),
        days: rect('.hoso-rail-days'),
        schedTitle: rect('#schedule-title'),
      };
    });
    expect(state.header).not.toBeNull();
    expect(state.eyebrow).not.toBeNull();
    expect(state.shadow).not.toBeNull();
    // 七日轨眉标紧贴命令栏底（60px），不留白也不被裁
    expect(state.eyebrow!.top).toBeGreaterThanOrEqual(state.header!.bottom - 2);
    expect(state.eyebrow!.top).toBeLessThanOrEqual(state.header!.bottom + 4);
    // 右上角斜线阴影底边完全落在命令栏内，一点都不露出
    expect(state.shadow!.bottom).toBeLessThanOrEqual(state.header!.bottom);
    // 截图中的七日轨与下方分区标题都完整露出
    expect(state.days!.top).toBeGreaterThanOrEqual(state.header!.bottom);
    expect(state.days!.bottom).toBeLessThan(900);
    expect(state.schedTitle!.bottom).toBeLessThan(900);
  };

  await navLink.click();
  await assertLanding();

  // Hero 主按钮与顶部导航落点一致
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBe(0);
  await heroCta.click();
  await assertLanding();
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

test('[T08-LIVE-START] 跨过下一部开播时刻播报一次（仍为 next 与转 airing 两种情况）', async ({
  page,
}) => {
  const status = page.locator('[role="status"]');
  const board = page.locator('.hoso-board');
  const nextButton = page.locator('.hoso-next');
  const beforeIso = '2026-12-19T19:29:59+08:00';
  const afterIso = '2026-12-19T19:30:01+08:00';
  const afterMs = Date.parse(afterIso);

  // 情形 1：后面仍有场次（周日 10:00 等）→ 19:30 的下一部开播后 mode 仍为 next，主条目换成后面的场次
  const ready = readyBody(beforeIso);
  await openShell(page, ready, beforeIso);
  const startItem = ready.items
    .filter((item) => item.airingAt * 1000 > Date.parse(beforeIso))
    .sort((a, b) => a.airingAt - b.airingAt)[0];
  expect(startItem.time).toBe('19:30');
  await expect(nextButton).toHaveAttribute(
    'aria-label',
    `下一部：${startItem.title}，周六 12.19 19:30 ${startItem.episode === null ? '集数未定' : `第 ${startItem.episode} 话`}，距开播约 1 分钟`,
  );
  await expect(status).toHaveText('');

  await watchLiveRegion(page);
  await page.clock.setFixedTime(new Date(afterIso));

  // 播报的是被跨过的上一主条目（19:30），即使此时视图已切换到下一场
  await expect(status).toHaveText('19:30 的作品已开始播出');
  await expect(status).toHaveAttribute('aria-live', 'polite');
  await expect(status).toHaveCSS('position', 'absolute');
  await expect(board).toContainText('19:30:01');

  const laterItem = ready.items
    .filter((item) => item.airingAt * 1000 > afterMs)
    .sort((a, b) => a.airingAt - b.airingAt)[0];
  expect(laterItem.weekday).toBe(7);
  expect(laterItem.date).toBe('2026-12-20');
  expect(laterItem.time).toBe('10:00');
  const laterMinutes = Math.ceil((laterItem.airingAt * 1000 - afterMs) / 60000);
  await expect(nextButton).toHaveCount(1);
  await expect(nextButton).toHaveAttribute(
    'aria-label',
    `下一部：${laterItem.title}，周日 12.20 10:00 ${laterItem.episode === null ? '集数未定' : `第 ${laterItem.episode} 话`}，距开播约 ${laterMinutes} 分钟`,
  );

  // 等过多个整秒，再推进时钟：live 只变过一次、不随秒改写
  await page.waitForTimeout(2200);
  expect(await readLiveSequence(page)).toEqual(['19:30 的作品已开始播出']);
  await page.clock.setFixedTime(new Date('2026-12-19T19:30:05+08:00'));
  await expect(board).toContainText('19:30:05');
  await page.waitForTimeout(1200);
  expect(await readLiveSequence(page)).toEqual(['19:30 的作品已开始播出']);
  await expect(status).toHaveText('19:30 的作品已开始播出');

  // 情形 2：无未来场次 → mode next→airing；正在播出中更早结束的是另一条 19:10 长场次，
  // 仍应按上一主条目（19:30）播报，而不是按 airing 的新主条目（19:10）。
  const doc = makeScheduleDoc({ name: 'ready' });
  const satItems = (doc.items as ScheduleItem[]).filter((item) => item.date === '2026-12-19');
  const startNext = { ...satItems.find((item) => item.time === '19:30')! };
  const otherBase = satItems.find((item) => item.time === '18:30')!;
  const earlierEnding: ScheduleItem = {
    ...otherBase,
    airingAt: Date.parse('2026-12-19T19:10:00+08:00') / 1000,
    duration: 25, // 19:10–19:35 正在播出，且比 19:30 那条（19:30–19:52）更早结束
    episode: 3,
    weekday: 6,
    date: '2026-12-19',
    time: '19:10',
  };
  expect(startNext.duration).toBe(22);
  expect(earlierEnding.title).not.toBe(startNext.title);
  doc.items = [earlierEnding, startNext];
  doc.meta.weekTotal = 2;
  doc.meta.weekMediaTotal = 2;
  doc.meta.dayCounts = [0, 0, 0, 0, 0, 2, 0];
  const modeChangeBody = makeRuntimeBody(doc, { nowIso: beforeIso });

  await openShell(page, modeChangeBody, beforeIso);
  await expect(nextButton).toHaveCount(1);
  await expect(nextButton).toContainText(startNext.title);
  await expect(status).toHaveText('');

  await watchLiveRegion(page);
  await page.clock.setFixedTime(new Date(afterIso));

  await expect(board).toContainText('正在播出');
  await expect(board).toContainText(earlierEnding.title);
  await expect(board).toContainText('剩余 04:59');
  await expect(board.locator('button')).toHaveCount(0);
  await expect(nextButton).toHaveCount(0);
  await expect(status).toHaveText('19:30 的作品已开始播出');
  await page.waitForTimeout(1400);
  expect(await readLiveSequence(page)).toEqual(['19:30 的作品已开始播出']);
  expect(await status.textContent()).not.toContain('19:10');
});

/**
 * Task 1 双行字标（plan Step 1/5）：
 * 空心行退出绝对定位、成为正常流兄弟；中文 h1 行高/字距不裁字；
 * 375px 两行内部不溢出；[RM] 下两行完整显示（opacity:1）。
 */
test('[T08-HERO] hero 双行字标正常流、不重叠、不裁切', async ({ page }) => {
  await openShell(page, readyBody(), FIXTURE_NOWS.ready);

  const h1 = page.locator('h1');
  const hollow = page.locator('.hoso-hero-hollow');

  // 空心行不是绝对定位，作为正常流兄弟渲染
  await expect(hollow).toHaveCSS('position', 'static');

  // 两行不重叠：空心行顶边在实心 h1 底边之下（2px 容差）
  const h1Box = await h1.boundingBox();
  const hollowBox = await hollow.boundingBox();
  expect(h1Box).not.toBeNull();
  expect(hollowBox).not.toBeNull();
  expect(hollowBox!.y).toBeGreaterThan(h1Box!.y + h1Box!.height - 2);

  // 中文不裁字：行高 ≥ 0.98 × 字号，字距非负
  const h1Metrics = await h1.evaluate((el) => {
    const cs = getComputedStyle(el);
    const raw = cs.letterSpacing;
    return {
      lineHeight: parseFloat(cs.lineHeight),
      fontSize: parseFloat(cs.fontSize),
      // Edge 把 `letter-spacing: 0` 计算为 `normal`，它不是负值。
      letterSpacing: raw === 'normal' ? 0 : parseFloat(raw),
    };
  });
  expect(h1Metrics.lineHeight / h1Metrics.fontSize).toBeGreaterThanOrEqual(0.98);
  expect(h1Metrics.letterSpacing).toBeGreaterThanOrEqual(0);
});

test('[T08-HERO-375] hero 375px 下两行字标不溢出', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openShell(page, readyBody(), FIXTURE_NOWS.ready);

  for (const selector of ['h1', '.hoso-hero-hollow']) {
    const metrics = await page.locator(selector).evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(metrics.scrollWidth, `${selector} 内部溢出`).toBeLessThanOrEqual(metrics.clientWidth);
  }
});

test('[T08-HERO-RM] hero 减少动态效果下两行完整显示', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openShell(page, readyBody(), FIXTURE_NOWS.ready);

  await expect(page.locator('h1')).toHaveCSS('opacity', '1');
  await expect(page.locator('.hoso-hero-hollow')).toHaveCSS('opacity', '1');
});

/**
 * Task 2 切角分层：按元素角色换位，终结满屏右下角。
 * 主按钮/周列左上（135deg），下一部卡片右上（-135deg，多边形顶点），筛选块直角平涂。
 */
test('[T08-CUT] 切角分层：周列左上、下一部右上、筛选直角、主按钮左上', async ({ page }) => {
  await openShell(page, readyBody(), FIXTURE_NOWS.ready);

  // 主按钮 .ef-btn.go：左上切角（135deg），mask 双写仍生效
  const ctaMask = await page.locator('.hoso-hero-cta').evaluate((el) => {
    const cs = getComputedStyle(el);
    return cs.maskImage || cs.webkitMaskImage;
  });
  expect(ctaMask).toContain('135deg');

  // 周列：左上多边形，左上顶点改为 (cut, 0) 与 (0, cut)，不再有右下顶点
  const railClip = await page.locator('.hoso-rail-day').first().evaluate(
    (el) => getComputedStyle(el).clipPath,
  );
  expect(railClip).toContain('polygon');
  expect(railClip).toMatch(/\d+(?:\.\d+)?px 0px/);
  expect(railClip).toMatch(/0px \d+(?:\.\d+)?px/);
  expect(railClip).not.toContain('100% calc(100% - 10px)');

  // 下一部（看板按钮）：右上多边形，右上顶点改为 (100% - cut, 0) 与 (100%, cut)
  const nextClip = await page.locator('.hoso-next').evaluate(
    (el) => getComputedStyle(el).clipPath,
  );
  expect(nextClip).toContain('polygon');
  expect(nextClip).toMatch(/calc\(100% - \d+(?:\.\d+)?px\) 0px/);
  expect(nextClip).toMatch(/100% \d+(?:\.\d+)?px/);

  // 侧栏下一部卡片：同为右上
  const cardClip = await page.locator('.hoso-next-card').evaluate(
    (el) => getComputedStyle(el).clipPath,
  );
  expect(cardClip).toMatch(/calc\(100% - \d+(?:\.\d+)?px\) 0px/);
  expect(cardClip).toMatch(/100% \d+(?:\.\d+)?px/);

  // 筛选块是状态切换不是动作：直角平涂，无切角渐变
  await expect(page.locator('.hoso-genre').first()).toHaveCSS('background-image', 'none');
});

/**
 * Task 3 真实数据层次：首屏峰值/已播（与看板同源）、周列编号、看板可见进度。
 * 所有期望值均由夹具真实字段派生，不写死编造数字。
 */
test('[T08-FACTS] hero facts 字段行含峰值日与已播进度，数字与看板同源', async ({ page }) => {
  const nowIso = FIXTURE_NOWS.ready;
  const nowMs = Date.parse(nowIso);
  const body = readyBody(nowIso);
  await openShell(page, body, nowIso);

  const perDay = [0, 0, 0, 0, 0, 0, 0];
  for (const item of body.items) perDay[item.weekday - 1] += 1;
  const peakCount = Math.max(...perDay);
  const peakDay = body.meta.weekDays[perDay.indexOf(peakCount)];
  const pastCount = body.items.filter((item) => item.airingAt * 1000 <= nowMs).length;

  const facts = page.locator('.hoso-hero-facts');
  await expect(facts).toContainText(`本周峰值：${peakDay.zh}（${peakCount} 条）`);
  await expect(facts).toContainText(`已播 ${pastCount} / ${body.meta.weekTotal} 条`);
  await expect(facts).toHaveAttribute('aria-label', new RegExp(`峰值.*${peakCount}`));
  // 与看板同源：同一 now 下两处数字一致
  await expect(page.locator('.hoso-board')).toContainText(
    `本周已播 ${pastCount} / ${body.meta.weekTotal} 条`,
  );
  // 新增数字走等宽宽体字段
  await expect(facts.locator('.hoso-fact-num').first()).toHaveCSS(
    'font-variant-numeric',
    'tabular-nums',
  );
});

test('[T08-RAIL-DIGITS] 周列 rail No.0n 宽体编号与真实计数一致', async ({ page }) => {
  const body = readyBody();
  await openShell(page, body, FIXTURE_NOWS.ready);

  const days = page.locator('.hoso-rail-day');
  await expect(days).toHaveCount(7);

  // 宽体编号 No.0n = 真实 weekday（1=周一..7=周日），不是新日期刻度
  const nums = await days.evaluateAll((els) =>
    els.map((el) => el.querySelector('.hoso-rail-no')?.textContent ?? ''),
  );
  expect(nums).toEqual(body.meta.weekDays.map((day) => `No.0${day.weekday}`));

  // data-digits 沿用既有：count>=100 为 '3' 否则 '2'；既有计数仍等于真实 count
  const digits = await days.evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-digits')),
  );
  expect(digits).toEqual(body.meta.dayCounts.map((count) => (count >= 100 ? '3' : '2')));
  const counts = await days.evaluateAll((els) =>
    els.map((el) => el.querySelector('.hoso-rail-num')?.textContent ?? ''),
  );
  expect(counts).toEqual(body.meta.dayCounts.map(String));

  // 编号与既有日期刻度并列存在，且为等宽宽体
  await expect(days.first()).toContainText(body.meta.weekDays[0].label);
  await expect(days.first().locator('.hoso-rail-no')).toHaveCSS(
    'font-variant-numeric',
    'tabular-nums',
  );
});

test('[T08-PROGRESS] 看板 progress 唯一进度条：计数型 aria、百分比读数、可见黄填充', async ({
  page,
}) => {
  const nowIso = FIXTURE_NOWS.ready;
  const body = readyBody(nowIso);
  await openShell(page, body, nowIso);

  const pastCount = body.items.filter((item) => item.airingAt * 1000 <= Date.parse(nowIso)).length;
  const total = body.meta.weekTotal;
  const percentText = `${String(Math.round((pastCount / total) * 100)).padStart(3, '0')}%`;

  const progress = page.locator('.hoso-board [role="progressbar"]');
  await expect(progress).toHaveCount(1);
  // ARIA 保持计数语义：aria-valuemin/max/now 都是条数，不是百分比
  await expect(progress).toHaveAttribute('aria-valuemin', '0');
  await expect(progress).toHaveAttribute('aria-valuemax', String(total));
  await expect(progress).toHaveAttribute('aria-valuenow', String(pastCount));
  await expect(progress).not.toHaveAttribute('aria-valuenow', percentText);
  // 百分比读数由既有 percentText 呈现
  await expect(progress.locator('.hoso-board-progress-readout')).toHaveText(percentText);

  // 填充宽度来自真实 ratio，条身加厚、直角、纯色填充无渐变
  const p = await progress.evaluate((el) => el.style.getPropertyValue('--p').trim());
  expect(Number(p)).toBeCloseTo(pastCount / total);
  const fill = await progress.locator('i').evaluate((el) => {
    const cs = getComputedStyle(el);
    return { height: parseFloat(cs.height), radius: cs.borderRadius, bg: cs.backgroundImage };
  });
  expect(fill.height).toBeGreaterThanOrEqual(12);
  expect(fill.radius).toBe('0px');
  expect(fill.bg).toBe('none');
});

/**
 * 字标裁切：kit 的 ef-drive 结束帧 clip-path 纵向为 0，会把溢出边框的字形墨迹（尤其底部）切掉。
 * 本地关键帧必须把上下裁切盒外扩（负值），终态不再裁字。
 */
test('[T08-HERO-CLIP] 双行字标终态 clip-path 纵向外扩，不裁字形', async ({ page }) => {
  await openShell(page, readyBody(), FIXTURE_NOWS.ready);

  for (const selector of ['h1', '.hoso-hero-hollow']) {
    const readClip = () =>
      page.locator(selector).evaluate((el) => {
        const value = getComputedStyle(el).clipPath;
        if (!value.startsWith('inset(')) return { value, top: NaN, bottom: NaN };
        const parts = value.slice(value.indexOf('(') + 1, value.lastIndexOf(')')).trim().split(/\s+/);
        return { value, top: parseFloat(parts[0]), bottom: parseFloat(parts[2]) };
      });
    await expect
      .poll(async () => {
        const clip = await readClip();
        return clip.top < 0 && clip.bottom < 0;
      }, { timeout: 4000 })
      .toBe(true);
    const clip = await readClip();
    expect(clip.top, `${selector} 顶部仍被裁切：${clip.value}`).toBeLessThan(0);
    expect(clip.bottom, `${selector} 底部仍被裁切：${clip.value}`).toBeLessThan(0);
  }
});

/**
 * 首屏两栏同高 + 北京时间与上一行同行：
 * 左栏主标题与空心英文缩小后，通过网格拉伸与底边对齐让左右两栏等高；
 * “北京时间 UTC+8”不再掉到字段行第二行。
 */
test('[T08-TOP-BALANCE] 首屏两栏等高且字段行含北京时间单行', async ({ page }) => {
  for (const width of [1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await openShell(page, readyBody(), FIXTURE_NOWS.ready);

    const boxes = await page.evaluate(() => {
      const h = document.querySelector('.hoso-hero')!.getBoundingClientRect();
      const b = document.querySelector('.hoso-board')!.getBoundingClientRect();
      const facts = document.querySelector('.hoso-hero-facts')!;
      const rows = new Set(
        Array.from(facts.children).map((li) => Math.round(li.getBoundingClientRect().top)),
      ).size;
      return {
        heroH: h.height,
        boardH: b.height,
        heroBottom: h.bottom,
        boardBottom: b.bottom,
        rows,
      };
    });

    expect(Math.abs(boxes.heroH - boxes.boardH), `${width}px 两栏高度差`).toBeLessThanOrEqual(1);
    expect(
      Math.abs(boxes.heroBottom - boxes.boardBottom),
      `${width}px 两栏底边差`,
    ).toBeLessThanOrEqual(1);
    expect(boxes.rows, `${width}px 字段行应单行（北京时间与上一行同行）`).toBe(1);
    await expect(page.locator('.hoso-hero-facts')).toContainText('北京时间 UTC+8');
  }
});
