import { test, expect, type Page } from '@playwright/test';

import {
  FIXTURE_NOWS,
  makeRuntimeBody as makeRuntimeBodyRaw,
  makeScheduleDoc as makeScheduleDocRaw,
} from '../../test/fixtures/schedule-fixtures.js';
import type { ScheduleItem, ScheduleResponse } from '../../src/types';
import { expectNoHorizontalOverflow, mockFollowsApi, waitForLayout } from './helpers';

// 夹具 JS 工厂的 nowIso 默认参数会被 TS 推断为单一字面量；E2E 需要任意 nowIso，故收窄为显式签名。
/* eslint-disable @typescript-eslint/no-explicit-any */
const makeScheduleDoc = makeScheduleDocRaw as (options?: { name?: string }) => any;
const makeRuntimeBody = makeRuntimeBodyRaw as (
  doc: any,
  options?: { nowIso?: string },
) => ScheduleResponse;

/**
 * Task 8 shell E2E（全部离线：page.route 拦截 /api/schedule，夹具仅测试数据）。
 * - [T08-SHELL] 1440 紧凑刊头 + 全宽横向状态带 + 七日轨、唯一 h1、命令栏与唯一 live region
 * - [T08-NAV-JUMP] 「本周放送」导航跳到 #schedule 且不被吸顶命令栏遮挡、跳过链接聚焦标题
 * - [T08-RAIL] 点周三后选中态与 live 播报更新（次更新）、今天标记仍在周六
 * - [T08-BOARD-FALLBACK] 正在播出可点开详情、全播完与空周纯文本回退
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
  await page.route('**/api/presence**', (route) => route.fulfill({ status: 204, body: '' }));
  await mockFollowsApi(page);
  await page.clock.setFixedTime(new Date(nowIso));
  await mockSchedule(page, body);
  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('h1')).toHaveText('本周放送');
  await waitForLayout(page);
}

/** 记录隐藏 live region 的每次实际文本变化（用于断言“只播报一次、不每秒改”）。 */
async function watchLiveRegion(page: Page): Promise<void> {
  await page.evaluate(() => {
    const el = document.querySelector('.hoso-app > [role="status"]');
    if (!el) throw new Error('缺少隐藏 role="status" live region');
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

test('[T08-SHELL] 1440 首屏紧凑刊头、横向状态带、瘦身七日轨与唯一 h1/下一部', async ({ page }) => {
  const nowMs = Date.parse(FIXTURE_NOWS.ready);
  const body = readyBody();
  await openShell(page, body, FIXTURE_NOWS.ready);

  // 外壳块都在首屏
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

  // 唯一 h1、紧凑眉标与周范围；旧版装饰字/字段行/CTA/04:00 标记均已移除
  await expect(page.locator('h1')).toHaveCount(1);
  const h1 = page.locator('h1');
  await expect(h1).toHaveText('本周放送');
  await expect(page.locator('.hoso-hero-hollow')).toHaveCount(0);
  await expect(page.locator('.hoso-hero-eyebrow')).toHaveText('// WEEK 51');
  const range = page.locator('.hoso-hero-range');
  await expect(range.locator('time')).toHaveCount(2);
  await expect(range.locator('time').nth(0)).toHaveText('12.14');
  await expect(range.locator('time').nth(0)).toHaveAttribute('datetime', '2026-12-14');
  await expect(range.locator('time').nth(1)).toHaveText('12.20');
  await expect(range.locator('time').nth(1)).toHaveAttribute('datetime', '2026-12-20');
  await expect(range.locator('.hoso-hero-season')).toHaveText(` / ${body.meta.seasonLabel}`);

  // 命令栏：两主题深色底、导航单锚点指向 #schedule、主题按钮、唯一更新按钮、右侧顺序
  await expect(header).toHaveCSS('background-color', 'rgb(22, 22, 22)');
  await expect(header).toHaveCSS('color', 'rgb(237, 237, 237)');
  const headerBox = await header.boundingBox();
  expect(headerBox).not.toBeNull();
  expect(headerBox!.height).toBeGreaterThanOrEqual(56);
  expect(headerBox!.height).toBeLessThanOrEqual(68);

  const nav = header.locator('[aria-label="页面导航"]');
  await expect(nav).toHaveCount(1);
  await expect(nav.locator('a')).toHaveCount(1);
  await expect(nav.locator('a').nth(0)).toHaveAttribute('href', '#schedule');
  await expect(nav.locator('a').nth(0)).toHaveText('本周放送');

  // 全页可见「北京时间」只在顶栏时钟 label 出现一次
  await expect(header).toContainText('北京时间');
  expect(await header.getByText('北京时间', { exact: true }).count()).toBe(1);
  const bodyText = await page.locator('body').innerText();
  expect(bodyText.split('北京时间')).toHaveLength(2);
  expect(bodyText).not.toContain('THIS WEEK');

  const themeBtn = header.getByRole('button', { name: '切换为深色主题' });
  await expect(themeBtn).toHaveCount(1);
  await expect(themeBtn).toBeVisible();
  const refreshBtn = header.getByRole('button', { name: '更新数据' });
  await expect(refreshBtn).toHaveCount(1);
  await expect(refreshBtn).toHaveAttribute('type', 'button');
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'false');
  await expect(refreshBtn).toBeEnabled();
  await expect(page.getByRole('button', { name: '更新数据' })).toHaveCount(1);

  const clockBox = await header.locator('.hoso-cmd-clock').boundingBox();
  const themeBox = await themeBtn.boundingBox();
  const refreshBox = await refreshBtn.boundingBox();
  expect(clockBox).not.toBeNull();
  expect(themeBox).not.toBeNull();
  expect(refreshBox).not.toBeNull();
  expect(clockBox!.x).toBeLessThan(themeBox!.x);
  expect(themeBox!.x).toBeLessThan(refreshBox!.x);

  // 横向状态带：左今日日期与秒级时钟，中下一部按钮，右真实进度；无斜线阴影与巨大日期号
  await expect(board).toContainText('周六');
  await expect(board.locator('.hoso-board-zh')).toHaveText('周六');
  await expect(board.locator('time.hoso-board-date-dot')).toHaveText('12.19');
  await expect(board.locator('time.hoso-board-date-dot')).toHaveAttribute('datetime', '2026-12-19');
  await expect(board.locator('.hoso-board-clock-time')).toHaveText('19:00:00');
  await expect(board).not.toContainText('北京时间');
  await expect(board.locator('.hoso-board-no')).toHaveCount(0);
  await expect(board.locator('[aria-label="周六，本周第 6 天"]')).toHaveCount(0);
  await expect(page.locator('.hoso-board-shadow')).toHaveCount(0);
  await expect(board).toHaveClass(/ef-panel/);

  const nextItem = body.items
    .filter((item) => item.airingAt * 1000 > nowMs)
    .sort((a, b) => a.airingAt - b.airingAt)[0];
  const nextEpisode = nextItem.episode === null ? '话数未定' : `第 ${nextItem.episode} 话`;
  const minutesToStart = Math.max(1, Math.ceil((nextItem.airingAt * 1000 - nowMs) / 60000));
  const expectedNextLabel = `下一部：${nextItem.title}，周六 12.19 19:30 ${nextEpisode}，距开播约 ${minutesToStart} 分钟`;
  const nextBtn = board.locator('button.hoso-next');
  await expect(nextBtn).toHaveCount(1);
  await expect(nextBtn).toHaveAttribute('aria-label', expectedNextLabel);
  await expect(nextBtn.locator('.hoso-next-eyebrow')).toHaveText('// NEXT');
  await expect(nextBtn.locator('.hoso-next-title')).toHaveText(nextItem.title);
  await expect(nextBtn.locator('.hoso-next-meta')).toHaveText(`周六 12.19 19:30 / ${nextEpisode}`);
  const countdown = nextBtn.locator('.countdown-block');
  await expect(countdown).toBeVisible();
  await expect(countdown).toHaveAttribute('aria-hidden', 'true');
  await expect(countdown).toContainText('距开播');
  await expect(countdown).toContainText('00:30:00');
  await expect(countdown).toHaveCSS('background-color', 'rgb(255, 250, 0)');
  await expect(page.locator('.countdown-block')).toHaveCount(1);

  const pastCount = body.items.filter((item) => item.airingAt * 1000 <= nowMs).length;
  const progress = board.locator('.hoso-board-progress[role="progressbar"]');
  await expect(progress).toHaveCount(1);
  await expect(progress).toHaveAttribute('aria-valuemin', '0');
  await expect(progress).toHaveAttribute('aria-valuemax', String(body.meta.weekTotal));
  await expect(progress).toHaveAttribute('aria-valuenow', String(pastCount));
  await expect(progress).toHaveAttribute('aria-label', `本周已播 ${pastCount} / ${body.meta.weekTotal} 次`);
  await expect(progress.locator('.hoso-board-progress-label')).toHaveText(
    `已播 ${pastCount} / ${body.meta.weekTotal} 次`,
  );

  // 七日轨：group 内恰 7 个 aria-pressed 按钮，周六 true，其余 false；无旧编号/眉标/提示文案
  const group = page.getByRole('group', { name: '按星期筛选' });
  await expect(group).toBeVisible();
  await expect(rail.locator('h2#rail-title')).toHaveText('按星期筛选');
  await expect(rail.locator('h2#rail-title')).toHaveClass(/hoso-sr-only/);
  const dayButtons = group.locator('button[aria-pressed]');
  await expect(dayButtons).toHaveCount(7);
  await expect(group.locator('button[aria-pressed="true"]')).toHaveCount(1);
  const pressedStates = await dayButtons.evaluateAll((els) =>
    els.map((el) => el.getAttribute('aria-pressed')),
  );
  expect(pressedStates).toEqual(['false', 'false', 'false', 'false', 'false', 'true', 'false']);
  await expect(group.locator('button[aria-pressed="true"]')).toHaveAttribute(
    'aria-label',
    '周六 12.19，12 次更新，今天',
  );
  const railLabels = await dayButtons.evaluateAll((els) =>
    els.map((el) => el.getAttribute('aria-label')),
  );
  expect(railLabels).toEqual([
    '周一 12.14，12 次更新',
    '周二 12.15，9 次更新',
    '周三 12.16，13 次更新',
    '周四 12.17，11 次更新',
    '周五 12.18，15 次更新',
    '周六 12.19，12 次更新，今天',
    '周日 12.20，9 次更新',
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
  await expect(rail.locator('.hoso-rail-no')).toHaveCount(0);
  await expect(rail.locator('.hoso-rail-short')).toHaveCount(0);
  await expect(rail).not.toContainText('七天放送');
  await expect(rail).not.toContainText('柱高');
  await expect(rail).not.toContainText('// WEEK');
  await expect(page.locator('.hoso-hero-facts')).toHaveCount(0);
  await expect(page.locator('.hoso-hero-cta')).toHaveCount(0);
  await expect(page.locator('.ef-marker')).toHaveCount(0);

  // 唯一隐藏 live region
  await expect(page.locator('[role="status"]')).toHaveCount(1);
  const status = page.locator('[role="status"]');
  await expect(status).toHaveAttribute('aria-live', 'polite');
  await expect(status).toHaveCSS('position', 'absolute');

  // 入场编排：三色条扫、h1 推入、状态带与轨道 pov 错开（--i 0 与 --i 2）
  await expect(page.locator('.hoso-tri')).toHaveClass(/ef-in-sweep/);
  await expect(page.locator('.hoso-tri')).toHaveAttribute('aria-hidden', 'true');
  await expect(h1).toHaveClass(/ef-in-drive/);
  await expect(page.locator('.hoso-board-wrap')).toHaveClass(/ef-in-power/);
  await expect(rail).toHaveClass(/ef-in-power/);
  await expect(page.locator('.hoso-board-wrap')).toHaveCSS('animation-delay', '0.12s');
  await expect(rail).toHaveCSS('animation-delay', '0.32s');

  // 页面文案不含中间点、无横向溢出
  expect(await page.locator('body').innerText()).not.toContain('·');
  await expectNoHorizontalOverflow(page);

  // 主题切换：浅 → 深，aria-label 与 data-theme 同步，主题按钮可见文字为目标主题，命令栏仍是深色底
  expect((await themeBtn.innerText()).trim()).toBe('深色');
  await themeBtn.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const lightThemeBtn = header.getByRole('button', { name: '切换为浅色主题' });
  await expect(lightThemeBtn).toBeVisible();
  expect((await lightThemeBtn.innerText()).trim()).toBe('浅色');
  await expect(header).toHaveCSS('background-color', 'rgb(22, 22, 22)');
  await expect(header).toHaveCSS('color', 'rgb(237, 237, 237)');
});

test('[T08-NAV-JUMP] 「本周放送」导航落在列表区且不被吸顶命令栏遮挡，跳过链接聚焦标题', async ({ page }) => {
  await openShell(page, readyBody(), FIXTURE_NOWS.ready);
  const navLink = page.locator('header [aria-label="页面导航"] a');
  await expect(navLink).toHaveCount(1);
  await expect(navLink).toHaveAttribute('href', '#schedule');
  await expect(page.locator('.hoso-hero-cta')).toHaveCount(0);

  await navLink.click();
  await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBeGreaterThan(0);
  await expect(page).toHaveURL(/#schedule$/);
  // scroll-padding-top 60px + #schedule scroll-margin-top 76px，最终落在吸顶栏下方约 136px
  await expect
    .poll(async () => (await page.locator('#schedule').boundingBox())!.y)
    .toBeLessThanOrEqual(140);
  const state = await page.evaluate(() => {
    const rect = (s: string) => {
      const el = document.querySelector(s);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom) };
    };
    return {
      header: rect('header.hoso-cmdbar'),
      schedule: rect('#schedule'),
      title: rect('#schedule-title'),
      firstRow: rect('.sched-list .sched-row'),
    };
  });
  expect(state.header).not.toBeNull();
  expect(state.schedule).not.toBeNull();
  expect(state.title).not.toBeNull();
  expect(state.firstRow).not.toBeNull();
  // 留出吸顶命令栏（60px）与呼吸间距，标题与首行完整落在视口内
  expect(state.schedule!.top).toBeGreaterThanOrEqual(state.header!.bottom);
  expect(state.schedule!.top).toBeLessThanOrEqual(state.header!.bottom + 80);
  expect(state.title!.top).toBeGreaterThanOrEqual(state.header!.bottom);
  expect(state.title!.bottom).toBeLessThan(900);
  expect(state.firstRow!.bottom).toBeLessThanOrEqual(900);

  // 键盘可达性：跳过链接是首个可聚焦元素，激活后焦点移到 #schedule-title
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
  const skip = page.locator('.hoso-skip');
  await skip.focus();
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('#schedule-title')).toBeFocused();
});

test('[T08-RAIL] 点周三后列选中态与 live 播报更新、今天标记仍在周六', async ({ page }) => {
  await openShell(page, readyBody(), FIXTURE_NOWS.ready);

  const group = page.getByRole('group', { name: '按星期筛选' });
  const wednesday = group.getByRole('button', { name: '周三 12.16，13 次更新', exact: true });
  const saturday = group.getByRole('button', { name: '周六 12.19，12 次更新，今天', exact: true });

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

  // live 播报（周三 ready 夹具 13 次）
  const status = page.locator('.hoso-app > [role="status"]');
  await expect(status).toHaveText('已切换到周三，13 次更新');
  await expect(status).toHaveAttribute('aria-live', 'polite');
  await expect(page.locator('[role="status"]')).toHaveCount(1);

  // 切换日不滚动页面
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  // 再点回周六：恢复今天选中态并播报 12 次
  await saturday.click();
  await expect(saturday).toHaveAttribute('aria-pressed', 'true');
  await expect(wednesday).toHaveAttribute('aria-pressed', 'false');
  await expect(status).toHaveText('已切换到周六，12 次更新');
});

test('[T08-BOARD-FALLBACK] 正在播出主项可点开详情，全播完与空周为纯文本回退', async ({ page }) => {
  const board = page.locator('.hoso-board');

  // 1) 无未来、有正在播出：// ON AIR + 标题 + 剩余 10:00，按钮可点击打开详情
  const airing = airingOnlyFixture();
  await openShell(page, airing.body, airing.nowIso);
  const airingBtn = board.locator('button.hoso-next');
  await expect(airingBtn).toHaveCount(1);
  await expect(airingBtn.locator('.hoso-next-eyebrow')).toHaveText('// ON AIR');
  await expect(airingBtn).toHaveAttribute(
    'aria-label',
    `正在播出：${airing.item.title}，周日 12.20 19:00 第 5 话`,
  );
  await expect(board).toContainText(airing.item.title);
  await expect(board.locator('.countdown-block .countdown-caption')).toHaveText('剩余');
  await expect(board.locator('.countdown-block .countdown-digits')).toHaveText('10:00');
  await expect(board.locator('.countdown-block')).toHaveCSS('background-color', 'rgb(255, 250, 0)');
  await expect(board.locator('.hoso-board-progress-label')).toHaveText('已播 1 / 1 次');
  await airingBtn.click();
  const dialog = page.locator('dialog.detail-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#detail-title')).toHaveText(airing.item.title);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(airingBtn).toBeFocused();

  // 2) 全播完：完整句“本周更新已全部播出。”，0 按钮，进度 81/81
  const allAiredIso = '2026-12-20T23:55:00+08:00';
  await openShell(page, readyBody(allAiredIso), allAiredIso);
  await expect(board.locator('.hoso-board-fallback-text')).toHaveText('本周更新已全部播出。');
  await expect(board.locator('button')).toHaveCount(0);
  await expect(board.locator('.countdown-block')).toHaveCount(0);
  await expect(board.locator('.hoso-board-progress-label')).toHaveText('已播 81 / 81 次');
  await expect(board.locator('.hoso-board-progress-readout')).toHaveText('100%');

  // 3) 合法空周：完整句“本周没有记录到放送。”，隐藏进度
  const emptyDoc = makeScheduleDoc({ name: 'empty-week' });
  const emptyBody = makeRuntimeBody(emptyDoc, { nowIso: FIXTURE_NOWS['empty-week'] });
  await openShell(page, emptyBody, FIXTURE_NOWS['empty-week']);
  await expect(board.locator('.hoso-board-fallback-text')).toHaveText('本周没有记录到放送。');
  await expect(board.locator('button')).toHaveCount(0);
  await expect(board.locator('[role="progressbar"]')).toHaveCount(0);
  const group = page.getByRole('group', { name: '按星期筛选' });
  await expect(group.locator('button[aria-pressed]')).toHaveCount(7);
  await expect(group.locator('button[aria-pressed="true"]')).toHaveCount(1);
  await expect(group.locator('button[aria-pressed="true"]')).toHaveAttribute(
    'aria-label',
    '周六 12.19，0 次更新，今天',
  );
  const emptyBars = await group
    .locator('button[aria-pressed]')
    .evaluateAll((els) => els.map((el) => el.style.getPropertyValue('--bar').trim()));
  expect(emptyBars).toEqual(['0%', '0%', '0%', '0%', '0%', '0%', '0%']);
});

test('[T08-LIVE-START] 跨过下一部开播时刻播报一次（仍为 next 与转 airing 两种情况）', async ({
  page,
}) => {
  const status = page.locator('.hoso-app > [role="status"]');
  const board = page.locator('.hoso-board');
  const nextButton = page.locator('.hoso-board .hoso-next');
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
  const startEp = startItem.episode === null ? '话数未定' : `第 ${startItem.episode} 话`;
  await expect(nextButton).toHaveAttribute(
    'aria-label',
    `下一部：${startItem.title}，周六 12.19 19:30 ${startEp}，距开播约 1 分钟`,
  );
  await expect(status).toHaveText('');

  await watchLiveRegion(page);
  await page.clock.setFixedTime(new Date(afterIso));

  // 播报的是被跨过的上一主条目（19:30），即使此时视图已切换到下一场
  await expect(status).toHaveText('19:30 的作品已开始播出');
  await expect(status).toHaveAttribute('aria-live', 'polite');
  await expect(status).toHaveCSS('position', 'absolute');
  await expect(board.locator('.hoso-board-clock-time')).toHaveText('19:30:01');

  const laterItem = ready.items
    .filter((item) => item.airingAt * 1000 > Date.parse(afterIso))
    .sort((a, b) => a.airingAt - b.airingAt)[0];
  expect(laterItem.weekday).toBe(7);
  expect(laterItem.date).toBe('2026-12-20');
  expect(laterItem.time).toBe('10:00');
  const laterEp = laterItem.episode === null ? '话数未定' : `第 ${laterItem.episode} 话`;
  const laterMinutes = Math.max(1, Math.ceil((laterItem.airingAt * 1000 - afterMs) / 60000));
  await expect(nextButton).toHaveCount(1);
  await expect(nextButton).toHaveAttribute(
    'aria-label',
    `下一部：${laterItem.title}，周日 12.20 10:00 ${laterEp}，距开播约 ${laterMinutes} 分钟`,
  );

  // 等过多个整秒，再推进时钟：live 只变过一次、不随秒改写
  await page.waitForTimeout(2200);
  expect(await readLiveSequence(page)).toEqual(['19:30 的作品已开始播出']);
  await page.clock.setFixedTime(new Date('2026-12-19T19:30:05+08:00'));
  await expect(board.locator('.hoso-board-clock-time')).toHaveText('19:30:05');
  await page.waitForTimeout(1200);
  expect(await readLiveSequence(page)).toEqual(['19:30 的作品已开始播出']);
  await expect(status).toHaveText('19:30 的作品已开始播出');

  // 情形 2：无未来场次 → mode next→airing；正在播出中更早结束的是另一条 19:10 长场次，
  // 仍应按上一主条目（19:30）播报；airing 主项在新状态带中仍是可点按钮。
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

  await expect(nextButton).toHaveCount(1);
  await expect(nextButton.locator('.hoso-next-eyebrow')).toHaveText('// ON AIR');
  await expect(nextButton).toContainText(earlierEnding.title);
  await expect(nextButton.locator('.countdown-block')).toContainText('剩余');
  await expect(nextButton.locator('.countdown-digits')).toHaveText('04:59');
  await expect(board.locator('button')).toHaveCount(1);
  await expect(status).toHaveText('19:30 的作品已开始播出');
  await page.waitForTimeout(1400);
  expect(await readLiveSequence(page)).toEqual(['19:30 的作品已开始播出']);
  expect(await status.textContent()).not.toContain('19:10');
});

/**
 * 刊头 h1：正常流、行高不裁字；无空心行占位。
 */
test('[T08-HERO] hero 单 h1 正常流、不裁切、无空心装饰行', async ({ page }) => {
  await openShell(page, readyBody(), FIXTURE_NOWS.ready);

  const h1 = page.locator('h1');
  await expect(h1).toHaveCSS('position', 'static');
  await expect(page.locator('.hoso-hero-hollow')).toHaveCount(0);

  const h1Metrics = await h1.evaluate((el) => {
    const cs = getComputedStyle(el);
    const raw = cs.letterSpacing;
    return {
      lineHeight: parseFloat(cs.lineHeight),
      fontSize: parseFloat(cs.fontSize),
      whiteSpace: cs.whiteSpace,
      // Edge 把 `letter-spacing: 0` 计算为 `normal`，它不是负值。
      letterSpacing: raw === 'normal' ? 0 : parseFloat(raw),
    };
  });
  expect(h1Metrics.fontSize).toBeCloseTo(56, 0);
  expect(h1Metrics.lineHeight / h1Metrics.fontSize).toBeGreaterThanOrEqual(1.0);
  expect(h1Metrics.whiteSpace).toBe('nowrap');
  // 工业字标字距略收紧但不得裁字，负值需在行高余量内（-0.01em）
  expect(h1Metrics.letterSpacing).toBeGreaterThanOrEqual(-h1Metrics.fontSize * 0.02);
});

test('[T08-HERO-375] 375px 刊头、状态带与七日轨窄屏完整可读且无横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const body = readyBody();
  const nowMs = Date.parse(FIXTURE_NOWS.ready);
  const pastCount = body.items.filter((item) => item.airingAt * 1000 <= nowMs).length;
  await openShell(page, body, FIXTURE_NOWS.ready);

  for (const selector of ['h1', '.hoso-hero-range']) {
    const metrics = await page.locator(selector).evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(metrics.scrollWidth, `${selector} 内部溢出`).toBeLessThanOrEqual(metrics.clientWidth + 1);
  }
  await expect(page.locator('h1')).toHaveCSS('font-size', '41.6px');
  await expect(page.locator('.hoso-hero-hollow')).toHaveCount(0);

  // 窄屏七日轨仍显示英文缩写、今日徽标与「次」单位
  const group = page.getByRole('group', { name: '按星期筛选' });
  await expect(group.locator('.hoso-rail-en')).toHaveCount(7);
  for (let i = 0; i < 7; i += 1) {
    await expect(group.locator('.hoso-rail-en').nth(i)).toBeVisible();
  }
  await expect(group.locator('.hoso-rail-today')).toHaveCount(1);
  await expect(group.locator('.hoso-rail-today')).toBeVisible();
  await expect(group.locator('.hoso-rail-today')).toHaveText('今日');
  await expect(group.locator('.hoso-rail-today-short')).toHaveCount(0);
  for (const unit of await group.locator('.hoso-rail-unit').all()) {
    await expect(unit).toBeVisible();
    expect((await unit.textContent())?.trim()).toBe('次');
  }

  // 窄屏进度可见文案缩成「已播」，但 DOM 与 aria 语义仍是完整计数
  const label = page.locator('.hoso-board-progress-label');
  expect((await label.textContent())?.replace(/\s+/g, ' ').trim()).toBe(
    `已播 ${pastCount} / ${body.meta.weekTotal} 次`,
  );
  await expect(page.locator('.hoso-board-progress')).toHaveAttribute(
    'aria-label',
    `本周已播 ${pastCount} / ${body.meta.weekTotal} 次`,
  );
  await expectNoHorizontalOverflow(page);
});

test('[T08-HERO-RM] hero 减少动态效果下完整显示', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openShell(page, readyBody(), FIXTURE_NOWS.ready);

  await expect(page.locator('h1')).toHaveCSS('opacity', '1');
  await expect(page.locator('.hoso-hero-range')).toHaveCSS('opacity', '1');
});

/**
 * 切角分层：周列左上（135deg 多边形左上顶点）、下一部按钮右上切角、筛选块直角平涂。
 */
test('[T08-CUT] 切角分层：周列左上、下一部按钮右上、筛选直角', async ({ page }) => {
  await openShell(page, readyBody(), FIXTURE_NOWS.ready);

  await expect(page.locator('.hoso-hero-cta')).toHaveCount(0);

  // 周列：左上多边形，左上顶点为 (cut, 0) 与 (0, cut)，不再有右下顶点
  const railClip = await page.locator('.hoso-rail-day').first().evaluate(
    (el) => getComputedStyle(el).clipPath,
  );
  expect(railClip).toContain('polygon');
  expect(railClip).toMatch(/\d+(?:\.\d+)?px 0px/);
  expect(railClip).toMatch(/0px \d+(?:\.\d+)?px/);
  expect(railClip).not.toContain('100% calc(100% - 10px)');

  // 下一部（状态带按钮）：右上多边形，右上顶点为 (100% - cut, 0) 与 (100%, cut)
  const nextClip = await page.locator('.hoso-board .hoso-next').evaluate(
    (el) => getComputedStyle(el).clipPath,
  );
  expect(nextClip).toContain('polygon');
  expect(nextClip).toMatch(/calc\(100% - \d+(?:\.\d+)?px\) 0px/);
  expect(nextClip).toMatch(/100% \d+(?:\.\d+)?px/);

  // 筛选块是状态切换不是动作：直角平涂，无切角渐变
  await expect(page.locator('.hoso-genre').first()).toHaveCSS('background-image', 'none');
});

/**
 * 真实数据层次：刊头日期范围来自 meta，状态带进度与条目开播数一致。
 */
test('[T08-FACTS] 刊头周范围与状态带进度数字同源', async ({ page }) => {
  const nowIso = FIXTURE_NOWS.ready;
  const nowMs = Date.parse(nowIso);
  const body = readyBody(nowIso);
  await openShell(page, body, nowIso);

  await expect(page.locator('.hoso-hero-range time').nth(0)).toHaveText('12.14');
  await expect(page.locator('.hoso-hero-range time').nth(1)).toHaveText('12.20');
  await expect(page.locator('.hoso-hero-range')).toContainText(body.meta.seasonLabel);

  const pastCount = body.items.filter((item) => item.airingAt * 1000 <= nowMs).length;
  await expect(page.locator('.hoso-board-progress')).toHaveAttribute(
    'aria-valuenow',
    String(pastCount),
  );
  await expect(page.locator('.hoso-board-progress')).toHaveAttribute(
    'aria-valuemax',
    String(body.items.length),
  );
  await expect(page.locator('.hoso-board-progress-label')).toHaveText(
    `已播 ${pastCount} / ${body.items.length} 次`,
  );
});

test('[T08-RAIL-DIGITS] 周列卡片英文缩写、MM.DD 与真实计数（含次单位）一致', async ({ page }) => {
  const body = readyBody();
  await openShell(page, body, FIXTURE_NOWS.ready);

  const days = page.locator('.hoso-rail-day');
  await expect(days).toHaveCount(7);
  await expect(page.locator('.hoso-rail-no')).toHaveCount(0);

  const ens = await days.evaluateAll((els) =>
    els.map((el) => el.querySelector('.hoso-rail-en')?.textContent ?? ''),
  );
  expect(ens).toEqual(body.meta.weekDays.map((day) => day.en));
  const dates = await days.evaluateAll((els) =>
    els.map((el) => el.querySelector('.hoso-rail-date')?.textContent ?? ''),
  );
  expect(dates).toEqual(body.meta.weekDays.map((day) => day.label));
  const counts = await days.evaluateAll((els) =>
    els.map((el) => el.querySelector('.hoso-rail-num')?.textContent ?? ''),
  );
  expect(counts).toEqual(body.meta.dayCounts.map(String));

  await expect(days.first()).toContainText(body.meta.weekDays[0].label);
  await expect(days.first().locator('.hoso-rail-num')).toHaveCSS(
    'font-variant-numeric',
    'tabular-nums',
  );
  await expect(days.first().locator('.hoso-rail-count')).toHaveCSS(
    'font-variant-numeric',
    'tabular-nums',
  );
});

test('[T08-PROGRESS] 状态带 progress 唯一进度条：计数型 aria、不补零百分比读数、4px 细条黄填充', async ({
  page,
}) => {
  const nowIso = FIXTURE_NOWS.ready;
  const body = readyBody(nowIso);
  await openShell(page, body, nowIso);

  const pastCount = body.items.filter((item) => item.airingAt * 1000 <= Date.parse(nowIso)).length;
  const total = body.meta.weekTotal;
  const percentText = `${Math.round((pastCount / total) * 100)}%`;

  const progress = page.locator('.hoso-board [role="progressbar"]');
  await expect(progress).toHaveCount(1);
  // ARIA 保持计数语义：aria-valuemin/max/now 都是次数，不是百分比
  await expect(progress).toHaveAttribute('aria-valuemin', '0');
  await expect(progress).toHaveAttribute('aria-valuemax', String(total));
  await expect(progress).toHaveAttribute('aria-valuenow', String(pastCount));
  await expect(progress).toHaveAttribute('aria-label', `本周已播 ${pastCount} / ${total} 次`);
  await expect(progress.locator('.hoso-board-progress-readout')).toHaveText(percentText);
  await expect(progress.locator('.hoso-board-progress-readout')).toHaveAttribute('aria-hidden', 'true');

  // 填充比例来自真实 ratio，细条 4px、直角、纯色填充无渐变
  const p = await progress.evaluate((el) => el.style.getPropertyValue('--p').trim());
  expect(Number(p)).toBeCloseTo(pastCount / total);
  const barMetrics = await progress.locator('i').evaluate((el) => {
    const cs = getComputedStyle(el);
    const after = getComputedStyle(el, '::after');
    return {
      height: parseFloat(cs.height),
      radius: cs.borderRadius,
      bg: cs.backgroundImage,
      barWidth: el.getBoundingClientRect().width,
      fillWidth: parseFloat(after.width),
      fillBg: after.backgroundColor,
    };
  });
  expect(barMetrics.height).toBe(4);
  expect(barMetrics.radius).toBe('0px');
  expect(barMetrics.bg).toBe('none');
  expect(barMetrics.fillBg).toBe('rgb(255, 250, 0)');
  expect(barMetrics.fillWidth / barMetrics.barWidth).toBeCloseTo(pastCount / total, 2);
});

/**
 * 字标裁切：h1 使用外扩 clip-path 的 hoso-title-drive 关键帧，终态不裁字形。
 */
test('[T08-HERO-CLIP] h1 终态 clip-path 纵向外扩，不裁字形', async ({ page }) => {
  await openShell(page, readyBody(), FIXTURE_NOWS.ready);

  const readClip = () =>
    page.locator('h1').evaluate((el) => {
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
  expect(clip.top, `h1 顶部仍被裁切：${clip.value}`).toBeLessThan(0);
  expect(clip.bottom, `h1 底部仍被裁切：${clip.value}`).toBeLessThan(0);
});

/**
 * 纵向紧凑首屏：刊头在上、横向状态带在下，状态带与刊头等宽拉满容器。
 */
test('[T08-TOP-BALANCE] 刊头与全宽状态带纵向排列、同宽且范围单行', async ({ page }) => {
  for (const width of [1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await openShell(page, readyBody(), FIXTURE_NOWS.ready);

    const boxes = await page.evaluate(() => {
      const h = document.querySelector('.hoso-hero')!.getBoundingClientRect();
      const b = document.querySelector('.hoso-board')!.getBoundingClientRect();
      const range = document.querySelector('.hoso-hero-range') as HTMLElement;
      const rangeBox = range.getBoundingClientRect();
      return {
        heroX: h.x,
        boardX: b.x,
        heroW: h.width,
        boardW: b.width,
        heroBottom: h.bottom,
        boardTop: b.top,
        rangeNoWrap: getComputedStyle(range).whiteSpace,
        rangeSingleLine: rangeBox.height <= parseFloat(getComputedStyle(range).lineHeight) + 2,
      };
    });

    expect(Math.abs(boxes.heroX - boxes.boardX), `${width}px 左边缘对齐`).toBeLessThanOrEqual(1);
    expect(Math.abs(boxes.heroW - boxes.boardW), `${width}px 状态带应与刊头等宽拉满`).toBeLessThanOrEqual(1);
    expect(boxes.boardW, `${width}px 状态带应为宽条而非 480px 侧卡`).toBeGreaterThan(1000);
    expect(boxes.boardTop, `${width}px 状态带位于刊头下方`).toBeGreaterThanOrEqual(boxes.heroBottom - 1);
    expect(boxes.rangeNoWrap).toBe('nowrap');
    expect(boxes.rangeSingleLine).toBe(true);
  }
});
