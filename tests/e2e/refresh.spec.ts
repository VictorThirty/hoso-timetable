import { expect, test, type Page } from '@playwright/test';

import {
  FIXTURE_NOWS,
  errorBody,
  gotoReady,
  installLcpObserver,
  installOfflineRoutes,
  json,
  makeBody,
  mockRefresh,
  mockSchedule,
  preparingBody,
} from './helpers';

/**
 * Task 11 手动更新 / 首载 / 提示优先级验收（P9–P12）。
 * 全部离线：/api/* 与封面图都被 page.route 拦截；耗时用 Node 侧定时器或 clock.runFor 控制。
 */

test.describe.configure({ timeout: 180_000 });

const READY_NOW = FIXTURE_NOWS.ready;
const FAIL_MESSAGE = '数据源暂时不可用，请稍后再试。';
const rows = (page: Page) => page.locator('.sched-list .sched-row');

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 全页计算色不得出现红主导（r 明显大于 g 与 b）。 */
async function expectNoRed(page: Page): Promise<void> {
  const offenders = await page.evaluate(() => {
    const parse = (value: string): number[] => {
      const m = /^rgba?\(([^)]+)\)$/.exec((value ?? '').trim());
      if (!m) return [0, 0, 0];
      return m[1].split(/[,/\s]+/).filter(Boolean).map(Number.parseFloat);
    };
    const isRed = (value: string) => {
      const [r, g, b] = parse(value);
      return r > 90 && r > g + 30 && r > b + 30;
    };
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const cs = getComputedStyle(el);
      if (isRed(cs.color) || isRed(cs.backgroundColor) || isRed(cs.borderTopColor)) {
        out.push(`${el.tagName}.${(el.getAttribute('class') ?? '').split(' ')[0]}`);
      }
    }
    return out;
  });
  expect(offenders).toEqual([]);
}

function globalNotice(page: Page) {
  return page.locator('.hoso-sched-col .ef-notice');
}

test('[P9] 手动失败保留旧数据', async ({ page }) => {
  await gotoReady(page, 'ready', READY_NOW);
  await mockRefresh(page, async (route) => {
    await delay(2000);
    await json(route, 502, errorBody('upstream_5xx', FAIL_MESSAGE));
  });

  const headerRefresh = page.locator('header').getByRole('button', { name: '更新数据' });
  await headerRefresh.click();
  const dialog = page.locator('dialog.refresh-dialog');
  await expect(dialog).toBeVisible();

  // 工作态：忙碌按钮 + 不确定进度条，没有假百分比
  const working = dialog.locator('.refresh-working');
  await expect(working).toBeVisible();
  const busyBtn = working.locator('.refresh-working-btn');
  await expect(busyBtn).toHaveAttribute('aria-busy', 'true');
  await expect(busyBtn).toBeDisabled();
  const progress = working.locator('.ef-progress.is-unknown');
  await expect(progress).toHaveAttribute('aria-valuetext', '进度未知');
  await expect(progress).not.toHaveAttribute('aria-valuenow', /.+/);
  expect(await working.innerText()).not.toMatch(/\d+%/);
  await expect(headerRefresh).toHaveAttribute('aria-busy', 'true');

  // 2s 后失败黄旗 + 原因 + 重试/关闭；主列表仍是旧 81 条
  await expect(dialog.locator('.refresh-error')).toBeVisible({ timeout: 8000 });
  const errNotice = dialog.locator('.refresh-error-notice');
  await expect(errNotice).toHaveAttribute('data-flag', '失败');
  await expect(errNotice).toHaveText(FAIL_MESSAGE);
  await expect(dialog.getByRole('button', { name: '重试' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '关闭', exact: true })).toBeVisible();
  await expect(rows(page)).toHaveCount(12);
  await expect(page.locator('.hoso-hero-facts')).toContainText('本周 81 条更新');

  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const notice = globalNotice(page);
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('更新失败');
  await expect(notice).toContainText(FAIL_MESSAGE);
  await expect(notice).toHaveAttribute('data-flag', '失败');
  await expectNoRed(page);
  await expect(headerRefresh).toHaveAttribute('aria-busy', 'false');
  await expect(headerRefresh).toBeEnabled();
  await expect(headerRefresh).toContainText('更新数据');
});

test('[P10] 手动成功与完成态', async ({ page }) => {
  await gotoReady(page, 'ready', READY_NOW, { clock: 'paused' });
  const nextBody = makeBody('ready', '2026-12-19T19:05:00+08:00');
  nextBody.meta.generatedAt = '2026-12-19T11:05:00.000Z';
  const post = await mockRefresh(page, async (route, n) => {
    if (n === 1) await delay(400);
    await json(route, 200, nextBody);
  });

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

  await page.locator('header').getByRole('button', { name: '更新数据' }).click();
  await expect.poll(() => post.count()).toBe(1);
  const dialog = page.locator('dialog.refresh-dialog');
  await expect(dialog.locator('.refresh-working')).toBeVisible();
  const summary = dialog.locator('.refresh-success-summary');
  await expect(summary).toHaveText('当季开播 122 部 / 本周 81 条更新', { timeout: 8000 });
  await expect(dialog.locator('.refresh-source')).toContainText('AniList');
  await expect(dialog.locator('.refresh-source')).toContainText('bangumi-data 使用本地缓存');

  // 主数据替换（上周成功时间前进）、黄旗消失
  await expect(page.locator('#data')).toContainText('2026.12.19 19:05');
  await expect(globalNotice(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(12);

  const toast = page.locator('.ef-toast');
  await expect(toast).toHaveText('数据已更新：本周 81 条更新。');
  await expect.poll(doneCount).toBe(1);
  await page.clock.runFor(700);
  await expect(page.locator('.hoso-refresh-btn')).not.toHaveClass(/ef-done/);
  expect(await doneCount()).toBe(1);
  await page.clock.runFor(2100);
  await expect(toast).toHaveCount(0);
  expect(await doneCount()).toBe(1);

  // 10s 冷却：重开显示剩余秒、按钮禁用；到 0 无口令自动发一次
  await dialog.getByRole('button', { name: '完成' }).click();
  await expect(dialog).toHaveCount(0);
  await page.locator('header').getByRole('button', { name: '更新数据' }).click();
  await expect(dialog.locator('.refresh-cooldown')).toContainText('操作太频繁，请');
  await expect(dialog.locator('.refresh-cooldown')).toContainText('秒后再试。');
  await expect(dialog.locator('.refresh-start-btn')).toBeDisabled();
  await expect(dialog.locator('.refresh-auth')).toHaveCount(0);
  expect(post.count()).toBe(1);
  await page.clock.runFor(10_500);
  await expect.poll(() => post.count()).toBe(2);
  await expect(summary).toHaveText('当季开播 122 部 / 本周 81 条更新');
  await page.clock.runFor(3_000);
  expect(post.count()).toBe(2);
});

test('[P11] 首次准备/失败', async ({ page, context }) => {
  // ---------- A：GET 202 ×2 后 200 ----------
  const nowIso = READY_NOW;
  await page.clock.install({ time: new Date(nowIso) });
  await page.clock.pauseAt(new Date(nowIso));
  await installLcpObserver(page);
  await installOfflineRoutes(page);
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const ready = makeBody('ready', nowIso);
  const get = await mockSchedule(page, async (route, n) => {
    if (n === 1) {
      await firstGate;
      return json(route, 202, preparingBody(nowIso));
    }
    if (n === 2) return json(route, 202, preparingBody('2026-12-19T19:00:02+08:00'));
    return json(route, 200, ready);
  });
  await page.goto('/');
  await expect.poll(() => get.count()).toBe(1);

  // 200ms 前无骨架；超过 200ms 才出现固定灰块且无扫光
  await page.clock.runFor(150);
  await expect(page.locator('.hoso-skeleton')).toHaveCount(0);
  await expect(page.locator('.hoso-preparing')).toHaveCount(0);
  await page.clock.runFor(80);
  const skeleton = page.locator('.hoso-skeleton');
  await expect(skeleton).toBeVisible();
  await expect(skeleton).toHaveAttribute('role', 'status');
  const blockStyle = await skeleton.locator('.ef-skeleton').first().evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, image: cs.backgroundImage, animation: cs.animationName };
  });
  expect(blockStyle.image).toBe('none');
  expect(blockStyle.animation).toBe('none');
  expect(blockStyle.bg).not.toBe('rgba(0, 0, 0, 0)');

  releaseFirst();
  const preparing = page.locator('.hoso-preparing');
  await expect(preparing).toBeVisible();
  await expect(preparing).toContainText('正在准备第一份数据');
  await expect(preparing.locator('.ef-progress.is-unknown')).toHaveAttribute('aria-valuetext', '进度未知');
  await expect(skeleton).toHaveCount(0);
  await page.clock.runFor(1_900);
  expect(get.count()).toBe(1);
  await page.clock.runFor(200);
  await expect.poll(() => get.count()).toBe(2);
  await expect(preparing).toBeVisible();
  await page.clock.runFor(2_000);
  await expect.poll(() => get.count()).toBe(3);
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('h1')).toHaveText('本周放送');
  await expect(preparing).toHaveCount(0);
  await expect(skeleton).toHaveCount(0);
  await expect(rows(page)).toHaveCount(12);

  // ---------- B：202 后 503 ----------
  const page2 = await context.newPage();
  await page2.clock.install({ time: new Date(nowIso) });
  await page2.clock.pauseAt(new Date(nowIso));
  await installOfflineRoutes(page2);
  let get2 = 0;
  await mockSchedule(page2, async (route) => {
    get2 += 1;
    if (get2 === 1) return json(route, 202, preparingBody(nowIso));
    return json(route, 503, errorBody('internal_error', '更新服务暂时不可用，请稍后再试。'));
  });
  const post2 = await mockRefresh(page2, async (route) => {
    await json(route, 502, errorBody('upstream_5xx', FAIL_MESSAGE));
  });
  await page2.goto('/');
  await expect(page2.locator('.hoso-preparing')).toBeVisible();
  await page2.clock.runFor(2_000);
  const failed = page2.locator('.hoso-failed');
  await expect(failed).toBeVisible();
  await expect(failed.locator('h2')).toHaveText('数据暂时没有到达');
  await expect(failed.locator('.ef-notice')).toHaveAttribute('data-flag', '失败');
  await expect(failed.locator('.ef-notice')).toHaveText('更新服务暂时不可用，请稍后再试。');
  await expect(failed).toContainText('上次尝试');
  await expect(failed).toContainText('2026.12.19 19:00');
  await expect(failed.getByRole('button', { name: '重试更新' })).toBeVisible();
  await expect(failed.getByRole('button', { name: '重新载入' })).toBeVisible();
  expect(await failed.innerText()).not.toBe('');

  // 重试失败：黄旗原因更新、进入冷却并禁用重试，显示剩余秒倒计时
  await failed.getByRole('button', { name: '重试更新' }).click();
  await expect.poll(() => post2.count()).toBe(1);
  await expect(failed.locator('.ef-notice')).toHaveText(FAIL_MESSAGE);
  await expect(failed.locator('.hoso-failed-retry')).toBeDisabled();
  await expect(failed.locator('.hoso-failed-cooldown')).toContainText('冷却中，还需');
  await expect(failed.locator('.hoso-failed-cooldown')).toContainText('秒');
  await page2.close();
});

test('[P12] 过期+错误只一条黄旗', async ({ page }) => {
  await gotoReady(page, 'ready', READY_NOW, {
    isStale: true,
    lastError: { code: 'upstream_5xx', message: FAIL_MESSAGE },
  });
  const notice = globalNotice(page);
  await expect(notice).toHaveCount(1);
  await expect(notice).toHaveText(
    '缓存还属于上一周，且自动更新失败：数据源暂时不可用，请稍后再试。你看到的是 2026.12.19 19:00 的数据。',
  );
  await expect(page.locator('.hoso-sched-col .ef-notice')).toHaveCount(1);
  const bodyText = await page.locator('body').innerText();
  expect(bodyText).not.toContain('每天 04:00 的自动更新失败：'); // 优先级 5
  expect(bodyText).not.toContain('缓存还属于上一周，可点击更新数据。'); // 优先级 4 静态文案

  // 旧列表可浏览；命令栏更新按钮可用
  await expect(rows(page)).toHaveCount(12);
  await page.getByRole('group', { name: '按星期筛选' })
    .getByRole('button', { name: '周三 12.16，13 条更新', exact: true })
    .click();
  await expect(rows(page)).toHaveCount(13);
  await expect(page.locator('#schedule-title')).toHaveText('周三更新');
  const refreshBtn = page.locator('header').getByRole('button', { name: '更新数据' });
  await expect(refreshBtn).toBeEnabled();
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('button', { name: '更新数据' })).toHaveCount(1);
  await expectNoRed(page);
});
