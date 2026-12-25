import { test, expect, type Page } from '@playwright/test';

import {
  FIXTURE_NOWS,
  makeRuntimeBody as makeRuntimeBodyRaw,
  makeScheduleDoc as makeScheduleDocRaw,
} from '../../test/fixtures/schedule-fixtures.js';
import {
  buildNextQueue,
  buildNextUpView,
  getAiringStatus,
  sortItems,
} from '../../shared/airing.js';
import {
  formatDateTimeDot,
  formatEpisode,
  formatGenreList,
  formatScore,
  formatWeekdayDate,
} from '../../shared/format.js';
import { countGenres, filterSearch } from '../../shared/search.js';
import { secondsToBeijingSlot } from '../../shared/time.js';
import type { CatalogItem, ScheduleItem, ScheduleResponse } from '../../src/types';
import { TINY_PNG, mockFollowsApi, waitForLayout } from './helpers';

// 夹具 JS 工厂的 nowIso 默认参数会被 TS 推断为单一字面量；E2E 需要任意 nowIso，故收窄为显式签名。
/* eslint-disable @typescript-eslint/no-explicit-any */
const makeScheduleDoc = makeScheduleDocRaw as (options?: { name?: string }) => any;
const makeRuntimeBody = makeRuntimeBodyRaw as (
  doc: any,
  options?: { nowIso?: string },
) => ScheduleResponse;

/**
 * Task 9 列表 / 搜索 IME / 类型筛选 / 侧栏与页脚 E2E（全部离线：page.route 拦截 /api/schedule 与封面图）。
 * - [T09-LIST] 今日行精简字段与单行标题省略、meta 纯文本 join、独立追番按钮、无封面/破图、375/768 断点
 * - [T09-IME] 组合输入期间不筛选，compositionend 150ms 后出全周结果且 meta 带星期；清除/切日取消去抖
 * - [T09-GENRE] 固定全周候选、更多/收起、选中项置顶、0 计数禁用、再次点击取消；切日保留 genre；移动档 5
 * - [T09-SIDEBAR] 接下来队列最多 5 条跳过状态带主项、全页唯一黄倒计时、更新记录两行、窄屏追番面板唯一
 * - [T09-FOOTER] 页脚两列来源/署名与底部法律声明、外链安全属性
 */

// 本机 Edge 在 page.clock.setFixedTime 下关闭浏览器上下文可能较慢，放宽单例超时避免误判。
test.describe.configure({ timeout: 120_000 });

const API_PATTERN = '**/api/schedule';
const COVER_PATTERN = /^https:\/\/s4\.anilist\.co\//;

interface OpenOptions {
  /** 该封面 URL 返回失败，用于验证破图 → 占位（不裂图）。 */
  brokenCoverUrl?: string;
}

/** 固定浏览器时钟（Date.now 恒为该时刻，setTimeout 仍按真实时间运行），拦截 API 与封面并打开页面。 */
async function openWith(
  page: Page,
  body: unknown,
  nowIso: string,
  options: OpenOptions = {},
): Promise<void> {
  await page.unroute(API_PATTERN).catch(() => undefined);
  await page.unroute(COVER_PATTERN).catch(() => undefined);
  await page.route('**/api/presence**', (route) => route.fulfill({ status: 204, body: '' }));
  await mockFollowsApi(page);
  await page.clock.setFixedTime(new Date(nowIso));
  await page.route(COVER_PATTERN, async (route) => {
    if (options.brokenCoverUrl && route.request().url() === options.brokenCoverUrl) {
      await route.abort('failed');
      return;
    }
    await route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG });
  });
  await page.route(API_PATTERN, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('h1')).toHaveText('本周放送');
  await waitForLayout(page);
}

function readyBody(nowIso: string = FIXTURE_NOWS.ready): ScheduleResponse {
  return makeRuntimeBody(makeScheduleDoc({ name: 'ready' }), { nowIso });
}

const rowsLocator = (page: Page) => page.locator('#schedule > .sched-list .sched-row');

function expectedMetaText(item: ScheduleItem, searchMode = false): string {
  const scoreText = item.averageScore !== null ? formatScore(item.averageScore) : '';
  return [
    ...(searchMode ? [formatWeekdayDate(item.weekday, item.date)] : []),
    formatGenreList(item.genres, 2),
    scoreText,
  ]
    .filter((part) => part !== '')
    .join(' / ');
}

/**
 * 无横向滚动：文档滚动宽度不超过视口，且 main/footer/header 内可见元素都不越出视口左右边界。
 */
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

test('[T09-LIST] 今日行精简字段、单行标题省略、无封面/破图、独立追番按钮与断点布局', async ({ page }) => {
  const nowIso = FIXTURE_NOWS.ready;
  const nowMs = Date.parse(nowIso);
  const body = readyBody(nowIso);
  const satItems = sortItems(body.items).filter((item) => item.weekday === 6);
  expect(satItems.length).toBeGreaterThanOrEqual(12);
  const longItem = satItems[0];
  expect(longItem.cover).toBeNull();
  expect(longItem.averageScore).toBeNull();
  expect(longItem.title.length).toBeGreaterThan(60);
  const brokenItem = satItems[1];
  expect(brokenItem.cover).not.toBeNull();

  await openWith(page, body, nowIso, { brokenCoverUrl: brokenItem.cover! });

  // 列表区标题、眉标、次数计数与表头同时存在；副标题已删除
  const title = page.locator('#schedule-title');
  await expect(title).toHaveText('周六更新');
  await expect(page.locator('.hoso-sched-eyebrow')).toHaveText('// SAT 12.19');
  await expect(page.locator('.hoso-sched-count')).toHaveText(`${satItems.length} 次`);
  await expect(page.locator('.hoso-sched-sub')).toHaveCount(0);
  const cols = page.locator('#schedule > .sched-cols');
  await expect(cols).toBeVisible();
  await expect(cols).toContainText('时间 / 话数');
  await expect(cols).toContainText('作品');
  await expect(cols).toContainText('状态');
  await expect(page.locator('ul.sched-list')).toBeVisible();

  const rows = rowsLocator(page);
  await expect(rows).toHaveCount(satItems.length);

  // 首屏（1440×900）：首条放送行完整可见
  const firstBox = await rows.first().boundingBox();
  expect(firstBox).not.toBeNull();
  expect(firstBox!.y).toBeGreaterThan(0);
  expect(firstBox!.y + firstBox!.height).toBeLessThanOrEqual(900);

  for (let i = 0; i < satItems.length; i += 1) {
    const item = satItems[i];
    const row = rows.nth(i);

    // aria-labelledby = 中文标题 + .sched-time（时间/话数）；不含倒计时秒数
    const labelledBy = await row.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    const labelIds = labelledBy!.split(/\s+/).filter(Boolean);
    expect(labelIds).toHaveLength(2);
    await expect(row.locator('.sched-title')).toHaveAttribute('id', labelIds[0]);
    await expect(row.locator('.sched-time')).toHaveAttribute('id', labelIds[1]);
    const nameParts: string[] = [];
    for (const id of labelIds) {
      nameParts.push(((await page.locator(`[id="${id}"]`).innerText()) ?? '').trim());
    }
    const accessibleName = nameParts.join(' ');
    expect(accessibleName).toContain(item.title);
    expect(accessibleName).toContain(item.time);
    expect(accessibleName).toContain(formatEpisode(item.episode));
    expect(accessibleName).not.toMatch(/\d{2}:\d{2}:\d{2}/);
    expect(accessibleName).not.toContain('距开播');

    // aria-describedby = 粗粒度状态句（不含秒）
    const describedBy = await row.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const statusText = ((await page.locator(`[id="${describedBy}"]`).innerText()) ?? '').trim();
    expect(statusText).toBe(getAiringStatus(item, nowMs).ariaText);
    expect(statusText).not.toMatch(/\d{2}:\d{2}:\d{2}/);

    // 行内字段：.sched-meta 为 [类型最多2个, 评分] 以 ' / ' join 的纯文本，不含周X日期/竖线/暂无评分
    await expect(row.locator('.sched-time time')).toHaveText(item.time);
    await expect(row.locator('.sched-time time')).toHaveAttribute('datetime', new Date(item.airingAt * 1000).toISOString());
    await expect(row.locator('.sched-episode')).toHaveText(formatEpisode(item.episode));
    await expect(row.locator('.sched-title')).toHaveText(item.title);
    await expect(row.locator('.sched-title')).toHaveAttribute('title', item.title);

    if (item.titleNative && item.titleNative !== item.title) {
      await expect(row.locator('.sched-native')).toHaveText(item.titleNative);
      await expect(row.locator('.sched-native')).toHaveAttribute('lang', 'ja');
    } else {
      await expect(row.locator('.sched-native')).toHaveCount(0);
    }

    const meta = row.locator('.sched-meta');
    await expect(meta).toHaveText(expectedMetaText(item));
    await expect(meta).not.toContainText(formatWeekdayDate(item.weekday, item.date));
    await expect(meta).not.toContainText('│');
    await expect(meta).not.toContainText('暂无评分');

    // 详情按钮内不嵌套任何按钮/链接/输入；追番按钮是并列兄弟节点
    await expect(row.locator('button, a, input')).toHaveCount(0);
    const followBtn = row.locator('xpath=..').locator('button.sched-follow-btn');
    await expect(followBtn).toHaveCount(1);
    await expect(followBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(followBtn).toHaveAttribute('aria-label', `追番：${item.title}`);
    expect(await followBtn.textContent()).toBe('追番');
    expect((await followBtn.boundingBox())!.width).toBeCloseTo(84, 0);

    // 行高与最小高度
    const box = await row.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(84 - 0.5);
  }

  // 长标题：完整文本在 title 属性与 aria-labelledby 中，单行 nowrap 省略，无「暂无评分」
  const longRow = rows.nth(0);
  await expect(longRow.locator('.sched-title')).toHaveAttribute('title', longItem.title);
  const longTitleId = (await longRow.getAttribute('aria-labelledby'))!.split(/\s+/)[0];
  await expect(page.locator(`[id="${longTitleId}"]`)).toHaveText(longItem.title);
  await expect(longRow.locator('.sched-meta')).not.toContainText('暂无评分');
  const longTitleStyle = await longRow.locator('.sched-title').evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      whiteSpace: cs.whiteSpace,
      textOverflow: cs.textOverflow,
      overflow: cs.overflow,
      overflowWrap: cs.overflowWrap,
      lineHeight: parseFloat(cs.lineHeight),
      height: el.getBoundingClientRect().height,
      truncated: el.scrollWidth > el.clientWidth,
    };
  });
  expect(longTitleStyle.whiteSpace).toBe('nowrap');
  expect(longTitleStyle.textOverflow).toBe('ellipsis');
  expect(longTitleStyle.overflow).toBe('hidden');
  expect(longTitleStyle.overflowWrap).toBe('normal');
  expect(longTitleStyle.lineHeight).toBeCloseTo(1.4 * 18, 0);
  expect(longTitleStyle.height).toBeLessThanOrEqual(longTitleStyle.lineHeight + 2);
  expect(longTitleStyle.truncated).toBe(true);

  // 无封面（空值）：斜线纹占位 + “//”，没有会裂图的 img
  const emptyCover = longRow.locator('.hoso-cover-empty');
  await expect(emptyCover).toHaveCount(1);
  await expect(emptyCover).toContainText('//');
  await expect(longRow.locator('img')).toHaveCount(0);
  const emptyCoverBg = await emptyCover.evaluate((el) => getComputedStyle(el).backgroundImage);
  expect(emptyCoverBg).toContain('repeating-linear-gradient');

  // 破图（onError）：同样落到占位，不留裂图
  const brokenRow = rows.nth(1);
  await brokenRow.scrollIntoViewIfNeeded();
  await expect(brokenRow.locator('.hoso-cover-empty')).toHaveCount(1);
  await expect(brokenRow.locator('img')).toHaveCount(0);

  // 正常封面：44×62、懒加载、异步解码、装饰性 alt=""，分数按十分制 1 位小数显示
  const coveredRow = rows.nth(2);
  await coveredRow.scrollIntoViewIfNeeded();
  const coverImg = coveredRow.locator('img.hoso-cover');
  await expect(coverImg).toHaveCount(1);
  await expect(coverImg).toHaveAttribute('width', '44');
  await expect(coverImg).toHaveAttribute('height', '62');
  await expect(coverImg).toHaveAttribute('loading', 'lazy');
  await expect(coverImg).toHaveAttribute('decoding', 'async');
  await expect(coverImg).toHaveAttribute('alt', '');
  await expect(coverImg).not.toHaveAttribute('fetchpriority', 'high');
  await expect.poll(() => coverImg.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const coverBox = await coverImg.boundingBox();
  expect(coverBox!.width).toBe(44);
  expect(coverBox!.height).toBe(62);
  if (satItems[2].averageScore !== null) {
    await expect(coveredRow.locator('.sched-meta')).toContainText(formatScore(satItems[2].averageScore));
  }

  // 独立追番按钮可点击切换且不会误开详情弹窗
  const followTarget = satItems[3];
  const followBtn = rows.nth(3).locator('xpath=..').locator('button.sched-follow-btn');
  await followBtn.click();
  await expect(followBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(followBtn).toHaveAttribute('aria-label', `取消追番：${followTarget.title}`);
  expect(await followBtn.textContent()).toBe('已追');
  await expect(page.locator('dialog.detail-dialog')).toHaveCount(0);
  await followBtn.click();
  await expect(followBtn).toHaveAttribute('aria-pressed', 'false');

  // 无横向滚动（1440）
  await expectNoHorizontalOverflow(page);

  // 切到周三（首条有封面）：首行封面 fetchpriority=high，其余行没有
  await page.evaluate(() => window.scrollTo(0, 0));
  const rail = page.getByRole('group', { name: '按星期筛选' });
  await rail.getByRole('button', { name: '周三 12.16，13 次更新', exact: true }).click();
  await expect(rows).toHaveCount(13);
  await expect(title).toHaveText('周三更新');
  await expect(page.locator('.hoso-sched-eyebrow')).toHaveText('// WED 12.16');
  await expect(page.locator('.hoso-sched-count')).toHaveText('13 次');
  await expect(page.locator('.hoso-app > [role="status"]')).toHaveText('已切换到周三，13 次更新');
  const firstWedImg = rows.nth(0).locator('img.hoso-cover');
  await expect(firstWedImg).toHaveCount(1);
  await expect(firstWedImg).toHaveAttribute('fetchpriority', 'high');
  await rows.nth(1).scrollIntoViewIfNeeded();
  const secondWedImg = rows.nth(1).locator('img.hoso-cover');
  await expect(secondWedImg).toHaveCount(1);
  await expect(secondWedImg).not.toHaveAttribute('fetchpriority', 'high');

  // 375×812：无横向滚动、两行网格、封面 36×50、标题 1rem、追番按钮 73.6px、搜索框 ≥16、chip 44 高
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoHorizontalOverflow(page);
  const mobileInner = await rows.nth(0).locator('.sched-row-inner').evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      areas: cs.gridTemplateAreas,
      cols: cs.gridTemplateColumns.split(' ').length,
    };
  });
  expect(mobileInner.areas).toContain('time cover body');
  expect(mobileInner.areas).toContain('time side side');
  expect(mobileInner.cols).toBe(3);
  const mobileCoverBox = await rows.nth(0).locator('.sched-cover').boundingBox();
  expect(mobileCoverBox!.width).toBeCloseTo(36, 0);
  expect(mobileCoverBox!.height).toBeCloseTo(50, 0);
  const mobileTitleFont = await rows.nth(0).locator('.sched-title').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(mobileTitleFont).toBeCloseTo(16, 1);
  const mobileFollowBtn = rows.nth(0).locator('xpath=..').locator('button.sched-follow-btn');
  expect((await mobileFollowBtn.boundingBox())!.width).toBeCloseTo(73.6, 1);
  const mobileSearchFont = await page
    .locator('input[type="search"]')
    .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(mobileSearchFont).toBeGreaterThanOrEqual(16);
  const mobileSearchBox = await page.locator('.ef-search').boundingBox();
  expect(mobileSearchBox!.width).toBeGreaterThan(280);
  const mobileChip = page.getByRole('group', { name: '按类型筛选' }).locator('button.hoso-genre').first();
  expect(Math.round((await mobileChip.boundingBox())!.height)).toBe(44);
  expect(await page.getByRole('group', { name: '按类型筛选' }).locator('button.hoso-genre').count()).toBe(6);
  // 行不超出视口
  const mobileRowBox = await rows.nth(0).boundingBox();
  expect(mobileRowBox!.x).toBeGreaterThanOrEqual(0);
  expect(mobileRowBox!.x + mobileRowBox!.width).toBeLessThanOrEqual(375);

  // 768×1024：仍是桌面四列行（不落入手机两行布局），无横向滚动
  await page.setViewportSize({ width: 768, height: 1024 });
  await expectNoHorizontalOverflow(page);
  const tabletLayout = await rows.nth(0).locator('.sched-row-inner').evaluate((el) => {
    const cs = getComputedStyle(el);
    return { areas: cs.gridTemplateAreas, cols: cs.gridTemplateColumns.split(' ').length };
  });
  expect(tabletLayout.cols).toBe(4);
  expect(tabletLayout.areas).toContain('time cover body side');
});

test('[T09-IME] 组合输入期间不筛选，compositionend 150ms 后出全周结果且每行 meta 有星期', async ({ page }) => {
  const body = readyBody();
  const satItems = sortItems(body.items).filter((item) => item.weekday === 6);
  await openWith(page, body, FIXTURE_NOWS.ready);

  const rows = rowsLocator(page);
  const title = page.locator('#schedule-title');
  const status = page.locator('.hoso-app > [role="status"]');
  const input = page.locator('input[type="search"]');
  await expect(rows).toHaveCount(satItems.length);
  await expect(title).toHaveText('周六更新');

  // 搜索框属性与初始状态
  const searchbox = page.getByRole('searchbox', { name: '搜索番名、原名或别名' });
  await expect(searchbox).toHaveCount(1);
  await expect(input).toHaveAttribute('placeholder', '搜索番名、原名或别名');
  await expect(input).toHaveAttribute('inputmode', 'search');
  await expect(input).toHaveAttribute('autocomplete', 'off');
  await expect(input).toHaveAttribute('spellcheck', 'false');
  const inputFont = await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(inputFont).toBeGreaterThanOrEqual(16);
  await expect(page.getByRole('button', { name: '清除' })).toHaveCount(0);
  await expect(status).toHaveText('');
  await expect(page.locator('[role="status"]')).toHaveCount(1);

  // IME 组合中：值进入输入框但列表、标题、播报都不变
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
  await page.waitForTimeout(320);
  await expect(title).toHaveText('周六更新');
  await expect(rows).toHaveCount(satItems.length);
  await expect(page.locator('.hoso-sched-eyebrow')).toHaveText('// SAT 12.19');
  await expect(status).toHaveText('');

  // compositionend：150ms 去抖后进入全周搜索
  const startedAt = Date.now();
  await page.evaluate(() => {
    const el = document.querySelector('input[type="search"]') as HTMLInputElement;
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '药屋' }));
  });
  await expect(title).toHaveText('搜索结果', { timeout: 2000 });
  const elapsed = Date.now() - startedAt;
  expect(elapsed).toBeGreaterThanOrEqual(120);
  expect(elapsed).toBeLessThanOrEqual(800);

  const hits = filterSearch(sortItems(body.items), '药屋');
  expect(hits).toHaveLength(3);
  await expect(rows).toHaveCount(hits.length);
  await expect(page.locator('.hoso-sched-eyebrow')).toHaveText('// SEARCH');
  await expect(page.locator('.hoso-sched-sub')).toHaveCount(0);
  await expect(page.locator('.hoso-sched-count')).toHaveText('本周 3 / 其他 0');
  await expect(status).toHaveText('搜索「药屋」，全周共 3 条结果');

  // 命中中文标题 / 原名 / 别名各至少 1 条，且每行 meta 开头带「周X MM.DD」
  expect(hits.some((item) => item.title.includes('药屋'))).toBe(true);
  expect(hits.some((item) => item.titleNative.includes('药屋'))).toBe(true);
  expect(hits.some((item) => item.aliases.some((alias) => alias.includes('药屋')))).toBe(true);
  expect(new Set(hits.map((item) => item.title)).size).toBe(hits.length);
  const weekdayLabels: string[] = [];
  for (let i = 0; i < hits.length; i += 1) {
    const item = hits[i];
    const row = rows.nth(i);
    const label = formatWeekdayDate(item.weekday, item.date);
    weekdayLabels.push(label);
    await expect(row.locator('.sched-meta')).toHaveText(expectedMetaText(item, true));
    await expect(row.locator('.sched-title')).toHaveText(item.title);
    await expect(row.locator('.sched-time time')).toHaveText(item.time);
  }
  expect(weekdayLabels).toEqual(['周一 12.14', '周二 12.15', '周四 12.17']);

  // 清除按钮：非空时出现，44px 高；点击清空、回到按日模式、焦点回输入框
  const clear = page.getByRole('button', { name: '清除' });
  await expect(clear).toBeVisible();
  expect((await clear.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await clear.click();
  await expect(title).toHaveText('周六更新');
  await expect(rows).toHaveCount(satItems.length);
  await expect(input).toHaveValue('');
  await expect(clear).toHaveCount(0);
  await expect(status).toHaveText('已清除搜索，回到周六，12 次更新');
  await expect(input).toBeFocused();

  // 普通输入同样 150ms 去抖；清空（trim 为空）立即退出搜索且不留下挂起定时器
  await input.fill('药屋');
  await expect(input).toHaveValue('药屋');
  await expect(title).toHaveText('搜索结果');
  await expect(rows).toHaveCount(3);
  await expect(status).toHaveText('搜索「药屋」，全周共 3 条结果');
  await input.fill('');
  await expect(title).toHaveText('周六更新');
  await page.waitForTimeout(300);
  await expect(title).toHaveText('周六更新');
  await expect(rows).toHaveCount(satItems.length);
  await expect(status).toHaveText('已清除搜索，回到周六，12 次更新');

  // 去抖期间切日：selectDay 清空搜索后，挂起定时器必须被取消，不能稍后把页面拉回搜索模式
  await input.fill('药屋');
  await page
    .getByRole('group', { name: '按星期筛选' })
    .getByRole('button', { name: '周三 12.16，13 次更新', exact: true })
    .click();
  await page.waitForTimeout(350);
  await expect(title).toHaveText('周三更新');
  await expect(rows).toHaveCount(13);
  await expect(input).toHaveValue('');
  await expect(status).toHaveText('已切换到周三，13 次更新');
});

test('[T09-GENRE] 固定全周候选、更多/收起、选中置顶、取消播报与切日保留 genre', async ({ page }) => {
  const body = readyBody();
  const all = sortItems(body.items);
  const satItems = all.filter((item) => item.weekday === 6);
  const candidates = countGenres(all);
  expect(candidates.length).toBeGreaterThan(7);
  const satCounts = new Map<string, number>();
  for (const candidate of candidates) {
    satCounts.set(
      candidate.label,
      satItems.filter((item) => item.genres.includes(candidate.label)).length,
    );
  }
  const allLabel = `全部，${satItems.length} 条`;
  const chipLabel = (label: string, count: number) => `${label}，${count} 条`;

  await openWith(page, body, FIXTURE_NOWS.ready);

  const group = page.getByRole('group', { name: '按类型筛选' });
  await expect(group).toBeVisible();
  const chips = group.locator('button.hoso-genre');
  const more = group.locator('button.hoso-genre-more');
  const rows = rowsLocator(page);
  const title = page.locator('#schedule-title');
  const status = page.locator('.hoso-app > [role="status"]');

  // 收起（桌面 7 个 + 全部）：全部在前，随后按全周频次排序的前 7 个
  await expect(chips).toHaveCount(8);
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more).toHaveText(`更多 +${candidates.length - 7}`);
  await expect(group.getByRole('button', { name: allLabel, exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(group.getByRole('button', { name: allLabel, exact: true })).toHaveCount(1);
  const first7 = candidates.slice(0, 7);
  for (const candidate of first7) {
    const count = satCounts.get(candidate.label) ?? 0;
    const chip = group.getByRole('button', { name: chipLabel(candidate.label, count), exact: true });
    await expect(chip).toHaveCount(1);
    await expect(chip).toHaveAttribute('aria-pressed', 'false');
    if (count === 0) await expect(chip).toBeDisabled();
    else await expect(chip).toBeEnabled();
  }
  expect(first7[4].label).toBe('动作');
  expect(satCounts.get('动作')).toBe(0);
  const zeroChip = group.getByRole('button', { name: '动作，0 条', exact: true });
  await expect(zeroChip).toBeDisabled();
  expect((await zeroChip.boundingBox())!.width).toBeGreaterThan(20);
  expect(Math.round((await chips.first().boundingBox())!.height)).toBe(36);

  // 更多：展开全部候选，按钮变“收起”
  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(more).toHaveText('收起');
  await expect(chips).toHaveCount(candidates.length + 1);
  for (const candidate of candidates) {
    const count = satCounts.get(candidate.label) ?? 0;
    const chip = group.getByRole('button', { name: chipLabel(candidate.label, count), exact: true });
    await expect(chip).toHaveCount(1);
    if (count === 0) await expect(chip).toBeDisabled();
    else await expect(chip).toBeEnabled();
  }
  expect(satCounts.get('机甲')).toBe(1);
  const mecha = group.getByRole('button', { name: '机甲，1 条', exact: true });
  await expect(mecha).toBeEnabled();

  // 选中“机甲”：结果收窄，chip 计数仍按 baseScope，次数计数与 live 用「次」
  await mecha.click();
  await expect(mecha).toHaveAttribute('aria-pressed', 'true');
  await expect(group.getByRole('button', { name: allLabel, exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect(rows).toHaveCount(1);
  await expect(title).toHaveText('周六更新');
  await expect(page.locator('.hoso-sched-count')).toHaveText('1 次');
  await expect(status).toHaveText('已筛选「机甲」，周六 1 次更新');
  await expect(rows.first().locator('.sched-meta')).toContainText('机甲');

  // 收起：选中项保留并紧随“全部”，其余恢复前 7
  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more).toHaveText(`更多 +${candidates.length - 8}`);
  const expectedOrder = ['全部', '机甲', ...candidates.map((c) => c.label).filter((label) => label !== '机甲').slice(0, 7)];
  const expectedLabels = expectedOrder.map((label) =>
    label === '全部' ? allLabel : chipLabel(label, satCounts.get(label)!),
  );
  const labelsAfterCollapse = await chips.evaluateAll((els) =>
    els.map((el) => el.getAttribute('aria-label')),
  );
  expect(labelsAfterCollapse).toEqual(expectedLabels);
  await expect(chips.nth(1)).toHaveAttribute('aria-label', '机甲，1 条');
  await expect(chips.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveCount(1);

  // 再次点击已选中的“机甲”：取消类型筛选，回到周六 12 次
  await chips.nth(1).click();
  await expect(title).toHaveText('周六更新');
  await expect(rows).toHaveCount(satItems.length);
  await expect(page.locator('.hoso-sched-count')).toHaveText(`${satItems.length} 次`);
  await expect(group.getByRole('button', { name: allLabel, exact: true })).toHaveAttribute('aria-pressed', 'true');
  const labelsAfterReset = await chips.evaluateAll((els) =>
    els.map((el) => el.getAttribute('aria-label')),
  );
  expect(labelsAfterReset[0]).toBe(allLabel);
  expect(labelsAfterReset[1]).toBe(chipLabel('喜剧', satCounts.get('喜剧')!));
  expect(labelsAfterReset.some((label) => label?.startsWith('机甲'))).toBe(false);
  await expect(more).toHaveText(`更多 +${candidates.length - 7}`);
  await expect(status).toHaveText(`已取消类型筛选，周六共 ${satItems.length} 次更新`);

  // 搜索模式 + 已选类型：全周候选集固定，选中项计数为 0 仍可点击取消；0 计数未选中 chip 禁用
  await more.click();
  await group.getByRole('button', { name: '机甲，1 条', exact: true }).click();
  await expect(rows).toHaveCount(1);
  const input = page.locator('input[type="search"]');
  await input.fill('药屋');
  await expect(title).toHaveText('搜索结果');
  await expect(page.locator('.hoso-sched-eyebrow')).toHaveText('// SEARCH');
  await expect(page.locator('.hoso-sched-count')).toHaveText('本周 0 / 其他 0');
  await expect(status).toHaveText('搜索「药屋」，已筛选「机甲」，0 条结果');
  await expect(page.locator('#schedule > .sched-list')).toHaveCount(0);
  await expect(page.locator('#schedule > .sched-cols')).toHaveCount(0);
  const mechaZero = group.getByRole('button', { name: '机甲，0 条', exact: true });
  await expect(mechaZero).toHaveAttribute('aria-pressed', 'true');
  await expect(mechaZero).toBeEnabled();
  await expect(group.getByRole('button', { name: '喜剧，0 条', exact: true })).toBeDisabled();
  await expect(group.getByRole('button', { name: '悬疑，3 条', exact: true })).toBeEnabled();

  // 点击已选中的 0 计数 chip：取消类型筛选，搜索保留（播报中间带「共」字）
  await mechaZero.click();
  await expect(page.locator('.hoso-sched-count')).toHaveText('本周 3 / 其他 0');
  await expect(rows).toHaveCount(3);
  await expect(page.locator('.hoso-sched-eyebrow')).toHaveText('// SEARCH');
  await expect(status).toHaveText('已取消类型筛选，搜索「药屋」共 3 次更新');

  // selectDay 行为：退出搜索但保留 genre，live 播报「已切换到周X，已筛选「genre」，N 次更新」
  await group.getByRole('button', { name: '悬疑，3 条', exact: true }).click();
  await expect(status).toHaveText('已筛选「悬疑」，搜索「药屋」 3 次更新');
  const wedSuspenseCount = all.filter(
    (item) => item.weekday === 3 && item.genres.includes('悬疑'),
  ).length;
  await page
    .getByRole('group', { name: '按星期筛选' })
    .getByRole('button', { name: '周三 12.16，13 次更新', exact: true })
    .click();
  await expect(title).toHaveText('周三更新');
  await expect(page.locator('.hoso-sched-eyebrow')).toHaveText('// WED 12.16');
  await expect(input).toHaveValue('');
  await expect(group.getByRole('button', { name: `悬疑，${wedSuspenseCount} 条`, exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(status).toHaveText(`已切换到周三，已筛选「悬疑」，${wedSuspenseCount} 次更新`);
  if (wedSuspenseCount > 0) {
    await expect(rows).toHaveCount(wedSuspenseCount);
  } else {
    await expect(rows).toHaveCount(0);
    await expect(page.locator('.hoso-empty')).toHaveAttribute('data-empty-key', 'genre-empty');
  }

  // 移动端（≤720）：直接档 5 个 + 全部；chip 高 44；展开后列出全部
  await page.setViewportSize({ width: 375, height: 812 });
  await openWith(page, readyBody(), FIXTURE_NOWS.ready);
  const mobileGroup = page.getByRole('group', { name: '按类型筛选' });
  const mobileChips = mobileGroup.locator('button.hoso-genre');
  const mobileMore = mobileGroup.locator('button.hoso-genre-more');
  await expect(mobileChips).toHaveCount(6);
  await expect(mobileMore).toHaveText(`更多 +${candidates.length - 5}`);
  expect(Math.round((await mobileChips.first().boundingBox())!.height)).toBe(44);
  expect(Math.round((await mobileMore.boundingBox())!.height)).toBe(44);
  expect(await mobileGroup.evaluate((el) => getComputedStyle(el).rowGap)).toBe('8px');
  await mobileMore.click();
  await expect(mobileMore).toHaveText('收起');
  await expect(mobileChips).toHaveCount(candidates.length + 1);
  await expectNoHorizontalOverflow(page);
});

test('[T09-SIDEBAR] 接下来队列跳过主项最多 5 条、唯一黄倒计时、两行更新记录与窄屏追番面板', async ({ page }) => {
  const nowIso = FIXTURE_NOWS.ready;
  const nowMs = Date.parse(nowIso);
  const body = readyBody(nowIso);
  await openWith(page, body, nowIso);

  const aside = page.getByRole('complementary', { name: '侧栏' });
  await expect(aside).toHaveCount(1);
  const nextSection = page.locator('#next');
  await expect(nextSection).toBeVisible();
  // 桌面顺序：接下来 → 我的追番 → 更新记录；整栏 sticky，#next 不单独 sticky
  const sectionIds = await aside.locator(':scope > section').evaluateAll((els) => els.map((el) => el.id));
  expect(sectionIds).toEqual(['next', 'follows', 'data']);
  await expect(aside).toHaveCSS('position', 'sticky');
  await expect(aside).toHaveCSS('top', '84px');
  await expect(nextSection).toHaveCSS('position', 'static');
  await expect(nextSection.locator('h2')).toHaveText('接下来');
  await expect(nextSection.locator('.hoso-side-eyebrow')).toHaveText('// NEXT UP');
  await expect(nextSection).not.toContainText('待播');
  await expect(page.locator('.hoso-next-card')).toHaveCount(0);

  // 队列 = buildNextQueue(items, nowMs, 5)：跳过状态带主项之后的最多 5 条
  const { queue } = buildNextQueue(body.items, nowMs, 5);
  const boardPrimary = buildNextUpView(body.items, nowMs).primary;
  expect(queue).toHaveLength(5);
  expect(boardPrimary).not.toBeNull();
  expect(queue.some((item) => item.airingId === boardPrimary!.airingId)).toBe(false);

  const moreRows = nextSection.locator('.next-row');
  await expect(moreRows).toHaveCount(5);
  await expect(nextSection.locator('button')).toHaveCount(5);
  const todayDate = secondsToBeijingSlot(Math.floor(nowMs / 1000)).date;
  for (let i = 0; i < queue.length; i += 1) {
    const item = queue[i];
    const row = moreRows.nth(i);
    const rowSlot = secondsToBeijingSlot(item.airingAt);
    const dayText = rowSlot.date === todayDate ? '今天' : rowSlot.label;
    const status = getAiringStatus(item, nowMs);
    const expectedName = `${item.title}，${dayText} ${rowSlot.time} ${formatEpisode(item.episode)}，${status.ariaText}`;
    await expect(row).toHaveAttribute('aria-label', expectedName);
    expect(expectedName).not.toMatch(/\d{2}:\d{2}:\d{2}/);
    await expect(row.locator('time')).toHaveText(rowSlot.time);
    await expect(row.locator('.next-row-day')).toHaveText(dayText);
    await expect(row.locator('.next-row-title')).toHaveText(item.title);
    await expect(row.locator('.next-row-ep')).toHaveText(formatEpisode(item.episode));
    await expect(row.locator('.next-row-count')).toHaveText(expectedNextCountdown(item, nowMs));
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }

  // 队列首项可点击打开详情并回焦触发按钮
  await moreRows.first().click();
  const dialog = page.locator('dialog.detail-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#detail-title')).toHaveText(queue[0].title);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(moreRows.first()).toBeFocused();

  // 全页倒计时块唯一且实心黄，在状态带内；侧栏无任何倒计时块或实心黄底块
  await expect(page.locator('.countdown-block')).toHaveCount(1);
  await expect(boardCountdownLocator(page)).toHaveCount(1);
  await expect(boardCountdownLocator(page)).toHaveCSS('background-color', 'rgb(255, 250, 0)');
  await expect(aside.locator('.countdown-block')).toHaveCount(0);

  // 深色主题下依然只有状态带一处黄倒计时，侧栏无黄底块
  await page.locator('header').getByRole('button', { name: '切换为深色主题' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('.countdown-block')).toHaveCount(1);
  await expect(boardCountdownLocator(page)).toHaveCSS('background-color', 'rgb(255, 250, 0)');
  const darkAsideYellow = await aside.evaluate((el) =>
    Array.from(el.querySelectorAll('*')).filter(
      (node) => getComputedStyle(node).backgroundColor === 'rgb(255, 250, 0)',
    ).length,
  );
  expect(darkAsideYellow).toBe(0);
  await page.locator('header').getByRole('button', { name: '切换为浅色主题' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  // 更新记录：只有上次更新/下次更新两行 dt/dd，无 04:00/时区/来源/刷新按钮
  const data = aside.locator('#data');
  await expect(data.locator('h2')).toHaveText('更新记录');
  await expect(data.locator('.hoso-side-eyebrow')).toHaveText('// DATA');
  await expect(data.locator('dt')).toHaveCount(2);
  await expect(data.locator('dd')).toHaveCount(2);
  await expect(data.locator('dt').nth(0)).toHaveText('上次更新');
  await expect(data.locator('dd').nth(0)).toHaveText(formatDateTimeDot(body.meta.generatedAt));
  await expect(data.locator('dt').nth(1)).toHaveText('下次更新');
  await expect(data.locator('dd').nth(1)).toHaveText(formatDateTimeDot(body.meta.nextRefreshAt));
  await expect(data).not.toContainText('每日 04:00');
  await expect(data).not.toContainText('自动更新时间');
  await expect(data).not.toContainText('时区');
  await expect(data).not.toContainText('数据来源');
  await expect(data.getByRole('button')).toHaveCount(0);
  await expect(aside.getByRole('button', { name: /更新数据|更新中/ })).toHaveCount(0);
  await expect(page.locator('header').getByRole('button', { name: '更新数据' })).toHaveCount(1);

  // 1440 下首屏可见侧栏「接下来」面板
  await page.evaluate(() => window.scrollTo(0, 0));
  const nextBox = await nextSection.boundingBox();
  expect(nextBox).not.toBeNull();
  expect(nextBox!.y).toBeLessThan(900);

  // 回退 1：全播完 → 完整句，无后续队列、无「待播」徽标
  const allAiredIso = '2026-12-20T23:55:00+08:00';
  await openWith(page, readyBody(allAiredIso), allAiredIso);
  await expect(page.locator('#next .hoso-side-sentence')).toHaveText('本周更新已全部播出。');
  await expect(page.locator('#next')).not.toContainText('待播');
  await expect(page.locator('.hoso-next-card')).toHaveCount(0);
  await expect(page.locator('#next .next-row')).toHaveCount(0);

  // 回退 2：合法空周 → 完整句
  const emptyBody = makeRuntimeBody(makeScheduleDoc({ name: 'empty-week' }), {
    nowIso: FIXTURE_NOWS['empty-week'],
  });
  await openWith(page, emptyBody, FIXTURE_NOWS['empty-week']);
  await expect(page.locator('#next .hoso-side-sentence')).toHaveText('本周没有记录到放送。');
  await expect(page.locator('#next .next-row')).toHaveCount(0);

  // 回退 3：无未来、仅 1 条正在播出 → 状态带显示 ON AIR，队列空时提示「当前正在播出，暂无后续场次。」
  const airingIso = '2026-12-20T19:20:00+08:00';
  const makeAiringItem = (
    startTime: string,
    dur: number,
    ep: number,
    base: ScheduleItem,
    suffix = '',
  ): ScheduleItem => ({
    ...base,
    airingId: suffix ? base.airingId + 1000 : base.airingId,
    airingAt: Date.parse(`${startTime}:00+08:00`) / 1000,
    duration: dur,
    episode: ep,
    weekday: 7,
    date: '2026-12-20',
    time: startTime.slice(11),
  });
  const docOne = makeScheduleDoc({ name: 'ready' });
  const baseOne = docOne.items[0];
  const airingItem1 = makeAiringItem('2026-12-20T19:00', 30, 5, baseOne);
  docOne.items = [airingItem1];
  docOne.meta.weekTotal = 1;
  docOne.meta.weekMediaTotal = 1;
  docOne.meta.dayCounts = [0, 0, 0, 0, 0, 0, 1];
  await openWith(page, makeRuntimeBody(docOne, { nowIso: airingIso }), airingIso);
  await expect(page.locator('#next .hoso-side-sentence')).toHaveText('当前正在播出，暂无后续场次。');
  await expect(page.locator('#next .next-row')).toHaveCount(0);
  await expect(page.locator('.hoso-board .hoso-next')).toContainText(airingItem1.title);
  await expect(page.locator('.countdown-block')).toHaveCount(1);

  // 回退 4：2 条正在播出 → 状态带放最早结束主项，侧栏队列列出另一条正在播出余项
  const docTwo = makeScheduleDoc({ name: 'ready' });
  const baseTwo = docTwo.items[0];
  const earlier = makeAiringItem('2026-12-20T19:00', 30, 5, baseTwo);
  const laterAiring = makeAiringItem(
    '2026-12-20T19:05',
    30,
    8,
    { ...baseTwo, mediaId: baseTwo.mediaId + 500 },
    '-airing2',
  );
  docTwo.items = [earlier, laterAiring];
  docTwo.meta.weekTotal = 2;
  docTwo.meta.weekMediaTotal = 2;
  docTwo.meta.dayCounts = [0, 0, 0, 0, 0, 0, 2];
  await openWith(page, makeRuntimeBody(docTwo, { nowIso: airingIso }), airingIso);
  await expect(page.locator('.hoso-board .hoso-next')).toContainText(earlier.title);
  await expect(page.locator('#next .hoso-side-sentence')).toHaveCount(0);
  await expect(page.locator('#next .next-row')).toHaveCount(1);
  await expect(page.locator('#next .next-row')).toContainText(laterAiring.title);
  await expect(page.locator('#next .next-row-count')).toHaveText('正在播出');
  await expect(page.locator('.countdown-block')).toHaveCount(1);

  // 窄屏 ≤900px：无追番时页面无 #follows，aside 只有 2 个 section 且为 2 列网格；有追番时唯一实例在列表上方
  await openWith(page, readyBody(), FIXTURE_NOWS.ready);
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.locator('.hoso-aside > section')).toHaveCount(2);
  await expect(page.locator('.hoso-aside #follows')).toHaveCount(0);
  await expect(page.locator('#follows')).toHaveCount(0);
  expect(
    (await page.locator('.hoso-aside').evaluate((el) => getComputedStyle(el).gridTemplateColumns))
      .split(' ')
      .length,
  ).toBe(2);

  await rowsLocator(page).first().locator('xpath=..').locator('button.sched-follow-btn').click();
  await expect(page.locator('.hoso-follow-top #follows')).toHaveCount(1);
  await expect(page.locator('#follows')).toHaveCount(1);
  await expect(page.locator('.hoso-aside #follows')).toHaveCount(0);
  await expect(page.locator('.hoso-aside > section')).toHaveCount(2);
  await expect(page.locator('.hoso-follow-top')).toContainText('已追 1 部');
  const followTopBox = await page.locator('.hoso-follow-top').boundingBox();
  const schedBox = await page.locator('#schedule').boundingBox();
  expect(followTopBox).not.toBeNull();
  expect(schedBox).not.toBeNull();
  expect(followTopBox!.y).toBeLessThan(schedBox!.y);
  await expectNoHorizontalOverflow(page);
});

function boardCountdownLocator(page: Page) {
  return page.locator('.hoso-board .countdown-block');
}

/** NextUpPanel 右侧短读数：已播出 / 正在播出 / N 分钟后 / 约 N 小时后。 */
function expectedNextCountdown(item: ScheduleItem, nowMs: number): string {
  const status = getAiringStatus(item, nowMs);
  if (status.kind === 'ended') return '已播出';
  if (status.kind === 'airing') return '正在播出';
  const diffMs = Math.max(0, item.airingAt * 1000 - nowMs);
  const hours = Math.floor(diffMs / 3_600_000);
  return hours >= 1
    ? `约 ${hours} 小时后`
    : `${Math.max(1, Math.ceil(diffMs / 60_000))} 分钟后`;
}

test('[T09-FOOTER] 页脚两列来源署名与底部法律声明，外链新窗口安全属性', async ({ page }) => {
  await openWith(page, readyBody(), FIXTURE_NOWS.ready);
  const footer = page.locator('footer');
  await expect(footer).toHaveCount(1);
  await expect(footer).toBeVisible();

  const footerStyle = await footer.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { borderTopWidth: cs.borderTopWidth, borderTopColor: cs.borderTopColor };
  });
  expect(footerStyle.borderTopWidth).toBe('1px');
  expect(footerStyle.borderTopColor).toBe('rgb(22, 22, 22)');

  await expect(footer).toContainText('放送表');
  await expect(footer).toContainText('ANIME TIMETABLE');
  await expect(footer).toContainText('AniList');
  await expect(footer).toContainText('bangumi-data');
  await expect(footer).toContainText('CC BY 4.0');
  await expect(footer).toContainText('Saira');
  await expect(footer).toContainText('Noto Sans SC');
  await expect(footer).toContainText('SIL OFL 1.1');
  await expect(footer).toContainText('无隶属');
  await expect(footer).toContainText('版权归');
  await expect(footer).not.toContainText('每天 04:00');
  await expect(footer).not.toContainText('自动刷新');
  await expect(footer).not.toContainText('数据保存在本机');
  const footerText = await footer.innerText();
  expect(footerText).not.toContain('·');
  expect(footerText).not.toContain('北京时间');

  // 恰好 5 个外链，全部新窗口 + noopener noreferrer
  const links = footer.locator('a[href^="http"]');
  expect(await links.count()).toBe(5);
  for (let i = 0; i < 5; i += 1) {
    await expect(links.nth(i)).toHaveAttribute('target', '_blank');
    await expect(links.nth(i)).toHaveAttribute('rel', 'noopener noreferrer');
  }

  // 两列（1440）；≤720 单列、页脚在列表与侧栏之后、无横向滚动
  const grid = footer.locator('.hoso-footer-grid');
  expect(await grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(2);
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(1);
  await expectNoHorizontalOverflow(page);
  const listBox = await page.locator('#schedule > .sched-list').boundingBox();
  const asideBox = await page.locator('.hoso-aside').boundingBox();
  const footerBox = await footer.boundingBox();
  expect(listBox).not.toBeNull();
  expect(asideBox).not.toBeNull();
  expect(footerBox).not.toBeNull();
  expect(asideBox!.y).toBeGreaterThan(listBox!.y);
  expect(footerBox!.y).toBeGreaterThan(asideBox!.y);
});

test('[T09-CATALOG-SPLIT] 搜索时目录补充分组显示眉标、部数标题与「本周 / 其他」计数', async ({ page }) => {
  const body = readyBody() as ScheduleResponse & { catalog?: unknown[] };
  const seedItem = (body.items as ScheduleItem[])[0];
  body.catalog = [
    {
      ...seedItem,
      mediaId: 889901,
      title: '药屋番外目录作',
      titleNative: '薬屋番外目録',
      titleRomaji: 'Kusuriya Extra Catalog',
      titleEnglish: '',
      aliases: [],
      genres: ['悬疑', '奇幻', '剧情'],
      averageScore: 86,
      cover: null,
      startDate: '2026-10-08',
      status: 'RELEASING',
    } as unknown as CatalogItem,
  ];
  await openWith(page, body, FIXTURE_NOWS.ready);
  await page.locator('input[type="search"]').fill('药屋');
  await expect(page.locator('#schedule-title')).toHaveText('搜索结果');

  await expect(page.locator('.hoso-sched-count')).toHaveText('本周 3 / 其他 1');
  await expect(rowsLocator(page)).toHaveCount(3);

  const catalogGroup = page.locator('.hoso-catalog-group');
  await expect(catalogGroup).toHaveCount(1);
  await expect(catalogGroup.locator('.hoso-catalog-eyebrow')).toHaveText('// SEASON CATALOG');
  await expect(catalogGroup.locator('#catalog-group-title')).toHaveText('本周无排期（1 部）');
  const catRows = catalogGroup.locator('.sched-row');
  await expect(catRows).toHaveCount(1);
  await expect(catRows.first().locator('.sched-title')).toHaveText('药屋番外目录作');
  await expect(catRows.first().locator('.sched-time')).toContainText('10.08');
  await expect(catRows.first().locator('.sched-time')).toContainText('开播');
  await expect(catRows.first().locator('.sched-meta')).toHaveText('悬疑 / 奇幻 / 8.6');
  await expectNoHorizontalOverflow(page);
});

/**
 * 搜索框聚焦：只应保留外层 `.ef-search:focus-within` 的底边 trace 线。
 */
test('[T09-SEARCH-FOCUS] 搜索框聚焦不叠内部轮廓，只保留外层底边 trace 线', async ({ page }) => {
  await openWith(page, readyBody(), FIXTURE_NOWS.ready);

  const input = page.getByRole('searchbox', { name: '搜索番名、原名或别名' });
  await input.click();

  const styles = await page.evaluate(() => {
    const wrap = document.querySelector('.hoso-search') as HTMLElement;
    const el = document.querySelector('.hoso-search input') as HTMLInputElement;
    const inputStyle = getComputedStyle(el);
    const wrapStyle = getComputedStyle(wrap);
    return {
      focused: document.activeElement === el,
      focusVisible: el.matches(':focus-visible'),
      outlineStyle: inputStyle.outlineStyle,
      boxShadow: wrapStyle.boxShadow,
    };
  });

  expect(styles.focused).toBe(true);
  expect(styles.focusVisible).toBe(true);
  expect(styles.outlineStyle, '输入框不应出现内部焦点轮廓').toBe('none');
  expect(styles.boxShadow).toContain('inset');
  expect(styles.boxShadow).toContain('-1px');
});

/**
 * 标题中文化（titles-zh）：覆盖 title 后列表/详情显示中文，原名仍可搜索。
 */
test('[T09-TITLE-ZH] 标题中文化后显示中文且原名仍可搜索', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  const body = readyBody();
  const satItems = sortItems(body.items).filter((item) => item.weekday === 6);
  const target = satItems[0];
  expect(target.mediaId).toBe(810001);
  expect(target.titleNative).not.toBe('');
  expect(target.titleRomaji).not.toBe('');
  expect(target.titleEnglish).not.toBe('');
  const originalNative = target.titleNative;
  const originalRomaji = target.titleRomaji;
  const originalEnglish = target.titleEnglish!;
  const chineseTitle = '中文标题甲';
  target.title = chineseTitle;

  await openWith(page, body, FIXTURE_NOWS.ready);

  const rows = rowsLocator(page);
  await expect(rows.first().locator('.sched-title')).toHaveText(chineseTitle);
  await expect(rows.first().locator('.sched-native')).toHaveText(originalNative);

  await rows.first().click();
  const dialog = page.locator('dialog.detail-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#detail-title')).toHaveText(chineseTitle);
  await expect(dialog.locator('.detail-native')).toHaveText(originalNative);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  const input = page.locator('input[type="search"]');
  for (const query of [originalNative, originalRomaji, originalEnglish]) {
    const expected = filterSearch(sortItems(body.items), query);
    expect(expected.some((item) => item.title === chineseTitle)).toBe(true);
    await input.fill(query);
    await page.waitForTimeout(200);
    await expect(page.locator('#schedule-title')).toHaveText('搜索结果');
    await expect(rows).toHaveCount(expected.length);
    const titles = await rows.locator('.sched-title').allTextContents();
    expect(titles).toContain(chineseTitle);
  }

  expect(consoleErrors).toEqual([]);
});

/**
 * 搜索框出现「清除」时，按钮贴齐外框右端与底边，外框统一切角。
 */
test('[T09-SEARCH-CLEAR-ALIGN] 清除按钮贴齐右下、外框统一切角、空态直角', async ({ page }) => {
  await openWith(page, readyBody(), FIXTURE_NOWS.ready);
  const wrap = page.locator('.hoso-search');
  const input = wrap.locator('input');

  const emptyMask = await wrap.evaluate(
    (el) => getComputedStyle(el).maskImage || getComputedStyle(el).webkitMaskImage,
  );
  expect(emptyMask, '空态搜索框应保持直角').toBe('none');

  await input.fill('fx');
  const clear = wrap.locator('.hoso-clear');
  await expect(clear).toBeVisible();

  const metrics = await page.evaluate(() => {
    const w = document.querySelector('.hoso-search') as HTMLElement;
    const c = document.querySelector('.hoso-clear') as HTMLElement;
    const wr = w.getBoundingClientRect();
    const cr = c.getBoundingClientRect();
    const ws = getComputedStyle(w);
    const cs = getComputedStyle(c);
    return {
      rightGap: wr.right - cr.right,
      bottomGap: wr.bottom - cr.bottom,
      btnHeight: cr.height,
      wrapMask: ws.maskImage || ws.webkitMaskImage,
      btnMask: cs.maskImage || cs.webkitMaskImage,
      btnOverflow: cs.overflow,
      wrapPaddingRight: ws.paddingRight,
    };
  });
  expect(metrics.rightGap, '清除按钮应贴齐搜索框右端').toBeLessThanOrEqual(1);
  expect(metrics.bottomGap, '清除按钮应贴齐搜索框底边').toBeLessThanOrEqual(1);
  expect(metrics.btnHeight).toBeGreaterThanOrEqual(44);
  expect(metrics.wrapMask, '外框应提供统一右下切角').toContain('linear-gradient');
  expect(metrics.btnMask, '按钮不应再叠加第二层切角').toBe('none');
  expect(metrics.btnOverflow, '取消按钮遮罩后须裁掉擦入伪元素的溢出').toBe('hidden');
  expect(metrics.wrapPaddingRight).toBe('0px');

  await input.click();
  const btnShadow = await clear.evaluate((el) => getComputedStyle(el).boxShadow);
  expect(btnShadow).toContain('inset');
  expect(btnShadow).toContain('-1px');
});
