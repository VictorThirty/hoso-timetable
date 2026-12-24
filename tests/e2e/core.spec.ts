import { expect, test, type Page } from '@playwright/test';

import { filterSearch } from '../../shared/search.js';
import { sortItems } from '../../shared/airing.js';
import { formatWeekdayDate } from '../../shared/format.js';
import {
  FIXTURE_NOWS,
  expectNoHorizontalOverflow,
  gotoReady,
} from './helpers';

/**
 * Task 11 核心交互验收：首屏预算 / 七日轨 / 中文 IME 搜索 / 两层筛选清除。
 * 全部离线：gotoReady 拦截 /api/* 与封面图，设备时钟来自 FIXTURE_NOWS。
 */

const READY_NOW = FIXTURE_NOWS.ready;
const rows = (page: Page) => page.locator('.sched-list .sched-row');

test('[P1] 首屏预算与完整首行', async ({ page }) => {
  const { body, metrics, consoleErrors } = await gotoReady(page, 'ready', READY_NOW);
  expect(body).not.toBeNull();

  // PerformanceObserver 收到 LCP 且 ≤1500ms；CLS ≤0.05
  await expect.poll(async () => (await metrics()).lcp).not.toBeNull();
  const { lcp, cls } = await metrics();
  expect(lcp!).toBeLessThanOrEqual(1500);
  expect(cls).toBeLessThanOrEqual(0.05);

  // 不滚动时 h1、看板、七日轨、首条完整行可见
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('h1')).toHaveText('本周放送');
  await expect(page.locator('.hoso-board')).toBeVisible();
  await expect(page.locator('.hoso-rail')).toBeVisible();
  const rowBox = await rows(page).first().boundingBox();
  expect(rowBox).not.toBeNull();
  expect(rowBox!.y).toBeLessThanOrEqual(840);
  expect(rowBox!.y + rowBox!.height).toBeLessThanOrEqual(900);
  for (const selector of ['h1', '.hoso-board', '.hoso-rail']) {
    const box = await page.locator(selector).boundingBox();
    expect(box, selector).not.toBeNull();
    expect(box!.y + box!.height, selector).toBeLessThanOrEqual(900);
  }

  // 无横向溢出（Windows 经典滚动条 + scrollbar-gutter: stable 统一判定）
  await expectNoHorizontalOverflow(page);
  expect(consoleErrors).toEqual([]);
});

test('[P2] 七日轨切周三', async ({ page }) => {
  const { body } = await gotoReady(page, 'ready', READY_NOW);
  const group = page.getByRole('group', { name: '按星期筛选' });
  const wednesday = group.getByRole('button', { name: '周三 12.16，13 条更新', exact: true });
  const saturday = group.getByRole('button', { name: '周六 12.19，12 条更新，今天', exact: true });
  const scrollBefore = await page.evaluate(() => window.scrollY);

  await wednesday.click();

  await expect(wednesday).toHaveAttribute('aria-pressed', 'true');
  await expect(group.locator('button[aria-pressed="true"]')).toHaveCount(1);
  await expect(page.locator('#schedule-title')).toHaveText('周三更新');
  const count = body!.meta.dayCounts[2];
  expect(count).toBe(13);
  await expect(rows(page)).toHaveCount(count);
  for (let i = 0; i < count; i += 1) {
    await expect(rows(page).nth(i).locator('.sched-meta')).toContainText('周三');
  }
  await expect(saturday.locator('.hoso-rail-today')).toHaveText('今日');
  await expect(page.locator('.hoso-app > [role="status"]')).toHaveText(
    `已切换到周三，${count} 条更新`,
  );
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
  await expectNoHorizontalOverflow(page);
});

test('[P3] 中文 IME 搜索', async ({ page }) => {
  const { body } = await gotoReady(page, 'ready', READY_NOW);
  const input = page.locator('input[type="search"]');
  const title = page.locator('#schedule-title');
  const status = page.locator('.hoso-app > [role="status"]');
  const before = await rows(page).count();
  await expect(title).toHaveText('周六更新');

  // 原生 setter + compositionstart + input(isComposing)：组合期间只改输入框
  await page.evaluate(() => {
    const el = document.querySelector('input[type="search"]') as HTMLInputElement;
    el.focus();
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, '药屋');
    el.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        data: '药屋',
        inputType: 'insertCompositionText',
        isComposing: true,
      }),
    );
  });
  await expect(input).toHaveValue('药屋');
  await page.waitForTimeout(300);
  await expect(title).toHaveText('周六更新');
  await expect(rows(page)).toHaveCount(before);
  await expect(status).toHaveText('');

  // compositionend → ≤300ms 进入全周搜索
  const started = Date.now();
  await page.evaluate(() => {
    const el = document.querySelector('input[type="search"]') as HTMLInputElement;
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '药屋' }));
  });
  await page.waitForFunction(
    () => document.querySelector('#schedule-title')?.textContent === '搜索结果',
    null,
    { timeout: 2000, polling: 'raf' },
  );
  expect(Date.now() - started).toBeLessThanOrEqual(300);
  await expect(title).toHaveText('搜索结果');

  const hits = filterSearch(sortItems(body!.items), '药屋');
  expect(hits).toHaveLength(3);
  await expect(rows(page)).toHaveCount(hits.length);
  await expect(page.locator('.hoso-sched-eyebrow')).toContainText('// SEARCH / 当季');
  // 顺序与 filterSearch 一致，每行带星期标签
  for (let i = 0; i < hits.length; i += 1) {
    await expect(rows(page).nth(i).locator('.sched-title')).toHaveText(hits[i].title);
    await expect(rows(page).nth(i).locator('.sched-meta')).toContainText(
      formatWeekdayDate(hits[i].weekday, hits[i].date),
    );
  }
  // 中文 / 原名 / 别名三类命中各至少 1 条
  expect(hits.some((item) => item.title.includes('药屋'))).toBe(true);
  expect(hits.some((item) => item.titleNative.includes('药屋'))).toBe(true);
  expect(hits.some((item) => item.aliases.some((alias) => alias.includes('药屋')))).toBe(true);
  await expect(status).toHaveText('搜索「药屋」，全周共 3 条结果');
});

test('[P4] 搜索+类型一次清除两层', async ({ page }) => {
  await gotoReady(page, 'ready', READY_NOW);
  const input = page.locator('input[type="search"]');
  const title = page.locator('#schedule-title');
  const status = page.locator('.hoso-app > [role="status"]');
  const genres = page.getByRole('group', { name: '按类型筛选' });
  const rail = page.getByRole('group', { name: '按星期筛选' });
  const saturday = rail.getByRole('button', { name: '周六 12.19，12 条更新，今天', exact: true });

  // 有结果的搜索：'月下' 命中 3 条奇幻作品 → '奇幻' chip 可点
  await input.fill('月下');
  await expect(title).toHaveText('搜索结果');
  await expect(rows(page)).toHaveCount(3);
  await genres.getByRole('button', { name: '奇幻，3 条', exact: true }).click();
  await expect(genres.getByRole('button', { name: '奇幻，3 条', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(rows(page)).toHaveCount(3);

  // 关键词改为 0 命中：选中类型下的合并空态，只有一个按钮
  await input.fill('月下不存在的续篇');
  await expect(page.locator('.hoso-empty')).toHaveAttribute('data-empty-key', 'search-genre-empty');
  const clearBoth = page.getByRole('button', { name: '清除搜索与筛选' });
  await expect(clearBoth).toHaveCount(1);
  await expect(page.locator('.hoso-empty button')).toHaveCount(1);
  await clearBoth.click();

  // 一次操作：回到按日模式、genre='全部'、day 不变、播报含“已清除搜索与筛选”
  await expect(title).toHaveText('周六更新');
  await expect(input).toHaveValue('');
  await expect(genres.getByRole('button', { name: '全部，12 条', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(genres.locator('button[aria-pressed="true"]')).toHaveCount(1);
  await expect(saturday).toHaveAttribute('aria-pressed', 'true');
  await expect(rail.locator('button[aria-pressed="true"]')).toHaveCount(1);
  await expect(page.locator('.hoso-sched-eyebrow')).toContainText('// SAT / 2026.12.19');
  await expect(status).toHaveText('已清除搜索与筛选，回到周六，12 条更新');
  await expect(status).toContainText('已清除搜索与筛选');
  await expect(rows(page)).toHaveCount(12);

  // 另一条路径：无类型空态用“清除搜索”按钮退出
  await input.fill('不存在的作品');
  await expect(page.locator('.hoso-empty')).toHaveAttribute('data-empty-key', 'search-empty');
  const clearSearch = page.getByRole('button', { name: '清除搜索' });
  await expect(clearSearch).toHaveCount(1);
  await expect(page.locator('.hoso-empty button')).toHaveCount(1);
  await clearSearch.click();
  await expect(title).toHaveText('周六更新');
  await expect(rows(page)).toHaveCount(12);
  await expect(status).toHaveText('已清除搜索，回到周六，12 条更新');
  await expectNoHorizontalOverflow(page);
});
