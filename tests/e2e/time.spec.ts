import { expect, test, type Page } from '@playwright/test';

import { formatEpisode } from '../../shared/format.js';
import {
  FIXTURE_NOWS,
  errorBody,
  expectNoHorizontalOverflow,
  gotoReady,
  json,
  makeBody,
  mockRefresh,
  readLiveSequence,
  watchLiveRegion,
} from './helpers';

/**
 * Task 11 时间 / 跨日 / 跨周验收：今日 0 条、多场次边界、跨午夜跟随、跨周等待态。
 * 全部离线：GET /api/schedule 由 gotoReady 的 resolver 逐次返回，封面与其它 /api/* 走本地兜底。
 */

test.describe.configure({ timeout: 180_000 });

const rows = (page: Page) => page.locator('.sched-list .sched-row');

/** 把 document.visibilityState 改为指定值并派发 visibilitychange（模拟切后台/回前台）。 */
async function setVisibility(page: Page, state: 'visible' | 'hidden'): Promise<void> {
  await page.evaluate((next) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => next });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

test('[P5] 今日 0 条与下一部跳转', async ({ page }) => {
  const { body } = await gotoReady(page, 'empty-today', FIXTURE_NOWS['empty-today']);
  const nextItem = body!.items.find((item) => item.weekday === 3)!;
  expect(nextItem.time).toBe('19:30');

  const empty = page.locator('.hoso-empty');
  await expect(empty).toHaveAttribute('data-empty-key', 'today-empty-next');
  await expect(empty).toContainText('今天没有新一集播出。');
  await expect(empty).toContainText(`下一部在周三 12.16 19:30：《${nextItem.title}》。`);
  const jump = page.getByRole('button', { name: '查看周三放送' });
  await expect(jump).toHaveCount(1);
  await expect(page.locator('#schedule-title')).toHaveText('周一更新');

  // 看板/侧栏仍显示同一部的真实倒计时（周一 19:00 → 周三 19:30 = 2910 分钟）
  const minutes = Math.max(1, Math.ceil((nextItem.airingAt * 1000 - Date.parse(FIXTURE_NOWS['empty-today'])) / 60000));
  expect(minutes).toBe(2910);
  await expect(page.locator('.hoso-board .hoso-next')).toHaveAttribute(
    'aria-label',
    `下一部：${nextItem.title}，周三 12.16 19:30 第 1 话，距开播约 ${minutes} 分钟`,
  );
  await expect(page.locator('.hoso-board .countdown-block')).toBeVisible();
  await expect(page.locator('.hoso-next-card')).toHaveAttribute('aria-label', /午后茶会/);

  await jump.click();
  await expect(page.locator('#schedule-title')).toHaveText('周三更新');
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first().locator('.sched-title')).toHaveText(nextItem.title);
  await expect(page.locator('.hoso-board .hoso-next')).toContainText(nextItem.title);
  await expect(page.locator('.hoso-next-card')).toContainText('下一部');
  await expectNoHorizontalOverflow(page);
});

test('[P6] 多场次、无 duration、空话数', async ({ page }) => {
  const { body } = await gotoReady(page, 'multi-edge', FIXTURE_NOWS['multi-edge']);
  const items = body!.items;
  const rail = page.getByRole('group', { name: '按星期筛选' });
  await rail.getByRole('button', { name: /周三/, exact: false }).click();
  await expect(page.locator('#schedule-title')).toHaveText('周三更新');
  await expect(rows(page)).toHaveCount(4);

  // 同作品两条不同 airingId 都出现
  const paired = items.filter((item) => item.title === '双播试验作品');
  expect(paired).toHaveLength(2);
  expect(new Set(paired.map((item) => item.airingId)).size).toBe(2);
  const titles = await rows(page).locator('.sched-title').allTextContents();
  expect(titles.filter((text) => text === '双播试验作品')).toHaveLength(2);

  // episode:null → 集数未定；episode:0 → 第 0 话
  const nullRow = rows(page).filter({ hasText: '集数未定作品' });
  await expect(nullRow.locator('.sched-episode')).toHaveText('集数未定');
  const zeroRow = rows(page).filter({ hasText: '零话特别篇' });
  await expect(zeroRow.locator('.sched-episode')).toHaveText(formatEpisode(0));

  const firstPairedRow = rows(page).nth(0);
  await expect(firstPairedRow.locator('.sched-title')).toHaveText('双播试验作品');
  expect(paired[0].duration).toBeNull();

  // start+30min-1：仍“正在播出”；start+30min：转“已播出”（30 分钟回退）
  await page.clock.setFixedTime(new Date('2026-12-16T19:59:59+08:00'));
  await expect(firstPairedRow.locator('.ef-state')).toHaveText('正在播出', { timeout: 6000 });
  await page.clock.setFixedTime(new Date('2026-12-16T20:00:00+08:00'));
  await expect(firstPairedRow.locator('.ef-state')).toHaveText('已播出', { timeout: 6000 });
  await expectNoHorizontalOverflow(page);
});

test('[P7] 跨午夜跟随今天', async ({ page }) => {
  const nowIso = '2026-12-19T23:59:30+08:00';
  await gotoReady(page, 'ready', nowIso, { clock: 'paused' });
  await expect(page.locator('#schedule-title')).toHaveText('周六更新');
  const rail = page.getByRole('group', { name: '按星期筛选' });
  await expect(rail.getByRole('button', { name: '周六 12.19，12 条更新，今天', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // 先有搜索 + 类型两层筛选，再跨午夜
  await page.locator('input[type="search"]').fill('药屋');
  await page.getByRole('group', { name: '按类型筛选' }).getByRole('button', { name: '奇幻，1 条', exact: true }).click();
  await expect(page.getByRole('group', { name: '按类型筛选' }).locator('button[aria-pressed="true"]')).toHaveAttribute('aria-label', '奇幻，1 条');
  await watchLiveRegion(page);

  await page.clock.runFor(40_000);

  // 今日标记与 day 到周日
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rail.getByRole('button', { name: '周日 12.20，9 条更新，今天', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(rail.locator('button[aria-pressed="true"]')).toHaveCount(1);
  await expect(page.locator('.hoso-board')).toContainText('2026.12.20');
  await expect(page.locator('.hoso-board')).toContainText('周日');
  // query / submittedQuery / genre 全部清空；列表按周日更新
  await expect(page.locator('input[type="search"]')).toHaveValue('');
  await expect(page.getByRole('group', { name: '按类型筛选' }).locator('button[aria-pressed="true"]')).toHaveAttribute(
    'aria-label',
    '全部，9 条',
  );
  await expect(page.locator('.hoso-sched-eyebrow')).toContainText('// SUN / 2026.12.20');
  await expect(rows(page)).toHaveCount(9);
  const labels = await rows(page).locator('.sched-meta').allTextContents();
  expect(labels.every((text) => text.includes('周日'))).toBe(true);
  await expect(page.locator('.hoso-empty')).toHaveCount(0);

  // live 只报一次摘要，且不含每秒变化的秒数
  const sequence = await readLiveSequence(page);
  expect(sequence.length).toBeLessThanOrEqual(1);
  expect(sequence.every((text) => !/\d{2}:\d{2}:\d{2}/.test(text))).toBe(true);
  await expectNoHorizontalOverflow(page);
});

test('[P8] 跨周旧 200 等待/新周/超时/失败', async ({ page, context }) => {
  const startIso = '2026-12-20T23:59:50+08:00';
  const initial = makeBody('ready', startIso);
  const oldWeek = makeBody('ready', '2026-12-21T00:00:05+08:00', { isStale: true });
  const newWeek = makeBody('new-week', '2026-12-21T00:00:05+08:00');

  // ---------- (a) 旧周 200 ×2 → 新周 200 ----------
  const main = await gotoReady(page, 'ready', startIso, {
    clock: 'paused',
    schedule: async (route, n) => {
      if (n === 1) return json(route, 200, initial);
      if (n <= 3) return json(route, 200, oldWeek);
      return json(route, 200, newWeek);
    },
  });
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);
  expect(main.getCount()).toBe(1);
  await page.clock.runFor(15_000);
  const notice = page.locator('.hoso-sched-col .ef-notice');
  await expect(notice).toHaveText('缓存还属于上一周，正在载入本周数据…');
  // 跨周发生在 00:00:00，之后约每 2s 一次 GET，先两次都是旧周 200
  await expect.poll(() => main.getCount()).toBeGreaterThanOrEqual(2);
  for (let i = 0; i < 4; i += 1) {
    if ((await page.locator('#schedule-title').innerText()) !== '周日更新') break;
    await expect(notice).toHaveText('缓存还属于上一周，正在载入本周数据…');
    await expect(rows(page)).toHaveCount(9);
    await expect(page.locator('.hoso-board')).toContainText('2026.12.20');
    await expect(page.locator('.hoso-hero-facts')).toContainText('12.14—12.20');
    const before = main.getCount();
    await page.clock.runFor(2_000);
    await expect.poll(() => main.getCount()).toBeGreaterThan(before);
  }
  // 新周 200 到达后重置今天并退出等待
  await expect(page.locator('#schedule-title')).toHaveText('周一更新');
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator('.hoso-board')).toContainText('2026.12.21');
  await expect(page.locator('.hoso-hero-facts')).toContainText('12.21—12.27');
  await expect(notice).toHaveCount(0);

  // ---------- (b) 一直旧周 200：隐藏暂停 / 可见立即补一次 / 15s 超时 ----------
  const page2 = await context.newPage();
  const branchB = await gotoReady(page2, 'ready', startIso, {
    clock: 'paused',
    schedule: async (route, n) => json(route, 200, n === 1 ? initial : oldWeek),
  });
  await page2.clock.runFor(15_000);
  const notice2 = page2.locator('.hoso-sched-col .ef-notice');
  await expect(notice2).toHaveText('缓存还属于上一周，正在载入本周数据…');
  await setVisibility(page2, 'hidden');
  const hiddenCount = branchB.getCount();
  await page2.clock.runFor(2_000);
  expect(branchB.getCount()).toBe(hiddenCount);
  await setVisibility(page2, 'visible');
  await expect.poll(() => branchB.getCount()).toBe(hiddenCount + 1);
  // 以 2s 步长精确推进到 15s 超时边界（不再一次性跨 16s），并在边界前后各采样一次 GET 计数：
  // 边界后新增必须为 0，才能区分“15s 立即停轮询”与“17s 才停”。
  let countBeforeBoundary = branchB.getCount();
  let boundarySteps = 0;
  while (boundarySteps < 8) {
    await page2.clock.runFor(2_000);
    boundarySteps += 1;
    if ((await notice2.innerText()).includes('等待新数据超时')) break;
    countBeforeBoundary = branchB.getCount();
  }
  await expect(notice2).toHaveText('缓存还属于上一周，等待新数据超时，可点击更新数据。');
  expect(boundarySteps).toBeLessThanOrEqual(8);
  expect(branchB.getCount()).toBe(countBeforeBoundary); // 超时边界那一步不得再发出 GET
  await expect(page2.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page2)).toHaveCount(9);
  const countAtTimeout = branchB.getCount();
  await page2.clock.runFor(2_000);
  expect(branchB.getCount()).toBe(countAtTimeout);
  await page2.close();

  // ---------- (c1) 503 + lastError → 优先级 3 合并句 ----------
  const page3 = await context.newPage();
  const withError = makeBody('ready', startIso, {
    lastError: { code: 'upstream_5xx', message: '数据源暂时不可用，请稍后再试。' },
  });
  const branchC = await gotoReady(page3, 'ready', startIso, {
    clock: 'paused',
    schedule: async (route, n) => {
      if (n === 1) return json(route, 200, withError);
      return json(route, 503, errorBody('internal_error', '更新服务暂时不可用，请稍后再试。'));
    },
  });
  // 精确推进到 15s 边界并立即采样 GET 计数，再用 2s 步长验证增量为 0（不再一把跨 17s）。
  await page3.clock.runFor(15_000);
  const countAtBoundaryC = branchC.getCount();
  const notice3 = page3.locator('.hoso-sched-col .ef-notice');
  await expect(notice3).toContainText('缓存还属于上一周，且自动更新失败：数据源暂时不可用，请稍后再试。');
  await expect(notice3).toContainText('你看到的是 2026.12.19 19:00 的数据。');
  await expect(notice3).toHaveAttribute('data-flag', '失败');
  await expect(page3.locator('.hoso-sched-col .ef-notice')).toHaveCount(1);
  await expect(page3.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page3)).toHaveCount(9);
  expect(branchC.getCount()).toBe(countAtBoundaryC);
  await page3.clock.runFor(2_000);
  expect(branchC.getCount()).toBe(countAtBoundaryC); // 503 停轮询后不得再有 GET 增量
  await page3.close();

  // ---------- (c2) 网络 aborted 且无 lastError → 优先级 4 ----------
  const page4 = await context.newPage();
  const branchD = await gotoReady(page4, 'ready', startIso, {
    clock: 'paused',
    schedule: async (route, n) => {
      if (n === 1) return json(route, 200, initial);
      await route.abort('failed');
    },
  });
  // 网络错误触发的超时会先计入被 abort 的那次 GET，而 route.abort 的结算可能晚于
  // clock.runFor 返回；故等超时文案出现（catch 已完成、计数稳定）后再采样基线。
  await page4.clock.runFor(15_000);
  const notice4 = page4.locator('.hoso-sched-col .ef-notice');
  await expect(notice4).toHaveText('缓存还属于上一周，等待新数据超时，可点击更新数据。');
  await expect(page4.locator('.hoso-sched-col .ef-notice')).toHaveCount(1);
  await expect(page4.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page4)).toHaveCount(9);
  const countAtTimeoutD = branchD.getCount();
  await page4.clock.runFor(2_000);
  expect(branchD.getCount()).toBe(countAtTimeoutD); // 网络错停轮询后不得再有 GET 增量
  await page4.close();
});

test('[P8-ROLLOVER-EXIT] 超时后再跨一周：当前周 200 无论来自手动更新还是轮询都能退出冻结', async ({ page, context }) => {
  const startIso = '2026-12-20T23:59:50+08:00';
  const extraWeekIso = '2026-12-28T00:00:10+08:00';
  const timedOutText = '缓存还属于上一周，等待新数据超时，可点击更新数据。';
  const initial = makeBody('ready', startIso);
  const oldWeek = makeBody('ready', '2026-12-21T00:00:05+08:00', { isStale: true });
  // 用 new-week 夹具代表「又跨一周后的当前周」：serverNow=12-28，meta 周起始改为 12-28。
  const currentWeek = makeBody('new-week', extraWeekIso);
  currentWeek.meta.weekStartDate = '2026-12-28';
  currentWeek.meta.weekEndDate = '2027-01-03';
  currentWeek.meta.weekStart = new Date('2026-12-28T00:00:00+08:00').toISOString();
  currentWeek.meta.weekEnd = new Date('2027-01-04T00:00:00+08:00').toISOString();

  // ---------- 分支 A：timedOut + 额外跨一周 + POST 200 返回当前周 ----------
  const branchA = await gotoReady(page, 'ready', startIso, {
    clock: 'paused',
    schedule: async (route, n) => json(route, 200, n === 1 ? initial : oldWeek),
  });
  await page.clock.runFor(15_000);
  const noticeA = page.locator('.hoso-sched-col .ef-notice');
  // 跨周发生在 00:00:00（页面时钟 23:59:50 起约 10s 后），15s 超时从跨周起算；
  // 与 [P8] 一致：15s 时仍在等待，按 2s 步长推进到超时文案出现（约 25s 墙钟）。
  for (let i = 0; i < 8 && !(await noticeA.innerText()).includes('等待新数据超时'); i += 1) {
    await page.clock.runFor(2_000);
  }
  await expect(noticeA).toHaveText(timedOutText);
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);
  const countAtTimeoutA = branchA.getCount();
  await page.clock.runFor(2_000);
  expect(branchA.getCount()).toBe(countAtTimeoutA); // 超时后确实停止轮询

  // 只改系统时间（不触发定时器）模拟自然又跨一周；手动更新返回当前周，必须提交并清除 rollover。
  await page.clock.setSystemTime(new Date(extraWeekIso));
  await mockRefresh(page, async (route) => json(route, 200, currentWeek));
  await page.locator('header').getByRole('button', { name: '更新数据' }).click();
  await expect(page.locator('#schedule-title')).toHaveText('周一更新', { timeout: 8000 });
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator('.hoso-hero-facts')).toContainText('12.28—01.03');
  await expect(noticeA).toHaveCount(0);
  await expect(page.locator('dialog.refresh-dialog .refresh-success-summary')).toHaveText(
    '当季开播 122 部 / 本周 4 条更新',
  );

  // ---------- 分支 B：timedOut + 额外跨一周 + 重新进入等待后 GET 200 返回当前周 ----------
  const pageB = await context.newPage();
  let currentWeekReady = false;
  const branchB = await gotoReady(pageB, 'ready', startIso, {
    clock: 'paused',
    schedule: async (route, n) => {
      if (n === 1) return json(route, 200, initial);
      return json(route, 200, currentWeekReady ? currentWeek : oldWeek);
    },
  });
  await pageB.clock.runFor(15_000);
  const noticeB = pageB.locator('.hoso-sched-col .ef-notice');
  // 同分支 A：15s 时尚未到超时边界，按 2s 步长推进到超时文案出现。
  for (let i = 0; i < 8 && !(await noticeB.innerText()).includes('等待新数据超时'); i += 1) {
    await pageB.clock.runFor(2_000);
  }
  await expect(noticeB).toHaveText(timedOutText);
  currentWeekReady = true;
  await pageB.clock.setSystemTime(new Date(extraWeekIso));
  const countBeforeRearm = branchB.getCount();
  await pageB.clock.runFor(2_000);
  // 期望周刷新到当前周并恢复 2s 轮询，而不是永久停在 timedOut
  await expect(noticeB).toHaveText('缓存还属于上一周，正在载入本周数据…');
  await pageB.clock.runFor(2_000);
  expect(branchB.getCount()).toBeGreaterThan(countBeforeRearm);
  await expect(pageB.locator('#schedule-title')).toHaveText('周一更新');
  await expect(rows(pageB)).toHaveCount(2);
  await expect(pageB.locator('.hoso-hero-facts')).toContainText('12.28—01.03');
  await expect(noticeB).toHaveCount(0);
  await pageB.close();
});
