import { test, expect, type Page } from '@playwright/test';

import {
  FIXTURE_NOWS,
  makeRuntimeBody as makeRuntimeBodyRaw,
  makeScheduleDoc as makeScheduleDocRaw,
} from '../../test/fixtures/schedule-fixtures.js';
import {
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
import type { ScheduleItem, ScheduleResponse } from '../../src/types';

// 夹具 JS 工厂的 nowIso 默认参数会被 TS 推断为单一字面量；E2E 需要任意 nowIso，故收窄为显式签名。
/* eslint-disable @typescript-eslint/no-explicit-any */
const makeScheduleDoc = makeScheduleDocRaw as (options?: { name?: string }) => any;
const makeRuntimeBody = makeRuntimeBodyRaw as (
  doc: any,
  options?: { nowIso?: string },
) => ScheduleResponse;

/**
 * Task 9 列表 / 搜索 IME / 类型筛选 / 侧栏与页脚 E2E（全部离线：page.route 拦截 /api/schedule 与封面图）。
 * - [T09-LIST] 今日行完整字段、长标题、无封面/破图/无评分、行 aria 名称与粗状态不含秒、首屏首行完整可见、375/768 断点
 * - [T09-IME] 组合输入期间不筛选，compositionend 150ms 后出全周结果且每行带星期；清除/清空/切日取消去抖
 * - [T09-GENRE] 固定全周候选、更多/收起、选中项置顶、0 计数禁用、再次点击取消；移动端直接档 5
 * - [T09-SIDEBAR] 接下来播出最多 5 项、只有一处实心黄倒计时、更新记录无刷新按钮、回退模式
 * - [T09-FOOTER] 页脚三列来源/署名/运行说明与免责声明
 */

// 本机 Edge 在 page.clock.setFixedTime 下关闭浏览器上下文可能较慢（T08 同样 8–27s/例），放宽单例超时避免误判。
test.describe.configure({ timeout: 120_000 });

const API_PATTERN = '**/api/schedule';
const COVER_PATTERN = /^https:\/\/s4\.anilist\.co\//;
// 1×1 透明 PNG：离线满足封面请求，避免访问外网。
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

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
  await expect(page.locator('h1')).toHaveText('本周放送');
}

function readyBody(nowIso: string = FIXTURE_NOWS.ready): ScheduleResponse {
  return makeRuntimeBody(makeScheduleDoc({ name: 'ready' }), { nowIso });
}

const rowsLocator = (page: Page) => page.locator('.sched-list .sched-row');

/**
 * 无横向滚动：文档滚动宽度不超过视口，且 main/footer/header 内可见元素都不越出视口左右边界。
 * 注：html 上有 scrollbar-gutter: stable，Windows 经典滚动条下 documentElement.scrollWidth
 * 等于扣除滚动条槽后的内容宽（小于 window.innerWidth），因此不直接比较两者相等。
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

test('[T09-LIST] 今日行完整字段、长标题、无封面/无评分与行 aria 名称不含秒', async ({ page }) => {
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

  // 列表区标题、表头与列表同时存在
  const title = page.locator('#schedule-title');
  await expect(title).toHaveText('周六更新');
  await expect(page.locator('.hoso-sched-eyebrow')).toContainText('// SAT / 2026.12.19');
  await expect(page.locator('.hoso-sched-count')).toHaveText(`${satItems.length} 条`);
  await expect(page.locator('.hoso-sched-sub')).toHaveText('均为北京时间 / 点击任意一行查看详情');
  const cols = page.locator('.sched-cols');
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

    // aria-labelledby = 中文标题 + 时间/话数；不含倒计时秒数
    const labelledBy = await row.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    const labelIds = labelledBy!.split(/\s+/).filter(Boolean);
    expect(labelIds).toHaveLength(2);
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

    // 行内字段
    const timeEl = row.locator('.sched-time time');
    await expect(timeEl).toHaveText(item.time);
    await expect(timeEl).toHaveAttribute('datetime', new Date(item.airingAt * 1000).toISOString());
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
    await expect(meta).toContainText(formatWeekdayDate(item.weekday, item.date));
    const genreText = formatGenreList(item.genres, 3);
    if (genreText !== '') await expect(meta).toContainText(genreText);
    await expect(meta).toContainText(formatScore(item.averageScore));

    // 行内不嵌套任何按钮/链接/输入
    await expect(row.locator('button, a, input')).toHaveCount(0);

    // 行高与最小高度
    const box = await row.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(84 - 0.5);
  }

  // 长标题：完整文本在 title 属性与 aria-labelledby 中，视觉两行截断，overflow-wrap 为 anywhere/break-word，行高固定
  const longRow = rows.nth(0);
  await expect(longRow.locator('.sched-title')).toHaveAttribute('title', longItem.title);
  const longTitleId = (await longRow.getAttribute('aria-labelledby'))!.split(/\s+/)[0];
  await expect(page.locator(`[id="${longTitleId}"]`)).toHaveText(longItem.title);
  await expect(longRow.locator('.sched-meta')).toContainText('暂无评分');
  const longTitleStyle = await longRow.locator('.sched-title').evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      overflowWrap: cs.overflowWrap,
      fontSize: parseFloat(cs.fontSize),
      lineHeight: parseFloat(cs.lineHeight),
      height: el.getBoundingClientRect().height,
    };
  });
  expect(['anywhere', 'break-word']).toContain(longTitleStyle.overflowWrap);
  expect(longTitleStyle.lineHeight / longTitleStyle.fontSize).toBeCloseTo(1.4, 2);
  expect(longTitleStyle.height).toBeLessThanOrEqual(longTitleStyle.lineHeight * 2 + 1);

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

  // 正常封面：44×62、懒加载、异步解码、装饰性 alt=""、无 fetchpriority（只有首行 high）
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
  await expect(coveredRow.locator('.sched-meta')).toContainText(formatScore(satItems[2].averageScore));

  // 无横向滚动（1440）
  await expectNoHorizontalOverflow(page);

  // 切到周三（首条有封面）：首行封面 fetchpriority=high，其余行没有
  await page.evaluate(() => window.scrollTo(0, 0));
  const rail = page.getByRole('group', { name: '按星期筛选' });
  await rail.getByRole('button', { name: '周三 12.16，13 条更新', exact: true }).click();
  await expect(rows).toHaveCount(13);
  await expect(title).toHaveText('周三更新');
  await expect(page.locator('.hoso-sched-eyebrow')).toContainText('// WED / 2026.12.16');
  await expect(page.locator('[role="status"]')).toHaveText('已切换到周三，13 条更新');
  const firstWedImg = rows.nth(0).locator('img.hoso-cover');
  await expect(firstWedImg).toHaveCount(1);
  await expect(firstWedImg).toHaveAttribute('fetchpriority', 'high');
  await rows.nth(1).scrollIntoViewIfNeeded();
  const secondWedImg = rows.nth(1).locator('img.hoso-cover');
  await expect(secondWedImg).toHaveCount(1);
  await expect(secondWedImg).not.toHaveAttribute('fetchpriority', 'high');

  // 375×812：无横向滚动、两行网格、封面 36×50、标题 1rem、搜索框字号 ≥16、类型 chip 44 高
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

test('[T09-IME] 组合输入期间不筛选，compositionend 150ms 后出全周结果且每行有星期', async ({ page }) => {
  const body = readyBody();
  const satItems = sortItems(body.items).filter((item) => item.weekday === 6);
  await openWith(page, body, FIXTURE_NOWS.ready);

  const rows = rowsLocator(page);
  const title = page.locator('#schedule-title');
  const status = page.locator('[role="status"]');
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
  await expect(page.locator('.hoso-sched-eyebrow')).toContainText('// SAT / 2026.12.19');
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
  await expect(page.locator('.hoso-sched-eyebrow')).toContainText('// SEARCH / 当季');
  await expect(page.locator('.hoso-sched-sub')).toContainText('搜索范围为当季作品目录；点击任意日期退出搜索');
  await expect(page.locator('.hoso-sched-count')).toHaveText('3 条');
  await expect(status).toHaveText('搜索「药屋」，全周共 3 条结果');

  // 命中中文标题 / 原名 / 别名各至少 1 条，且每行带星期标签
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
    await expect(row.locator('.sched-meta')).toContainText(label);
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
  await expect(status).toHaveText('已清除搜索，回到周六，12 条更新');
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
  await expect(status).toHaveText('已清除搜索，回到周六，12 条更新');

  // 去抖期间切日：selectDay 清空搜索后，挂起定时器必须被取消，不能稍后把页面拉回搜索模式
  await input.fill('药屋');
  await page
    .getByRole('group', { name: '按星期筛选' })
    .getByRole('button', { name: '周三 12.16，13 条更新', exact: true })
    .click();
  await page.waitForTimeout(350);
  await expect(title).toHaveText('周三更新');
  await expect(rows).toHaveCount(13);
  await expect(input).toHaveValue('');
  await expect(status).toHaveText('已切换到周三，13 条更新');
});

test('[T09-GENRE] 固定全周候选、更多/收起、选中项置顶、0 计数禁用、再次点击取消', async ({ page }) => {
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
  const status = page.locator('[role="status"]');

  // 收起（桌面 7 个）：全部在前，随后按全周频次排序的前 7 个；更多 +N 是未显示候选数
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
  // 夹具与频次推演：动作整周频次进入前 7，但周六计数为 0 → 禁用且保留占位
  expect(first7[4].label).toBe('动作');
  expect(satCounts.get('动作')).toBe(0);
  const zeroChip = group.getByRole('button', { name: '动作，0 条', exact: true });
  await expect(zeroChip).toBeDisabled();
  const zeroBox = await zeroChip.boundingBox();
  expect(zeroBox!.width).toBeGreaterThan(20);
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

  // 选中“机甲”：结果收窄，但 chip 计数仍按 baseScope（不叠当前类型）
  await mecha.click();
  await expect(mecha).toHaveAttribute('aria-pressed', 'true');
  await expect(group.getByRole('button', { name: allLabel, exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect(rows).toHaveCount(1);
  await expect(title).toHaveText('周六更新');
  await expect(page.locator('.hoso-sched-count')).toHaveText('1 条');
  await expect(status).toHaveText('已筛选「机甲」，周六 1 条更新');
  await expect(group.getByRole('button', { name: chipLabel('喜剧', satCounts.get('喜剧')!), exact: true })).toBeVisible();
  await expect(rows.first().locator('.sched-meta')).toContainText('机甲');

  // 收起：选中项保留并紧随“全部”，其余恢复前 7（排除已置顶项），更多 +N 重新计算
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
  await expect(group.getByRole('button', { name: '动作，0 条', exact: true })).toBeDisabled();
  // 选中的 1 条结果行保持可见
  await expect(rows).toHaveCount(1);

  // 再次点击已选中的“机甲”：等价于选择“全部”，恢复周六 12 条且取消置顶
  await chips.nth(1).click();
  await expect(title).toHaveText('周六更新');
  await expect(rows).toHaveCount(satItems.length);
  await expect(group.getByRole('button', { name: allLabel, exact: true })).toHaveAttribute('aria-pressed', 'true');
  const labelsAfterReset = await chips.evaluateAll((els) =>
    els.map((el) => el.getAttribute('aria-label')),
  );
  expect(labelsAfterReset[0]).toBe(allLabel);
  expect(labelsAfterReset[1]).toBe(chipLabel('喜剧', satCounts.get('喜剧')!));
  expect(labelsAfterReset.some((label) => label?.startsWith('机甲'))).toBe(false);
  await expect(more).toHaveText(`更多 +${candidates.length - 7}`);
  await expect(status).toHaveText(`已取消类型筛选，周六 ${satItems.length} 条更新`);

  // 搜索模式 + 已选类型：全周候选集固定，选中项计数为 0 仍可点击取消；0 计数未选中 chip 禁用
  await more.click();
  await group.getByRole('button', { name: '机甲，1 条', exact: true }).click();
  await expect(rows).toHaveCount(1);
  const input = page.locator('input[type="search"]');
  await input.fill('药屋');
  await expect(title).toHaveText('搜索结果');
  await expect(page.locator('.hoso-sched-eyebrow')).toContainText('// SEARCH / 当季');
  await expect(page.locator('.hoso-sched-count')).toHaveText('0 条');
  await expect(status).toHaveText('搜索「药屋」，已筛选「机甲」，0 条结果');
  await expect(page.locator('.sched-list')).toHaveCount(0);
  await expect(page.locator('.sched-cols')).toHaveCount(0);
  const mechaZero = group.getByRole('button', { name: '机甲，0 条', exact: true });
  await expect(mechaZero).toHaveAttribute('aria-pressed', 'true');
  await expect(mechaZero).toBeEnabled();
  // 固定全周候选：第一候选仍是喜剧（搜索范围内 0 条）且禁用；悬疑命中 3 条可选
  await expect(group.getByRole('button', { name: '喜剧，0 条', exact: true })).toBeDisabled();
  await expect(group.getByRole('button', { name: '悬疑，3 条', exact: true })).toBeEnabled();
  // 点击已选中的 0 计数 chip：取消类型筛选，搜索保留
  await mechaZero.click();
  await expect(page.locator('.hoso-sched-count')).toHaveText('3 条');
  await expect(rows).toHaveCount(3);
  await expect(page.locator('.hoso-sched-eyebrow')).toContainText('// SEARCH / 当季');
  await expect(status).toHaveText('已取消类型筛选，搜索「药屋」 3 条更新');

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
  const gap = await mobileGroup.evaluate((el) => getComputedStyle(el).rowGap);
  expect(gap).toBe('8px');
  await mobileMore.click();
  await expect(mobileMore).toHaveText('收起');
  await expect(mobileChips).toHaveCount(candidates.length + 1);
  await expectNoHorizontalOverflow(page);
});

test('[T09-SIDEBAR] 接下来播出最多 5 项且只有一处实心黄倒计时，更新记录无刷新按钮', async ({ page }) => {
  const nowIso = FIXTURE_NOWS.ready;
  const nowMs = Date.parse(nowIso);
  const body = readyBody(nowIso);
  await openWith(page, body, nowIso);

  const aside = page.getByRole('complementary', { name: '侧栏' });
  await expect(aside).toHaveCount(1);
  const nextSection = page.locator('#next');
  await expect(nextSection).toBeVisible();
  // 整栏 sticky，#next 不单独 sticky（否则新增 #follows 后滚动会互相覆盖）
  await expect(aside).toHaveCSS('position', 'sticky');
  await expect(aside).toHaveCSS('top', '84px');
  await expect(nextSection).toHaveCSS('position', 'static');
  await expect(nextSection.locator('h2')).toHaveText('接下来播出');
  await expect(nextSection).toContainText('// NEXT UP');

  const view = buildNextUpView(body.items, nowMs);
  expect(view.mode).toBe('next');
  const expectedMore = view.more;
  expect(expectedMore).toHaveLength(4);
  expect(view.futureCount).toBeGreaterThan(5);
  // 待播总数只出现一处，且是真实 futureCount
  await expect(nextSection).toContainText(`待播 ${view.futureCount} 条`);
  await expect(page.getByText(`待播 ${view.futureCount} 条`)).toHaveCount(1);

  // 下一部卡片：可点按钮、墨底纸字、墨底黄线倒计时（不与看板争实心黄块）
  const card = nextSection.locator('.hoso-next-card');
  await expect(card).toHaveCount(1);
  await expect(card).toHaveClass(/is-ink-countdown/);
  const primary = view.primary!;
  const slot = secondsToBeijingSlot(primary.airingAt);
  const minutes = Math.max(1, Math.ceil((primary.airingAt * 1000 - nowMs) / 60000));
  const episodeText = formatEpisode(primary.episode);
  await expect(card).toHaveAttribute(
    'aria-label',
    `下一部：${primary.title}，${slot.label} ${slot.time} ${episodeText}，距开播约 ${minutes} 分钟`,
  );
  await expect(card).toContainText('下一部');
  await expect(card).toContainText(primary.title);
  await expect(card).toContainText(`${slot.label} / ${slot.time} / ${episodeText}`);
  await expect(card).toHaveCSS('background-color', 'rgb(22, 22, 22)');
  await expect(card).toHaveCSS('color', 'rgb(255, 255, 255)');
  const sideCountdown = card.locator('.countdown-block');
  await expect(sideCountdown).toContainText('距开播');
  await expect(sideCountdown).toContainText('00:30:00');
  const sideCountdownBg = await sideCountdown.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(sideCountdownBg).not.toBe('rgb(255, 250, 0)');
  expect(sideCountdownBg).toBe('rgb(22, 22, 22)');

  // 全页实心黄倒计时块恰好 1 处，且在看板内
  const countdownBlocks = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.countdown-block')).map((el) => ({
      inBoard: Boolean(el.closest('.hoso-board')),
      bg: getComputedStyle(el).backgroundColor,
    })),
  );
  expect(countdownBlocks).toHaveLength(2);
  const yellowBlocks = countdownBlocks.filter((entry) => entry.bg === 'rgb(255, 250, 0)');
  expect(yellowBlocks).toHaveLength(1);
  expect(yellowBlocks[0].inBoard).toBe(true);

  // 墨底纸字 + 黄线：浅色主题数字用纸色（白），绝不是黄字；侧栏内部没有任何实心黄底块
  const sideDigits = sideCountdown.locator('.countdown-digits');
  const lightDigitsColor = await sideDigits.evaluate((el) => getComputedStyle(el).color);
  expect(lightDigitsColor).not.toBe('rgb(255, 250, 0)');
  expect(lightDigitsColor).toBe('rgb(255, 255, 255)');
  await expect(card.locator('.hoso-next-card-label')).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(card).toHaveCSS('border-left-color', 'rgb(255, 250, 0)');
  const sideBlockStyleLight = await sideCountdown.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, border: cs.borderBottomColor };
  });
  expect(sideBlockStyleLight.bg).toBe('rgb(22, 22, 22)');
  expect(sideBlockStyleLight.border).toBe('rgb(255, 250, 0)');
  const asideYellowLight = await aside.evaluate((el) =>
    Array.from(el.querySelectorAll('*')).filter(
      (node) => getComputedStyle(node).backgroundColor === 'rgb(255, 250, 0)',
    ).length,
  );
  expect(asideYellowLight).toBe(0);

  // 深色主题：卡片仍为“墨底纸字”（token 反相：墨 #ededed 底 / 纸 #222 字），数字不是黄色；
  // 全页实心黄倒计时仍只有看板那一处，侧栏没有实心黄底块。
  await page.locator('header').getByRole('button', { name: '切换为深色主题' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(card).toHaveCSS('background-color', 'rgb(237, 237, 237)');
  await expect(card).toHaveCSS('color', 'rgb(34, 34, 34)');
  const darkDigitsColor = await sideDigits.evaluate((el) => getComputedStyle(el).color);
  expect(darkDigitsColor).not.toBe('rgb(255, 250, 0)');
  expect(darkDigitsColor).toBe('rgb(34, 34, 34)');
  const sideBlockStyleDark = await sideCountdown.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, border: cs.borderBottomColor, color: cs.color };
  });
  expect(sideBlockStyleDark.bg).toBe('rgb(237, 237, 237)');
  expect(sideBlockStyleDark.bg).not.toBe('rgb(255, 250, 0)');
  expect(sideBlockStyleDark.color).toBe('rgb(34, 34, 34)');
  expect(sideBlockStyleDark.border).toBe('rgb(255, 250, 0)');
  const darkCountdownBlocks = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.countdown-block')).map((el) => ({
      inBoard: Boolean(el.closest('.hoso-board')),
      bg: getComputedStyle(el).backgroundColor,
    })),
  );
  expect(darkCountdownBlocks).toHaveLength(2);
  const darkYellowBlocks = darkCountdownBlocks.filter((entry) => entry.bg === 'rgb(255, 250, 0)');
  expect(darkYellowBlocks).toHaveLength(1);
  expect(darkYellowBlocks[0].inBoard).toBe(true);
  const asideYellowDark = await aside.evaluate((el) =>
    Array.from(el.querySelectorAll('*')).filter(
      (node) => getComputedStyle(node).backgroundColor === 'rgb(255, 250, 0)',
    ).length,
  );
  expect(asideYellowDark).toBe(0);
  await page.locator('header').getByRole('button', { name: '切换为浅色主题' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  // 后续最多 4 条：下一部 + 后续 4 = 共 5 个可点条目
  const moreRows = nextSection.locator('.next-row');
  await expect(moreRows).toHaveCount(4);
  await expect(nextSection.locator('button')).toHaveCount(5);
  for (let i = 0; i < expectedMore.length; i += 1) {
    const item = expectedMore[i];
    const row = moreRows.nth(i);
    const rowSlot = secondsToBeijingSlot(item.airingAt);
    const rowMinutes = Math.max(1, Math.ceil((item.airingAt * 1000 - nowMs) / 60000));
    const expectedName = `${item.title}，${rowSlot.label} ${rowSlot.time} ${formatEpisode(item.episode)}，距开播约 ${rowMinutes} 分钟`;
    await expect(row).toHaveAttribute('aria-label', expectedName);
    expect(expectedName).not.toMatch(/\d{2}:\d{2}:\d{2}/);
    await expect(row).toContainText(rowSlot.time);
    await expect(row).toContainText(rowSlot.label);
    await expect(row).toContainText(item.title);
    const rowBox = await row.boundingBox();
    expect(rowBox).not.toBeNull();
    expect(rowBox!.height).toBeGreaterThanOrEqual(44);
  }

  // 更新记录：上次/下次/04:00/时区/来源；无刷新按钮；全页唯一“更新数据”仍在命令栏
  const data = aside.locator('#data');
  await expect(data.locator('h2')).toHaveText('更新记录');
  await expect(data).toContainText('// DATA');
  await expect(data).toContainText('上次成功更新');
  await expect(data).toContainText(formatDateTimeDot(body.meta.generatedAt));
  await expect(data).toContainText('下次自动更新');
  await expect(data).toContainText(formatDateTimeDot(body.meta.nextRefreshAt));
  await expect(data).toContainText('自动更新时间');
  await expect(data).toContainText('每日 04:00');
  await expect(data).toContainText('时区');
  await expect(data).toContainText('北京时间 UTC+8');
  await expect(data).toContainText('数据来源');
  await expect(data).toContainText('AniList / bangumi-data');
  await expect(data.locator('dt')).toHaveCount(5);
  await expect(data.locator('dd')).toHaveCount(5);
  await expect(data.getByRole('button')).toHaveCount(0);
  await expect(aside.getByRole('button', { name: /更新数据|更新中/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '更新数据' })).toHaveCount(1);
  await expect(page.locator('header').getByRole('button', { name: '更新数据' })).toHaveCount(1);

  // 1440 下首屏可见下一部卡片头部（看板＋列表页脚同屏预算）
  await page.evaluate(() => window.scrollTo(0, 0));
  const cardBox = await card.boundingBox();
  expect(cardBox).not.toBeNull();
  expect(cardBox!.y).toBeLessThan(900);

  // 回退 1：全播完 → 完整句，无卡片无后续
  const allAiredIso = '2026-12-20T23:55:00+08:00';
  await openWith(page, readyBody(allAiredIso), allAiredIso);
  await expect(page.locator('#next')).toContainText('本周更新已全部播出。');
  await expect(page.locator('#next')).toContainText('待播 0 条');
  await expect(page.locator('.hoso-next-card')).toHaveCount(0);
  await expect(page.locator('.next-row')).toHaveCount(0);

  // 回退 2：合法空周 → 完整句，无卡片
  const emptyBody = makeRuntimeBody(makeScheduleDoc({ name: 'empty-week' }), {
    nowIso: FIXTURE_NOWS['empty-week'],
  });
  await openWith(page, emptyBody, FIXTURE_NOWS['empty-week']);
  await expect(page.locator('#next')).toContainText('本周没有记录到放送。');
  await expect(page.locator('#next')).toContainText('待播 0 条');
  await expect(page.locator('.hoso-next-card')).toHaveCount(0);

  // 回退 3：无未来、有正在播出 → 卡片显示正在播出，后续 ≤2（此夹具为 0 条），仍为墨底样式
  const airingIso = '2026-12-20T19:20:00+08:00';
  const airingDoc = makeScheduleDoc({ name: 'ready' });
  const base = airingDoc.items[0];
  const airingItem: ScheduleItem = {
    ...base,
    airingAt: Date.parse('2026-12-20T19:00:00+08:00') / 1000,
    duration: 30,
    episode: 5,
    weekday: 7,
    date: '2026-12-20',
    time: '19:00',
  };
  airingDoc.items = [airingItem];
  airingDoc.meta.weekTotal = 1;
  airingDoc.meta.weekMediaTotal = 1;
  airingDoc.meta.dayCounts = [0, 0, 0, 0, 0, 0, 1];
  const airingBody = makeRuntimeBody(airingDoc, { nowIso: airingIso });
  await openWith(page, airingBody, airingIso);
  await expect(page.locator('#next')).toContainText('待播 0 条');
  const airingCard = page.locator('.hoso-next-card');
  await expect(airingCard).toHaveCount(1);
  await expect(airingCard).toContainText('正在播出');
  await expect(airingCard).toContainText('10:00');
  await expect(page.locator('.next-row')).toHaveCount(0);
  await expect(page.locator('.countdown-block')).toHaveCount(1);
});

test('[T09-FOOTER] 页脚三列来源、署名与运行说明，外链新窗口安全属性', async ({ page }) => {
  await openWith(page, readyBody(), FIXTURE_NOWS.ready);
  const footer = page.locator('footer');
  await expect(footer).toHaveCount(1);
  await expect(footer).toBeVisible();

  // 顶部 1px 墨线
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
  await expect(footer).toContainText('每天 04:00（北京时间）自动刷新 / 数据保存在本机');
  await expect(footer).toContainText(
    '本工具为个人使用，与 AniList、Bangumi 无隶属关系；封面与作品信息版权归原作者与权利人所有。',
  );
  expect(await footer.innerText()).not.toContain('·');

  // 外链全部新窗口 + noopener noreferrer
  const links = footer.locator('a[href^="http"]');
  const linkCount = await links.count();
  expect(linkCount).toBeGreaterThanOrEqual(5);
  for (let i = 0; i < linkCount; i += 1) {
    await expect(links.nth(i)).toHaveAttribute('target', '_blank');
    await expect(links.nth(i)).toHaveAttribute('rel', 'noopener noreferrer');
  }

  // 三列（1440）；≤720 单列、侧栏与页脚都在列表之后、无横向滚动
  const grid = footer.locator('.hoso-footer-grid');
  expect(await grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(3);
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(1);
  await expectNoHorizontalOverflow(page);
  const listBox = await page.locator('.sched-list').boundingBox();
  const asideBox = await page.locator('.hoso-aside').boundingBox();
  const footerBox = await footer.boundingBox();
  expect(listBox).not.toBeNull();
  expect(asideBox).not.toBeNull();
  expect(footerBox).not.toBeNull();
  expect(asideBox!.y).toBeGreaterThan(listBox!.y);
  expect(footerBox!.y).toBeGreaterThan(asideBox!.y);
});

/**
 * 搜索框聚焦：全局 `.ef :focus-visible` 曾盖掉套件的 `input { outline: none }`，
 * 在输入框内部画出四边轮廓。聚焦后只应保留外层 `.ef-search:focus-within` 的底边 trace 线。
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
    const trace = getComputedStyle(document.documentElement)
      .getPropertyValue('--ef-trace')
      .trim();
    return {
      focused: document.activeElement === el,
      focusVisible: el.matches(':focus-visible'),
      outlineStyle: inputStyle.outlineStyle,
      boxShadow: wrapStyle.boxShadow,
      borderBottomColor: wrapStyle.borderBottomColor,
      traceColor: trace,
    };
  });

  expect(styles.focused).toBe(true);
  expect(styles.focusVisible).toBe(true);
  expect(styles.outlineStyle, '输入框不应出现内部焦点轮廓').toBe('none');
  // 外层搜索框仍有聚焦反馈：inset 0 -1px 0 trace 线
  expect(styles.boxShadow).toContain('inset');
  expect(styles.boxShadow).toContain('-1px');
});

/**
 * 标题中文化（titles-zh）：覆盖 title 后列表/详情显示中文，原名仍可搜索。
 * 用夹具中真实 item（810001）的原名/罗马字/英文名，只把 title 改为中文，断言随实际值派生。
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

  // 详情标题同样显示中文
  await rows.first().click();
  const dialog = page.locator('dialog.detail-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#detail-title')).toHaveText(chineseTitle);
  await expect(dialog.locator('.detail-native')).toHaveText(originalNative);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // 日文原名、罗马字、英文名依次搜索，均能命中这条中文标题行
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
 * 搜索框出现「清除」时，按钮贴齐外框右端与底边，右下 8px 切角由外框统一提供，
 * 不出现框内白缝/白三角；空态没有清除按钮时外框保持直角。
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

  // 聚焦时底边 trace 线仍贯穿按钮底部
  await input.click();
  const btnShadow = await clear.evaluate((el) => getComputedStyle(el).boxShadow);
  expect(btnShadow).toContain('inset');
  expect(btnShadow).toContain('-1px');
});
