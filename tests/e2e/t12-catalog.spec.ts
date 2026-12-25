import { test, expect, type Page, type Route } from '@playwright/test';

import {
  FIXTURE_NOWS,
  makeRuntimeBody as makeRuntimeBodyRaw,
  makeScheduleDoc as makeScheduleDocRaw,
} from '../../test/fixtures/schedule-fixtures.js';
import { filterSearch } from '../../shared/search.js';
import { sortItems } from '../../shared/airing.js';
import { formatCatalogStatus } from '../../src/components/CatalogRow';
import type { CatalogItem, ScheduleItem, ScheduleResponse } from '../../src/types';
import {
  expectNoHorizontalOverflow,
  mockFollowsApi,
  readLiveSequence,
  watchLiveRegion,
} from './helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */
const makeScheduleDoc = makeScheduleDocRaw as (options?: { name?: string }) => any;
const makeRuntimeBody = makeRuntimeBodyRaw as (
  doc: any,
  options?: { nowIso?: string },
) => ScheduleResponse;

/**
 * Task 12 当季作品目录搜索 E2E（离线夹具：page.route 拦截 /api/schedule，封面走本地 PNG）。
 * - [T12-CATALOG-SEARCH] 中文名/原名/别名命中目录分组、顺序不变、mediaId 去重
 * - [T12-CATALOG-DETAIL] 目录详情 // DETAILS、.detail-sched-note「本周无排期」、有值字段显示、缺失字段隐藏
 * - [T12-CATALOG-FOLLOW] 目录追番、侧栏「本周无待播」、点开详情、取消追番
 * - [T12-CATALOG-GENRE] 类型筛选作用于目录命中；本周 0 命中但目录有命中时不显示空态；search-genre-empty 双按钮
 * - [T12-SELECT-DAY-GENRE] 点日期退出搜索保留 genre；无结果 genre-empty 清除类型筛选与 live「次更新」播报
 * - [T12-CATALOG-LEGACY] 无 catalog 的旧响应兼容，零报错、按日列表与仅本周搜索
 * - [T12-CATALOG-A11Y] 390/720/1440 无横向溢出、按钮 ≥44px、不嵌套按钮、控制台 0 错误
 */

test.describe.configure({ timeout: 120_000 });

const GET_PATTERN = '**/api/schedule';
const COVER_PATTERN = /^https:\/\/s4\.anilist\.co\//;
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const CATALOG_EYEBROW = '// SEASON CATALOG';
const SEARCH_EYEBROW = '// SEARCH';
const NO_AIR = '本周无排期';
const catalogTitle = (n: number) => `本周无排期（${n} 部）`;

function json(route: Route, status: number, body: unknown): Promise<void> {
  return route.fulfill({
    status,
    contentType: 'application/json',
    headers: { 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
  });
}

function readyBody(nowIso: string = FIXTURE_NOWS.ready): ScheduleResponse {
  return makeRuntimeBody(makeScheduleDoc({ name: 'ready' }), { nowIso });
}

/** 从本周条目剥离排期字段，构造作品级目录条目；不产生 airingAt/weekday/date/time/episode。 */
function stripScheduleFields(item: ScheduleItem, overrides: Partial<CatalogItem> = {}): CatalogItem {
  const {
    airingId: _airingId,
    airingAt: _airingAt,
    episode: _episode,
    weekday: _weekday,
    date: _date,
    time: _time,
    ...media
  } = item;
  return { ...media, ...overrides } as CatalogItem;
}

/** 目录夹具：3 部仅目录作品 + 1 条与本周同 mediaId 的重复条目（验证去重）。 */
function makeCatalogBody(withCatalog = true): ScheduleResponse {
  const body = readyBody();
  const base = body.items[0];
  if (withCatalog) {
    body.catalog = [
      stripScheduleFields(base, {
        mediaId: 990101,
        title: '霜月恋歌',
        titleNative: '霜月の恋歌',
        titleRomaji: 'Shimotsuki no Koiuta',
        titleEnglish: 'Frost Moon Ballad',
        aliases: ['霜月之恋', 'Frostmoon'],
        status: 'FINISHED',
        genres: ['恋爱', '奇幻'],
        averageScore: 86,
        episodes: 12,
        duration: 24,
        startDate: '2026-10-04',
        premiereSeason: 'FALL',
        premiereYear: 2026,
        studios: ['霜月工房'],
        description: 'English synopsis: a tender farewell under the frost moon.',
        descriptionZh: '中文简介：霜月下的恋歌，讲述一段温柔的告别。',
        descriptionSource: 'self',
        descriptionSourceUrl: null,
        cover: null,
        siteUrl: 'https://anilist.co/anime/990101',
        bangumiId: null,
        bangumiUrl: null,
        officialSite: null,
        idMal: null,
        format: 'TV',
        titleFromBangumi: false,
      }),
      stripScheduleFields(base, {
        mediaId: 990102,
        title: '星海回响',
        titleNative: '星海のこだま',
        titleRomaji: 'Seikai no Kodama',
        titleEnglish: 'Starlight Echo',
        aliases: ['星海回声'],
        status: 'RELEASING',
        genres: ['科幻'],
        descriptionZh: '中文简介：星海回响，驶向未知的航行。',
        description: 'English synopsis: a voyage into the unknown.',
        descriptionSource: 'self',
        descriptionSourceUrl: null,
        siteUrl: 'https://anilist.co/anime/990102',
      }),
      stripScheduleFields(base, {
        mediaId: 990201,
        title: '药屋外传',
        titleNative: '薬屋外伝',
        titleRomaji: 'Kusuriya Gaiden',
        titleEnglish: 'Apothecary Side Story',
        aliases: ['药屋番外'],
        status: 'FINISHED',
        genres: ['机甲'],
        descriptionZh: '中文简介：药屋外传。',
        description: 'English synopsis of Apothecary Side Story.',
        descriptionSource: 'self',
        descriptionSourceUrl: null,
        siteUrl: 'https://anilist.co/anime/990201',
      }),
      stripScheduleFields(base, {
        mediaId: 990202,
        title: '药屋谜案',
        titleNative: '薬屋謎案',
        titleRomaji: 'Kusuriya Meian',
        titleEnglish: 'Apothecary Mystery',
        aliases: [],
        status: 'FINISHED',
        genres: ['悬疑'],
        descriptionZh: '中文简介：药屋谜案。',
        description: 'English synopsis of Apothecary Mystery.',
        descriptionSource: 'self',
        descriptionSourceUrl: null,
        siteUrl: 'https://anilist.co/anime/990202',
      }),
      stripScheduleFields(base, {
        mediaId: 810002,
        title: '药屋特别篇',
        status: 'FINISHED',
        genres: ['悬疑'],
        descriptionZh: '中文简介：药屋特别篇（与本周同 mediaId，应被去重）。',
      }),
    ];
  }
  return body;
}

async function openFixed(page: Page, body: unknown, onError?: (message: string) => void): Promise<void> {
  if (onError) {
    page.on('console', (msg) => {
      if (msg.type() === 'error') onError(msg.text());
    });
    page.on('pageerror', (error) => onError(error.message));
  }
  await page.route(COVER_PATTERN, async (route) => {
    await route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG });
  });
  await page.clock.setFixedTime(new Date(FIXTURE_NOWS.ready));
  // presence 心跳走独立路由返回 200，避免夹具静态服务器对 POST /api/presence 回 405 污染控制台错误断言
  await page.route('**/api/presence', async (route) => json(route, 200, {}));
  await page.route(GET_PATTERN, async (route) => {
    if (route.request().method() === 'GET') await json(route, 200, body);
    else await route.fulfill({ status: 405, body: '' });
  });
  await mockFollowsApi(page);
  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
}

/** 本周列表（section 直接子级 .sched-list）与目录分组列表分开定位。 */
const weekRows = (page: Page) => page.locator('#schedule > .sched-list .sched-row');
const catalogRows = (page: Page) => page.locator('.hoso-catalog-group .sched-row');
const catalogItems = (page: Page) => page.locator('.hoso-catalog-group li.sched-item');
const group = (page: Page) => page.locator('.hoso-catalog-group');
const dialog = (page: Page) => page.locator('dialog.detail-dialog');

async function search(page: Page, query: string): Promise<void> {
  await page.locator('input[type="search"]').fill(query);
  await expect(page.locator('#schedule-title')).toHaveText('搜索结果');
}

test('[T12-CATALOG-SEARCH] 中文名/原名/别名命中仅出现在目录分组，本周顺序不变且 mediaId 不重复', async ({
  page,
}) => {
  const body = makeCatalogBody();
  await openFixed(page, body);

  await expect(group(page)).toHaveCount(0);

  // 三种检索方式（中文名 / 日文原名 / 别名）均命中同一部已完结、无排期作品
  for (const keyword of ['霜月', '霜月の恋歌', 'Frostmoon']) {
    await search(page, keyword);
    await expect(page.locator('.hoso-sched-eyebrow')).toHaveText(SEARCH_EYEBROW);
    await expect(page.locator('.hoso-sched-sub')).toHaveCount(0);
    await expect(page.locator('.hoso-sched-count')).toHaveText('本周 0 / 其他 1');
    await expect(weekRows(page)).toHaveCount(0);
    await expect(group(page)).toHaveCount(1);
    await expect(group(page).locator('.hoso-catalog-eyebrow')).toHaveText(CATALOG_EYEBROW);
    await expect(group(page).locator('#catalog-group-title')).toHaveText(catalogTitle(1));
    await expect(catalogRows(page)).toHaveCount(1);
    const firstRow = catalogRows(page).first();
    await expect(firstRow.locator('.sched-title')).toHaveText('霜月恋歌');
    await expect(firstRow.locator('.sched-no-air')).toHaveCount(0);
    await expect(firstRow.locator('.sched-time-catalog')).not.toContainText(NO_AIR);
    await expect(firstRow.locator('.sched-start-date')).toHaveText('10.04');
    await expect(firstRow.locator('.sched-start-date')).toHaveAttribute('dateTime', '2026-10-04');
    await expect(firstRow.locator('.sched-episode')).toHaveText('开播');
    await expect(firstRow.locator('.sched-meta')).toHaveText('恋爱 / 奇幻 / 8.6');
    await expect(firstRow.locator('.ef-state')).toHaveText('已完结');
    await expect(page.locator('.hoso-empty')).toHaveCount(0);
  }

  // 目录行非大时钟：.sched-start-date 字号 1.05rem = 16.8px
  const startFontSize = await catalogRows(page).first().locator('.sched-start-date').evaluate((el) => getComputedStyle(el).fontSize);
  expect(Number.parseFloat(startFontSize)).toBeCloseTo(16.8, 1);

  // 本周命中顺序与 filterSearch 保持一致；目录命中只落在下方分组且 mediaId 不重复
  await search(page, '药屋');
  const hits = filterSearch(sortItems(body.items), '药屋');
  expect(hits).toHaveLength(3);
  await expect(page.locator('.hoso-sched-count')).toHaveText(`本周 ${hits.length} / 其他 2`);
  await expect(weekRows(page)).toHaveCount(hits.length);
  for (let i = 0; i < hits.length; i += 1) {
    await expect(weekRows(page).nth(i).locator('.sched-title')).toHaveText(hits[i].title);
  }
  await expect(group(page).locator('#catalog-group-title')).toHaveText(catalogTitle(2));
  await expect(catalogRows(page)).toHaveCount(2);
  await expect(catalogRows(page).nth(0).locator('.sched-title')).toHaveText('药屋外传');
  await expect(catalogRows(page).nth(1).locator('.sched-title')).toHaveText('药屋谜案');
  const weekTitles = await weekRows(page).locator('.sched-title').allTextContents();
  const catalogTitles = await catalogRows(page).locator('.sched-title').allTextContents();
  expect(weekTitles).toEqual(hits.map((item) => item.title));
  expect(catalogTitles).toEqual(['药屋外传', '药屋谜案']);
  expect(catalogTitles.filter((title) => weekTitles.includes(title))).toEqual([]);
  // 目录行 mediaId 与本周条目不重复：DOM id 绑定 mediaId=990201，详情眉标为 // DETAILS（不带 #mediaId）
  await expect(catalogRows(page).first().locator('.sched-title')).toHaveAttribute('id', 'catalog-title-990201');
  await catalogRows(page).first().click();
  await expect(dialog(page).locator('.detail-eyebrow')).toHaveText('// DETAILS');
  await expect(dialog(page).locator('#detail-title')).toHaveText('药屋外传');
  expect(hits.some((item) => item.mediaId === 990201)).toBe(false);
  await dialog(page).locator('.detail-close').click();
  await expect(dialog(page)).toHaveCount(0);

  // 与本周同 mediaId 的目录条目被去重：独有别名「药屋特别篇」不得凭空多出一行目录
  await search(page, '药屋特别篇');
  await expect(weekRows(page)).toHaveCount(0);
  await expect(group(page)).toHaveCount(0);
  await expect(page.locator('.hoso-sched-count')).toHaveText('本周 0 / 其他 0');
  await expect(page.locator('.hoso-empty')).toHaveAttribute('data-empty-key', 'search-empty');

  // 点击任意日期退出搜索，目录分组消失；rail aria-label 使用「次更新」，切日眉标 // SAT 12.19
  await page
    .getByRole('group', { name: '按星期筛选' })
    .getByRole('button', { name: '周六 12.19，12 次更新，今天', exact: true })
    .click();
  await expect(page.locator('#schedule-title')).toHaveText('周六更新');
  await expect(page.locator('.hoso-sched-eyebrow')).toHaveText('// SAT 12.19');
  await expect(page.locator('.hoso-sched-count')).toHaveText('12 次');
  await expect(group(page)).toHaveCount(0);
  await expect(weekRows(page)).toHaveCount(12);
});

test('[T12-CATALOG-DETAIL] 目录详情 .detail-sched-note、有值字段/缺失字段隐藏，排期作品字段格式正确', async ({
  page,
}) => {
  await openFixed(page, makeCatalogBody());
  await search(page, '霜月');
  const row = catalogRows(page).first();
  await row.click();

  const detail = dialog(page);
  await expect(detail).toBeVisible();
  await expect(detail.locator('.detail-eyebrow')).toHaveText('// DETAILS');
  await expect(detail.locator('.detail-eyebrow')).not.toContainText('990101');
  await expect(detail.locator('#detail-title')).toHaveText('霜月恋歌');
  await expect(detail.locator('.detail-native')).toHaveText('霜月の恋歌');
  await expect(detail.locator('.detail-aliases')).toContainText('霜月之恋');
  await expect(detail.locator('.detail-studios')).toHaveText('制作霜月工房');
  await expect(detail.locator('.detail-studios-label')).toHaveText('制作');
  expect(await detail.locator('.detail-genre-tags .detail-genre-tag').allTextContents()).toEqual([
    '恋爱',
    '奇幻',
  ]);
  await expect(detail.locator('.detail-sched-note')).toHaveText(NO_AIR);

  const fields = detail.locator('.detail-fields');
  await expect(fields.locator('dt', { hasText: '本周播出时间' })).toHaveCount(0);
  await expect(fields).not.toContainText('本周播出时间');
  await expect(fields).not.toContainText('第 ');
  await expect(fields).not.toContainText('2026.12');
  await expect(detail.locator('time')).toHaveCount(0);
  expect(await fields.locator('dt').allTextContents()).toEqual([
    '状态',
    '评分',
    '总话数',
    '单集时长',
    '开播季',
    '开播日',
  ]);
  const statusField = fields.locator('.detail-field').filter({ hasText: '状态' });
  await expect(statusField.locator('.ef-state')).toHaveText('已完结');
  await expect(fields.locator('.detail-field').filter({ hasText: '评分' }).locator('dd')).toHaveText('8.6');
  await expect(fields.locator('.detail-field').filter({ hasText: '总话数' }).locator('dd')).toHaveText('共 12 话');
  await expect(fields.locator('.detail-field').filter({ hasText: '开播日' }).locator('dd')).toHaveText('2026.10.04');
  await expect(detail.locator('.detail-desc-text')).toHaveText(
    '中文简介：霜月下的恋歌，讲述一段温柔的告别。',
  );
  await expect(detail.locator('details.detail-desc-original')).toHaveCount(1);
  await expect(detail.locator('.detail-desc-original-text')).toHaveText(
    'English synopsis: a tender farewell under the frost moon.',
  );
  await expect(detail.locator('.detail-desc-source')).toHaveCount(0);
  await expect(detail.getByText('简介来源', { exact: false })).toHaveCount(0);
  await expect(detail.locator('.detail-actions').getByRole('link', { name: '在 AniList 查看' })).toHaveAttribute(
    'href',
    'https://anilist.co/anime/990101',
  );
  await expect(detail.locator('.detail-actions').getByRole('button', { name: '关闭', exact: true })).toHaveCount(0);

  await detail.locator('.detail-close').click();
  await expect(detail).toHaveCount(0);
  await expect(row).toBeFocused();

  // 排期作品（周六 810001：评分/话数/时长均缺失）：有「本周播出时间」与 <time>，缺失字段整行隐藏且不写占位词
  await page
    .getByRole('group', { name: '按星期筛选' })
    .getByRole('button', { name: '周六 12.19，12 次更新，今天', exact: true })
    .click();
  await expect(weekRows(page)).toHaveCount(12);
  await weekRows(page).first().click();
  const schedDetail = dialog(page);
  await expect(schedDetail).toBeVisible();
  await expect(schedDetail.locator('.detail-eyebrow')).toHaveText('// DETAILS');
  await expect(schedDetail.locator('.detail-sched-note')).toHaveCount(0);
  const schedFields = schedDetail.locator('.detail-fields');
  const broadcast = schedFields.locator('.detail-field').first();
  await expect(broadcast.locator('dt')).toHaveText('本周播出时间');
  await expect(broadcast.locator('time')).toHaveCount(1);
  await expect(broadcast.locator('dd')).toContainText('第 1 话');
  const labels = await schedFields.locator('dt').allTextContents();
  expect(labels).not.toContain('评分');
  expect(labels).not.toContain('总话数');
  expect(labels).not.toContain('单集时长');
  await expect(schedDetail).not.toContainText('未标注');
  await expect(schedDetail).not.toContainText('暂无评分');
  await expect(schedDetail).not.toContainText('全话数未定');
  await page.keyboard.press('Escape');
  await expect(schedDetail).toHaveCount(0);

  // 排期作品 810002（84 → 8.4、24 话 → 共 24 话）：有值字段格式正确
  await search(page, '药屋');
  await weekRows(page).first().click();
  const ratedDetail = dialog(page);
  await expect(ratedDetail).toBeVisible();
  const ratedFields = ratedDetail.locator('.detail-fields');
  await expect(ratedFields.locator('.detail-field').filter({ hasText: '评分' }).locator('dd')).toHaveText('8.4');
  await expect(ratedFields.locator('.detail-field').filter({ hasText: '总话数' }).locator('dd')).toHaveText('共 24 话');
  await page.keyboard.press('Escape');
  await expect(ratedDetail).toHaveCount(0);
});

test('[T12-CATALOG-FOLLOW] 目录行追番后侧栏显示中文名与「本周无待播」，可看详情且取消后消失', async ({
  page,
}) => {
  await openFixed(page, makeCatalogBody());
  await search(page, '霜月');
  const followBtn = catalogItems(page).first().locator('.sched-follow-btn');
  await expect(followBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(followBtn).toHaveAttribute('aria-label', '追番：霜月恋歌');
  await followBtn.click();
  await expect(followBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(followBtn).toHaveAttribute('aria-label', '取消追番：霜月恋歌');
  await expect(followBtn).toHaveText('已追');
  expect(await page.evaluate(() => window.localStorage.getItem('hoso-follows'))).toBe('[990101]');

  const panel = page.locator('#follows');
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 1 部');
  await expect(panel.locator('.hoso-follow-list li')).toHaveCount(1);
  const openBtn = panel.locator('.hoso-follow-open');
  await expect(openBtn).toHaveAttribute('aria-label', '查看详情：霜月恋歌，本周无待播');
  await expect(openBtn.locator('.hoso-follow-title')).toHaveText('霜月恋歌');
  await expect(openBtn.locator('.hoso-follow-meta')).toHaveText('本周无待播');

  await openBtn.click();
  const detail = dialog(page);
  await expect(detail).toBeVisible();
  await expect(detail.locator('#detail-title')).toHaveText('霜月恋歌');
  await expect(detail.locator('.detail-sched-note')).toHaveText(NO_AIR);
  await expect(detail.locator('.detail-fields dt', { hasText: '本周播出时间' })).toHaveCount(0);
  await detail.locator('.detail-close').click();
  await expect(detail).toHaveCount(0);

  const cancelBtn = panel.locator('.hoso-follow-cancel');
  await expect(cancelBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(cancelBtn).toHaveAttribute('aria-label', '取消追番：霜月恋歌');
  await cancelBtn.click();
  await expect(panel.locator('.hoso-side-count')).toHaveText('已追 0 部');
  await expect(panel.locator('.hoso-follow-list')).toHaveCount(0);
  await expect(panel.locator('.hoso-follow-empty')).toBeVisible();
  expect(await page.evaluate(() => window.localStorage.getItem('hoso-follows'))).toBe('[]');
  await expect(catalogItems(page).first().locator('.sched-follow-btn')).toHaveAttribute('aria-pressed', 'false');
});

test('[T12-CATALOG-GENRE] 类型筛选作用于目录命中，本周 0 命中但目录有命中时不显示空态', async ({
  page,
}) => {
  await openFixed(page, makeCatalogBody());
  const genres = page.getByRole('group', { name: '按类型筛选' });
  await genres.locator('button.hoso-genre-more').click();
  const railOrDayButton = (p: Page) =>
    p
      .getByRole('group', { name: '按星期筛选' })
      .getByRole('button', { name: '周六 12.19，12 次更新，今天', exact: true });

  // 先选「机甲」（周六 1 条），再搜索「药屋」：本周 0 命中，但目录有 1 条机甲命中 → 不出空态，计数仍显示本周 0 / 其他 1
  await genres.getByRole('button', { name: '机甲，1 条', exact: true }).click();
  await search(page, '药屋');
  await expect(weekRows(page)).toHaveCount(0);
  await expect(group(page)).toHaveCount(1);
  await expect(page.locator('.hoso-sched-count')).toHaveText('本周 0 / 其他 1');
  await expect(group(page).locator('#catalog-group-title')).toHaveText(catalogTitle(1));
  await expect(catalogRows(page)).toHaveCount(1);
  await expect(catalogRows(page).first().locator('.sched-title')).toHaveText('药屋外传');
  await expect(page.locator('.hoso-empty')).toHaveCount(0);
  await expect(page.locator('.sched-cols')).toHaveCount(0);

  // 同一搜索下改选「悬疑」：本周 3 条 + 目录仅「药屋谜案」，验证类型同时作用于目录
  await genres.getByRole('button', { name: '悬疑，3 条', exact: true }).click();
  await expect(weekRows(page)).toHaveCount(3);
  await expect(page.locator('.hoso-sched-count')).toHaveText('本周 3 / 其他 1');
  await expect(group(page).locator('#catalog-group-title')).toHaveText(catalogTitle(1));
  await expect(catalogRows(page)).toHaveCount(1);
  await expect(catalogRows(page).first().locator('.sched-title')).toHaveText('药屋谜案');
  await expect(page.locator('.hoso-empty')).toHaveCount(0);

  // 取消类型：目录恢复两条命中
  await genres.getByRole('button', { name: '悬疑，3 条', exact: true }).click();
  await expect(group(page).locator('#catalog-group-title')).toHaveText(catalogTitle(2));
  await expect(page.locator('.hoso-sched-count')).toHaveText('本周 3 / 其他 2');
  await expect(catalogRows(page)).toHaveCount(2);

  // search-genre-empty：先在周六选「机甲」（周六机甲 1 条），再搜索「霜月」使本周 0 命中且目录也 0 命中
  await railOrDayButton(page).click();
  await genres.getByRole('button', { name: '机甲，1 条', exact: true }).click();
  await search(page, '霜月');
  const empty = page.locator('.hoso-empty');
  await expect(empty).toHaveAttribute('data-empty-key', 'search-genre-empty');
  await expect(empty.locator('.hoso-empty-msg')).toHaveText('没有找到同时符合「霜月」和「机甲」的作品。');
  await expect(empty.locator('.hoso-empty-action')).toHaveCount(2);
  const primaryAction = empty.getByRole('button', { name: '清除类型，保留搜索', exact: true });
  await expect(primaryAction).toBeVisible();
  await expect(primaryAction).toHaveClass(/\bgo\b/);
  await expect(page.locator('.hoso-sched-count')).toHaveText('本周 0 / 其他 0');

  await watchLiveRegion(page);
  // 主按钮：清除类型、保留搜索词，仍在搜索模式
  await primaryAction.click();
  await expect(page.locator('input[type="search"]')).toHaveValue('霜月');
  await expect(page.locator('#schedule-title')).toHaveText('搜索结果');
  await expect(page.locator('.hoso-sched-eyebrow')).toHaveText(SEARCH_EYEBROW);
  await expect(genres.getByRole('button', { name: '全部，0 条', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(group(page).locator('#catalog-group-title')).toHaveText(catalogTitle(1));
  await expect(page.locator('.hoso-empty')).toHaveCount(0);
  await expect
    .poll(async () => (await readLiveSequence(page)).at(-1) ?? '')
    .toBe('已取消类型筛选，搜索「霜月」共 0 次更新');

  // 次按钮：回到周六重新构造「机甲 + 霜月」空态，点「清空全部」退出搜索回到按日模式
  await railOrDayButton(page).click();
  await genres.getByRole('button', { name: '机甲，1 条', exact: true }).click();
  await search(page, '霜月');
  await expect(empty).toHaveAttribute('data-empty-key', 'search-genre-empty');
  const clearAllAction = empty.getByRole('button', { name: '清空全部', exact: true });
  await expect(clearAllAction).toBeVisible();
  await expect(clearAllAction).not.toHaveClass(/\bgo\b/);
  await clearAllAction.click();
  await expect(page.locator('input[type="search"]')).toHaveValue('');
  await expect(page.locator('#schedule-title')).toHaveText('周六更新');
  await expect(weekRows(page)).toHaveCount(12);
  await expect(group(page)).toHaveCount(0);
  await expect(genres.getByRole('button', { name: '全部，12 条', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.hoso-empty')).toHaveCount(0);
  await expect
    .poll(async () => (await readLiveSequence(page)).at(-1) ?? '')
    .toBe('已清除搜索与筛选，回到周六，12 次更新');
});

test('[T12-CATALOG-STATUS-START] 目录状态映射/未知状态无徽标、无 startDate 显示开播日未定、类型最多 2 个', async ({
  page,
}) => {
  expect(formatCatalogStatus('FINISHED')).toBe('已完结');
  expect(formatCatalogStatus('RELEASING')).toBe('连载中');
  expect(formatCatalogStatus('NOT_YET_RELEASED')).toBe('未开播');
  expect(formatCatalogStatus('CANCELLED')).toBe('已取消');
  expect(formatCatalogStatus('HIATUS')).toBe('暂停');
  expect(formatCatalogStatus('SOME_FUTURE_STATUS')).toBe('');
  expect(formatCatalogStatus('')).toBe('');
  expect(formatCatalogStatus(null)).toBe('');
  expect(formatCatalogStatus(undefined)).toBe('');

  const body = makeCatalogBody();
  const base = body.items[0];
  body.catalog = [
    ...(body.catalog ?? []),
    stripScheduleFields(base, {
      mediaId: 990301,
      title: '状态验证未知',
      status: 'SOME_FUTURE_STATUS',
      startDate: null,
      genres: ['剧情', '悬疑', '奇幻'],
      averageScore: null,
      cover: null,
    }),
    stripScheduleFields(base, {
      mediaId: 990302,
      title: '状态验证空值',
      status: '',
      startDate: null,
      genres: [],
      averageScore: null,
      cover: null,
    }),
    stripScheduleFields(base, {
      mediaId: 990303,
      title: '状态验证未播',
      status: 'NOT_YET_RELEASED',
      startDate: '2027-01-08',
      genres: ['科幻', '冒险'],
      averageScore: 82,
      cover: null,
    }),
  ];
  await openFixed(page, body);
  await search(page, '状态验证');
  await expect(catalogRows(page)).toHaveCount(3);

  // 未知状态：无徽标、不直出英文，sr-only 描述仍为「本周无排期」
  const unknownRow = catalogRows(page).nth(0);
  await expect(unknownRow.locator('.ef-state')).toHaveCount(0);
  await expect(unknownRow).not.toContainText('SOME_FUTURE_STATUS');
  const unknownDescId = (await unknownRow.getAttribute('aria-describedby'))!;
  await expect(page.locator(`[id="${unknownDescId}"]`)).toHaveText(NO_AIR);
  await expect(unknownRow.locator('.sched-start-date')).toHaveCount(0);
  await expect(unknownRow.locator('.sched-episode')).toHaveText('开播日未定');
  await expect(unknownRow.locator('.sched-meta')).toHaveText('剧情 / 悬疑');
  await expect(unknownRow.locator('.sched-time-catalog')).not.toContainText(NO_AIR);

  // 空状态值 + 无类型无评分：meta 为空串，不出现多余分隔符
  const emptyRow = catalogRows(page).nth(1);
  await expect(emptyRow.locator('.ef-state')).toHaveCount(0);
  await expect(emptyRow.locator('.sched-meta')).toHaveText('');
  await expect(emptyRow.locator('.sched-episode')).toHaveText('开播日未定');

  // 已知状态 + 有日期 + 评分：01.08 开播、未开播徽标、2 个类型 / 8.2
  const releasingRow = catalogRows(page).nth(2);
  await expect(releasingRow.locator('.ef-state')).toHaveText('未开播');
  await expect(releasingRow.locator('.sched-start-date')).toHaveText('01.08');
  await expect(releasingRow.locator('.sched-start-date')).toHaveAttribute('dateTime', '2027-01-08');
  await expect(releasingRow.locator('.sched-episode')).toHaveText('开播');
  await expect(releasingRow.locator('.sched-meta')).toHaveText('科幻 / 冒险 / 8.2');
});

test('[T12-SELECT-DAY-GENRE] 点日期退出搜索保留 genre、live 播报过滤后次数；genre-empty 清除类型', async ({
  page,
}) => {
  await openFixed(page, makeCatalogBody());
  const rail = page.getByRole('group', { name: '按星期筛选' });
  const genres = page.getByRole('group', { name: '按类型筛选' });
  await genres.locator('button.hoso-genre-more').click();

  // 搜索「药屋」（3 条均为悬疑）并选「悬疑」，点周三 → 保留悬疑过滤，周三悬疑 2 条
  await search(page, '药屋');
  await genres.getByRole('button', { name: '悬疑，3 条', exact: true }).click();
  await watchLiveRegion(page);
  await rail.getByRole('button', { name: '周三 12.16，13 次更新', exact: true }).click();
  await expect(page.locator('#schedule-title')).toHaveText('周三更新');
  await expect(page.locator('.hoso-sched-eyebrow')).toHaveText('// WED 12.16');
  await expect(page.locator('input[type="search"]')).toHaveValue('');
  await expect(group(page)).toHaveCount(0);
  await expect(genres.getByRole('button', { name: '悬疑，2 条', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(weekRows(page)).toHaveCount(2);
  await expect(page.locator('.hoso-sched-count')).toHaveText('2 次');
  await expect
    .poll(async () => (await readLiveSequence(page)).at(-1) ?? '')
    .toBe('已切换到周三，已筛选「悬疑」，2 次更新');

  // 在周三把已选「悬疑」换成「机甲」（周三机甲 2 条），再切到周四（11 条总更新，0 条机甲）→ 保留机甲触发 genre-empty
  await genres.getByRole('button', { name: '机甲，2 条', exact: true }).click();
  await expect(genres.getByRole('button', { name: '机甲，2 条', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await rail.getByRole('button', { name: '周四 12.17，11 次更新', exact: true }).click();
  await expect(page.locator('#schedule-title')).toHaveText('周四更新');
  const genreEmpty = page.locator('.hoso-empty');
  await expect(genreEmpty).toHaveAttribute('data-empty-key', 'genre-empty');
  await expect(genreEmpty.locator('.hoso-empty-msg')).toHaveText('周四没有「机甲」类型的更新。');
  await expect(weekRows(page)).toHaveCount(0);
  await expect
    .poll(async () => (await readLiveSequence(page)).at(-1) ?? '')
    .toBe('已切换到周四，已筛选「机甲」，0 次更新');

  await genreEmpty.getByRole('button', { name: '清除类型筛选', exact: true }).click();
  await expect(weekRows(page)).toHaveCount(11);
  await expect(genres.getByRole('button', { name: '全部，11 条', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.hoso-empty')).toHaveCount(0);
  await expect
    .poll(async () => (await readLiveSequence(page)).at(-1) ?? '')
    .toBe('已取消类型筛选，周四共 11 次更新');
});

test('[T12-CATALOG-LEGACY] 响应无 catalog 字段时页面零报错、按日列表正常、搜索退化为仅本周', async ({
  page,
}) => {
  const errors: string[] = [];
  const body = makeCatalogBody(false);
  expect(body.catalog).toBeUndefined();
  await openFixed(page, body, (message) => errors.push(message));

  await expect(weekRows(page)).toHaveCount(12);
  await expect(group(page)).toHaveCount(0);

  await search(page, '药屋');
  await expect(weekRows(page)).toHaveCount(3);
  await expect(group(page)).toHaveCount(0);
  await expect(page.locator('.hoso-sched-count')).toHaveText('本周 3 / 其他 0');
  await expect(page.locator('.hoso-empty')).toHaveCount(0);

  await search(page, '霜月');
  await expect(weekRows(page)).toHaveCount(0);
  await expect(group(page)).toHaveCount(0);
  await expect(page.locator('.hoso-empty')).toHaveAttribute('data-empty-key', 'search-empty');

  await page
    .getByRole('group', { name: '按星期筛选' })
    .getByRole('button', { name: '周三 12.16，13 次更新', exact: true })
    .click();
  await expect(weekRows(page)).toHaveCount(13);
  await expect(page.locator('.hoso-sched-count')).toHaveText('13 次');
  expect(errors).toEqual([]);
});

test('[T12-CATALOG-A11Y] 390/720/1440 无横向溢出、目录行按钮 ≥44px、不嵌套 button、控制台 0 错误', async ({
  page,
}) => {
  const errors: string[] = [];
  await openFixed(page, makeCatalogBody(), (message) => errors.push(message));
  await search(page, '霜月');

  for (const width of [390, 720, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(catalogRows(page)).toHaveCount(1);
    await expectNoHorizontalOverflow(page);
    const nested = await page.locator('.sched-row button').count();
    expect(nested, `width=${width}`).toBe(0);
    const buttons = catalogItems(page).first().locator('button');
    const boxes = await buttons.evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect),
    );
    expect(boxes.length, `width=${width}`).toBe(2);
    for (const box of boxes) {
      expect(box.width, `width=${width}`).toBeGreaterThanOrEqual(44);
      expect(box.height, `width=${width}`).toBeGreaterThanOrEqual(44);
    }
    const followBox = await catalogItems(page).first().locator('.sched-follow-btn').boundingBox();
    expect(Math.abs(followBox!.width - (width <= 720 ? 73.6 : 84))).toBeLessThan(1);
    const follow = catalogItems(page).first().locator('.sched-follow-btn');
    await expect(follow).toHaveAttribute('aria-pressed', 'false');
    await expect(follow).toHaveAttribute('aria-label', '追番：霜月恋歌');
  }

  expect(errors).toEqual([]);
});
