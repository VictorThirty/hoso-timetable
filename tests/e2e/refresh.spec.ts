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
 * 全部离线：/api/* 与封面图都被 page.route 拦截；后台手动刷新不弹窗，仅口令/失败详情弹窗。
 */

test.describe.configure({ timeout: 180_000 });

const READY_NOW = FIXTURE_NOWS.ready;
const FAIL_MESSAGE = '数据源暂时不可用，请稍后再试。';
const CLEAN_FAIL_MESSAGE = '数据源暂时不可用，请稍后再试';
const DATA_TIME = '12.19 19:00';
const rows = (page: Page) => page.locator('.sched-list .sched-row');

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

test('[P9] 手动失败后台进行、失败自动弹错误详情且不写全局黄旗、保留旧数据与无红色', async ({ page }) => {
  await gotoReady(page, 'ready', READY_NOW, { clock: 'paused' });
  let releaseFail!: () => void;
  const failGate = new Promise<void>((resolve) => {
    releaseFail = resolve;
  });
  const post = await mockRefresh(page, async (route) => {
    await failGate;
    await json(
      route,
      502,
      errorBody('upstream_5xx', '数据源暂时不可用，请稍后再试。已保留上次缓存'),
    );
  });

  const headerRefresh = page.locator('header').getByRole('button', { name: '更新数据' });
  const dialog = page.locator('dialog.refresh-dialog');
  await headerRefresh.click();

  // 后台 pending 阶段：不弹窗，顶栏「更新中…」busy/disabled，列表照常交互，无「上次缓存」横幅
  await expect.poll(() => post.count()).toBe(1);
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.hoso-refresh-btn')).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('.hoso-refresh-btn')).toHaveAttribute('aria-label', '更新中…');
  await expect(page.locator('.hoso-refresh-btn')).toBeDisabled();
  const rail = page.getByRole('group', { name: '按星期筛选' });
  await rail.getByRole('button', { name: '周三 12.16，13 次更新', exact: true }).click();
  await expect(rows(page)).toHaveCount(13);
  await rail.getByRole('button', { name: '周六 12.19，12 次更新，今天', exact: true }).click();
  await expect(rows(page)).toHaveCount(12);
  await expect(globalNotice(page)).toHaveCount(0);
  expect(await page.locator('body').innerText()).not.toContain('上次缓存');
  expect(await page.locator('body').innerText()).not.toContain('正在更新数据，当前显示');

  releaseFail();

  // 失败后自动弹出错误详情弹窗：黄旗 Notice 无红色、文案经清洗（无缓存措辞与句号）
  await expect(dialog.locator('.refresh-error')).toBeVisible();
  const errNotice = dialog.locator('.refresh-error-notice');
  await expect(errNotice).toHaveAttribute('data-flag', '失败');
  await expect(errNotice).toHaveText(CLEAN_FAIL_MESSAGE);
  expect(await errNotice.getAttribute('role')).toBeNull();

  // 只有 1 个「重试」和 1 个顶部关闭按钮，无「完成」或底部第二关闭
  await expect(dialog.locator('.refresh-retry-btn')).toHaveCount(1);
  await expect(dialog.getByRole('button', { name: '重试', exact: true })).toHaveCount(1);
  await expect(dialog.locator('.refresh-retry-btn')).toBeDisabled();
  await expect(dialog.locator('.refresh-retry-cooldown')).toHaveText('冷却中，还需 10 秒');
  await expect(dialog.locator('.refresh-close')).toHaveCount(1);
  await expect(dialog.locator('.refresh-close')).toHaveAttribute('aria-label', '关闭更新');
  await expect(dialog.locator('button:has-text("关闭")')).toHaveCount(1);
  await expect(dialog.locator('button')).toHaveCount(2);
  await expect(dialog.getByRole('button', { name: '完成' })).toHaveCount(0);

  // 主数据保留旧 81 条；全局黄旗不因手动刷新失败而亮起；无红色
  await expect(rows(page)).toHaveCount(12);
  await expect(page.locator('#data')).toContainText('2026.12.19 19:00');
  await expect(globalNotice(page)).toHaveCount(0);
  await expectNoRed(page);

  // 顶栏在失败结束同样进冷却（不提前伪装可用）；冷却结束后恢复可用
  await expect(page.locator('.hoso-refresh-btn')).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('.hoso-refresh-btn')).toBeDisabled();
  await expect(page.locator('.hoso-refresh-btn')).toHaveAttribute('aria-label', /^冷却 \d+s$/);

  await page.clock.runFor(10_200);
  await expect(dialog.locator('.refresh-retry-btn')).toBeEnabled();
  await expect(dialog.locator('.refresh-retry-cooldown')).toHaveCount(0);
  await dialog.locator('.refresh-close').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.hoso-refresh-btn')).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('.hoso-refresh-btn')).toBeEnabled();
  await expect(page.locator('.hoso-refresh-btn')).toHaveText(/更新数据/);
  await expect(globalNotice(page)).toHaveCount(0);
  await expectNoRed(page);
});

test('[P10] 手动后台成功：无弹窗、数据替换、toast 与 live 播报、完成脉冲一次、冷却归零不自动 POST', async ({
  page,
}) => {
  await gotoReady(page, 'ready', READY_NOW, { clock: 'paused' });
  const nextBody = makeBody('ready', '2026-12-19T19:05:00+08:00');
  nextBody.meta.generatedAt = '2026-12-19T11:05:00.000Z';
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const post = await mockRefresh(page, async (route, n) => {
    if (n === 1) await firstGate;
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

  const refreshBtn = page.locator('.hoso-refresh-btn');
  await page.locator('header').getByRole('button', { name: '更新数据' }).click();
  await expect.poll(() => post.count()).toBe(1);
  await expect(page.locator('dialog.refresh-dialog')).toHaveCount(0);
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'true');
  await expect(refreshBtn).toHaveAttribute('aria-label', '更新中…');
  await expect(refreshBtn).toBeDisabled();

  // pending 期间筛选可用；无任何优先级 6 黄旗
  await page.getByRole('group', { name: '按星期筛选' })
    .getByRole('button', { name: '周三 12.16，13 次更新', exact: true })
    .click();
  await expect(rows(page)).toHaveCount(13);
  await expect(globalNotice(page)).toHaveCount(0);

  releaseFirst();

  // 主数据替换（上次更新时间前进到 19:05）、同周保留周三 13 行、无成功弹窗
  await expect(page.locator('#data')).toContainText('2026.12.19 19:05');
  await expect(page.locator('#schedule-title')).toHaveText('周三更新');
  await expect(rows(page)).toHaveCount(13);
  await expect(globalNotice(page)).toHaveCount(0);
  await expect(page.locator('dialog.refresh-dialog')).toHaveCount(0);

  const toast = page.locator('.ef-toast');
  await expect(toast).toBeVisible();
  await expect(toast).toHaveText('排期已更新，本周 81 次');
  await expect(toast).not.toHaveAttribute('role', 'status');
  await expect(page.locator('[role="status"]')).toHaveCount(1);
  await page.clock.runFor(100);
  await expect(page.locator('.hoso-app > [role="status"]')).toHaveText('排期已更新，本周 81 次');
  await expect(page.locator('body')).not.toContainText('bangumi-data 使用本地缓存');
  await expect(page.locator('body')).not.toContainText('当季开播 122 部');

  await expect.poll(doneCount).toBe(1);
  await expect(refreshBtn).toHaveClass(/ef-done/);
  await expect(refreshBtn).toBeDisabled();
  await expect(refreshBtn).toHaveAttribute('aria-label', /^冷却 \d+s$/);

  await page.clock.runFor(600);
  await expect(refreshBtn).not.toHaveClass(/ef-done/);
  expect(await doneCount()).toBe(1);
  await expect(toast).toBeVisible();
  await page.clock.runFor(1_400);
  await expect(toast).toHaveCount(0);
  expect(await doneCount()).toBe(1);

  // 10s 冷却内按钮禁用且不可点开弹窗；冷却归零绝不自动 POST，只有再次点击才发 POST
  await page.clock.runFor(7_000);
  await expect(refreshBtn).toBeDisabled();
  await expect(refreshBtn).toHaveAttribute('aria-label', /^冷却 \d+s$/);
  await refreshBtn.click({ force: true });
  await expect(page.locator('dialog.refresh-dialog')).toHaveCount(0);
  expect(post.count()).toBe(1);

  await page.clock.runFor(1_600);
  await expect(refreshBtn).toBeEnabled();
  await expect(refreshBtn).toHaveAttribute('aria-label', '更新数据');
  await page.clock.runFor(3_000);
  expect(post.count()).toBe(1);
  await expect(page.locator('dialog.refresh-dialog')).toHaveCount(0);

  await refreshBtn.click();
  await expect.poll(() => post.count()).toBe(2);
  await expect(page.locator('dialog.refresh-dialog')).toHaveCount(0);
});

test('[P11] 首次准备 2s 轮询与 503 失败单按钮面板：重试先 GET 再 POST，失败更新黄旗并冷却', async ({
  page,
  context,
}) => {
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

  // ---------- B：202 后 503 → failed 页只有 1 个「重试」；retryInitial 先 GET 失败再 POST ----------
  const page2 = await context.newPage();
  await page2.clock.install({ time: new Date(nowIso) });
  await page2.clock.pauseAt(new Date(nowIso));
  await installOfflineRoutes(page2);
  let get2 = 0;
  let releasePost!: () => void;
  const postGate = new Promise<void>((resolve) => {
    releasePost = resolve;
  });
  await mockSchedule(page2, async (route) => {
    get2 += 1;
    if (get2 === 1) return json(route, 202, preparingBody(nowIso));
    return json(route, 503, errorBody('internal_error', '更新服务暂时不可用，请稍后再试。'));
  });
  const post2 = await mockRefresh(page2, async (route) => {
    await postGate;
    await json(route, 502, errorBody('upstream_5xx', FAIL_MESSAGE));
  });
  await page2.goto('/');
  await expect(page2.locator('.hoso-preparing')).toBeVisible();
  await page2.clock.runFor(2_000);
  const failed = page2.locator('.hoso-failed');
  await expect(failed).toBeVisible();
  await expect(failed.locator('h2')).toHaveText('暂时拿不到排期');
  await expect(failed.locator('.hoso-failed-eyebrow')).toHaveText('// UNAVAILABLE');
  const failedNotice = failed.locator('.ef-notice');
  await expect(failedNotice).toHaveAttribute('data-flag', '失败');
  await expect(failedNotice).toHaveAttribute('role', 'alert');
  await expect(failedNotice).toHaveText('更新服务暂时不可用，请稍后再试');
  await expect(failed).toContainText('上次尝试');
  await expect(failed).toContainText('2026.12.19 19:00');
  await expect(failed.locator('button')).toHaveCount(1);
  await expect(failed.locator('.hoso-failed-retry')).toHaveText('重试');
  await expect(failed.getByRole('button', { name: '重新载入' })).toHaveCount(0);
  await expect(failed.getByRole('button', { name: '重试更新' })).toHaveCount(0);
  expect(get2).toBe(2);
  expect(post2.count()).toBe(0);

  // 点击唯一重试：先串行 GET（#3，仍 503）再触发 POST（#1）
  await failed.locator('.hoso-failed-retry').click();
  await expect.poll(() => get2).toBe(3);
  await expect.poll(() => post2.count()).toBe(1);
  const retryBtn = failed.locator('.hoso-failed-retry');
  await expect(retryBtn).toHaveText('重试中…');
  await expect(retryBtn).toHaveAttribute('aria-busy', 'true');
  await expect(retryBtn).toBeDisabled();

  releasePost();
  await expect(failedNotice).toHaveText(CLEAN_FAIL_MESSAGE);
  await expect(failedNotice).not.toContainText('缓存');
  await expect(failed).toBeVisible();
  await expect(retryBtn).toHaveAttribute('aria-busy', 'false');
  await expect(retryBtn).toBeDisabled();
  await expect(failed.locator('.hoso-failed-cooldown')).toHaveText('冷却中，还需 10 秒');
  await expect(failed.locator('button')).toHaveCount(1);
  expect(post2.count()).toBe(1);

  // 冷却倒计时归零后重试恢复可用
  await page2.clock.runFor(10_200);
  await expect(retryBtn).toBeEnabled();
  await expect(failed.locator('.hoso-failed-cooldown')).toHaveCount(0);
  await page2.close();
});

test('[P11-GET-RECOVER] 失败页重试先读 GET，GET 直接 ready 时恢复页面且 0 个 POST', async ({ page }) => {
  const nowIso = READY_NOW;
  await page.clock.install({ time: new Date(nowIso) });
  await page.clock.pauseAt(new Date(nowIso));
  await installOfflineRoutes(page);
  let getCount = 0;
  await mockSchedule(page, async (route) => {
    getCount += 1;
    if (getCount === 1) {
      return json(route, 503, errorBody('internal_error', '更新服务暂时不可用，请稍后再试。'));
    }
    return json(route, 200, makeBody('ready', nowIso));
  });
  const post = await mockRefresh(page, async (route) => {
    await json(route, 200, makeBody('ready', nowIso));
  });

  await page.goto('/');
  const failed = page.locator('.hoso-failed');
  await expect(failed).toBeVisible();
  await expect(failed.locator('h2')).toHaveText('暂时拿不到排期');
  await failed.locator('.hoso-failed-retry').click();
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(rows(page)).toHaveCount(12);
  await expect(failed).toHaveCount(0);
  expect(getCount).toBe(2);
  expect(post.count()).toBe(0);
});

test('[P12] 过期+错误只一条 P3 黄旗（新文案 dataTime 格式、失败旗、role=alert、无「缓存」）', async ({
  page,
}) => {
  await gotoReady(page, 'ready', READY_NOW, {
    isStale: true,
    lastError: { code: 'upstream_5xx', message: '数据源暂时不可用，请稍后再试。已保留上次缓存' },
  });
  const notice = globalNotice(page);
  await expect(notice).toHaveCount(1);
  await expect(notice).toHaveText(
    `本周新排期更新失败：${CLEAN_FAIL_MESSAGE}，当前显示 ${DATA_TIME} 的排期`,
  );
  await expect(notice).toHaveAttribute('data-flag', '失败');
  await expect(notice).toHaveAttribute('role', 'alert');
  await expect(notice).not.toContainText('缓存');
  await expect(page.locator('.hoso-sched-col .ef-notice')).toHaveCount(1);
  const bodyText = await page.locator('body').innerText();
  expect(bodyText).not.toContain('自动刷新暂未成功');
  expect(bodyText).not.toContain('本周新排期尚未就绪');
  expect(bodyText).not.toContain('正在更新数据，当前显示的是上次缓存');

  // 旧列表可浏览；命令栏更新按钮可用且全页唯一
  await expect(rows(page)).toHaveCount(12);
  await page.getByRole('group', { name: '按星期筛选' })
    .getByRole('button', { name: '周三 12.16，13 次更新', exact: true })
    .click();
  await expect(rows(page)).toHaveCount(13);
  await expect(page.locator('#schedule-title')).toHaveText('周三更新');
  const refreshBtn = page.locator('header').getByRole('button', { name: '更新数据' });
  await expect(refreshBtn).toBeEnabled();
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('button', { name: '更新数据' })).toHaveCount(1);
  await expectNoRed(page);
});

test('[P12-P4-P5] P4 未就绪/正在载入与 P5 自动刷新失败文案及旗色/alert 语义', async ({ page, context }) => {
  // P5：!isStale && lastError → flag 注意（不打断读屏、无 role=alert），文案「自动刷新暂未成功…」
  await gotoReady(page, 'ready', READY_NOW, {
    isStale: false,
    lastError: { code: 'upstream_5xx', message: FAIL_MESSAGE },
  });
  const notice5 = globalNotice(page);
  await expect(notice5).toHaveCount(1);
  await expect(notice5).toHaveAttribute('data-flag', '注意');
  await expect(notice5).not.toHaveAttribute('role', 'alert');
  await expect(notice5).toHaveText(`自动刷新暂未成功，当前显示 ${DATA_TIME} 的排期`);
  await expect(notice5).not.toContainText('缓存');

  // P4 静态未就绪：isStale 且无 lastError、未在刷新 → flag 注意、无 role=alert
  const p4Page = await context.newPage();
  await gotoReady(p4Page, 'ready', READY_NOW, { isStale: true });
  const notice4 = globalNotice(p4Page);
  await expect(notice4).toHaveCount(1);
  await expect(notice4).toHaveAttribute('data-flag', '注意');
  expect(await notice4.getAttribute('role')).toBeNull();
  await expect(notice4).toHaveText(`本周新排期尚未就绪，当前显示 ${DATA_TIME} 的排期`);
  await expect(notice4).not.toContainText('缓存');

  // P4 正在载入：isStale 且 meta.refreshing=true（backgroundStaleRefreshing）→ 「正在载入本周新排期…」
  const p4LoadingPage = await context.newPage();
  await gotoReady(p4LoadingPage, 'ready', READY_NOW, { isStale: true, refreshing: true });
  const notice4Loading = globalNotice(p4LoadingPage);
  await expect(notice4Loading).toHaveCount(1);
  await expect(notice4Loading).toHaveAttribute('data-flag', '注意');
  await expect(notice4Loading).toHaveText(`正在载入本周新排期，当前显示 ${DATA_TIME} 的排期`);
  await expect(p4LoadingPage.locator('.hoso-refresh-btn')).toHaveAttribute('aria-busy', 'false');

  await p4Page.close();
  await p4LoadingPage.close();
});
