import { test, expect, type Page, type Route } from '@playwright/test';

import {
  FIXTURE_NOWS,
  makeRuntimeBody as makeRuntimeBodyRaw,
  makeScheduleDoc as makeScheduleDocRaw,
} from '../../test/fixtures/schedule-fixtures.js';
import { filterSearch } from '../../shared/search.js';
import { sortItems } from '../../shared/airing.js';
import type { CatalogItem, ScheduleItem, ScheduleResponse } from '../../src/types';
import { expectNoHorizontalOverflow } from './helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */
const makeScheduleDoc = makeScheduleDocRaw as (options?: { name?: string }) => any;
const makeRuntimeBody = makeRuntimeBodyRaw as (
  doc: any,
  options?: { nowIso?: string },
) => ScheduleResponse;

/**
 * Task 12 当季作品目录搜索 E2E（离线夹具：page.route 拦截 /api/schedule，封面走本地 PNG）。
 * - [T12-CATALOG-SEARCH] 中文名/原名/别名命中目录分组、顺序不变、mediaId 去重
 * - [T12-CATALOG-DETAIL] 目录详情首行「本周无排期」、状态「已完结」、中文简介、无伪造时间
 * - [T12-CATALOG-FOLLOW] 目录追番、侧栏「本周无待播」、点开详情、取消追番
 * - [T12-CATALOG-GENRE] 类型筛选作用于目录命中；本周 0 命中但目录有命中时不显示空态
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
const SEARCH_EYEBROW = '// SEARCH / 当季';
const SEARCH_SUB = '搜索范围为当季作品目录；点击任意日期退出搜索';
const NO_AIR = '本周无排期';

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
  await page.route(GET_PATTERN, async (route) => {
    if (route.request().method() === 'GET') await json(route, 200, body);
    else await route.fulfill({ status: 405, body: '' });
  });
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
    await expect(page.locator('.hoso-sched-sub')).toHaveText(SEARCH_SUB);
    await expect(weekRows(page)).toHaveCount(0);
    await expect(group(page)).toHaveCount(1);
    await expect(group(page).locator('.hoso-catalog-eyebrow')).toHaveText(CATALOG_EYEBROW);
    await expect(group(page).locator('#catalog-group-title')).toHaveText('本季其他作品 · 本周无排期（1 部）');
    await expect(catalogRows(page)).toHaveCount(1);
    await expect(catalogRows(page).first().locator('.sched-title')).toHaveText('霜月恋歌');
    await expect(catalogRows(page).first().locator('.sched-no-air')).toHaveText(NO_AIR);
    await expect(catalogRows(page).first().locator('.ef-state')).toHaveText('已完结');
    await expect(page.locator('.hoso-empty')).toHaveCount(0);
  }

  // 本周命中顺序与 filterSearch 保持一致；目录命中只落在下方分组且 mediaId 不重复
  await search(page, '药屋');
  const hits = filterSearch(sortItems(body.items), '药屋');
  expect(hits).toHaveLength(3);
  await expect(weekRows(page)).toHaveCount(hits.length);
  for (let i = 0; i < hits.length; i += 1) {
    await expect(weekRows(page).nth(i).locator('.sched-title')).toHaveText(hits[i].title);
  }
  await expect(group(page).locator('#catalog-group-title')).toHaveText('本季其他作品 · 本周无排期（2 部）');
  await expect(catalogRows(page)).toHaveCount(2);
  await expect(catalogRows(page).nth(0).locator('.sched-title')).toHaveText('药屋外传');
  await expect(catalogRows(page).nth(1).locator('.sched-title')).toHaveText('药屋谜案');
  const weekTitles = await weekRows(page).locator('.sched-title').allTextContents();
  const catalogTitles = await catalogRows(page).locator('.sched-title').allTextContents();
  expect(weekTitles).toEqual(hits.map((item) => item.title));
  expect(catalogTitles).toEqual(['药屋外传', '药屋谜案']);
  expect(catalogTitles.filter((title) => weekTitles.includes(title))).toEqual([]);
  // 目录行 mediaId 与本周条目不重复：点开目录行核对详情 #mediaId
  await catalogRows(page).first().click();
  await expect(dialog(page).locator('.detail-eyebrow')).toHaveText('// ANIME FILE / #990201');
  expect(hits.some((item) => item.mediaId === 990201)).toBe(false);
  await dialog(page).locator('.detail-actions').getByRole('button', { name: '关闭', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);

  // 与本周同 mediaId 的目录条目被去重：独有别名「药屋特别篇」不得凭空多出一行目录
  await search(page, '药屋特别篇');
  await expect(weekRows(page)).toHaveCount(0);
  await expect(group(page)).toHaveCount(0);
  await expect(page.locator('.hoso-empty')).toHaveAttribute('data-empty-key', 'search-empty');

  // 点击任意日期退出搜索，目录分组消失
  await page
    .getByRole('group', { name: '按星期筛选' })
    .getByRole('button', { name: '周六 12.19，12 条更新，今天', exact: true })
    .click();
  await expect(page.locator('#schedule-title')).toHaveText('周六更新');
  await expect(group(page)).toHaveCount(0);
  await expect(weekRows(page)).toHaveCount(12);
});

test('[T12-CATALOG-DETAIL] 目录详情首行「本周无排期」、状态「已完结」、中文简介、无伪造播出时间', async ({
  page,
}) => {
  await openFixed(page, makeCatalogBody());
  await search(page, '霜月');
  const row = catalogRows(page).first();
  await row.click();

  const detail = dialog(page);
  await expect(detail).toBeVisible();
  await expect(detail.locator('.detail-eyebrow')).toHaveText('// ANIME FILE / #990101');
  await expect(detail.locator('#detail-title')).toHaveText('霜月恋歌');
  await expect(detail.locator('.detail-native')).toHaveText('霜月の恋歌');
  await expect(detail.locator('.detail-aliases')).toContainText('霜月之恋');
  const fields = detail.locator('.detail-fields');
  const firstField = fields.locator('.detail-field').first();
  await expect(firstField.locator('dt')).toHaveText('本周播出时间');
  await expect(firstField.locator('dd')).toHaveText(NO_AIR);
  await expect(firstField.locator('time')).toHaveCount(0);
  await expect(fields).not.toContainText('第 ');
  await expect(fields).not.toContainText('2026.12');
  await expect(detail.locator('time')).toHaveCount(0);
  await expect(fields.locator('.detail-field').nth(1).locator('dt')).toHaveText('状态');
  await expect(fields.locator('.detail-field').nth(1).locator('.ef-state')).toHaveText('已完结');
  await expect(detail.locator('.detail-desc-text')).toHaveText(
    '中文简介：霜月下的恋歌，讲述一段温柔的告别。',
  );
  await expect(detail.locator('details.detail-desc-original')).toHaveCount(1);
  await expect(detail.locator('.detail-desc-original-text')).toHaveText(
    'English synopsis: a tender farewell under the frost moon.',
  );
  await expect(detail.locator('.detail-desc-source')).toHaveText('简介来源：自译');
  await expect(detail.locator('.detail-actions').getByRole('link', { name: '在 AniList 查看' })).toHaveAttribute(
    'href',
    'https://anilist.co/anime/990101',
  );

  await detail.locator('.detail-actions').getByRole('button', { name: '关闭', exact: true }).click();
  await expect(detail).toHaveCount(0);
  await expect(row).toBeFocused();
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
  await expect(detail.locator('.detail-fields .detail-field').first().locator('dd')).toHaveText(NO_AIR);
  await detail.locator('.detail-actions').getByRole('button', { name: '关闭', exact: true }).click();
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

  // 先选「机甲」（周六 1 条），再搜索「药屋」：本周 0 命中，但目录有 1 条机甲命中 → 不出空态
  await genres.getByRole('button', { name: '机甲，1 条', exact: true }).click();
  await search(page, '药屋');
  await expect(weekRows(page)).toHaveCount(0);
  await expect(group(page)).toHaveCount(1);
  await expect(group(page).locator('#catalog-group-title')).toHaveText('本季其他作品 · 本周无排期（1 部）');
  await expect(catalogRows(page)).toHaveCount(1);
  await expect(catalogRows(page).first().locator('.sched-title')).toHaveText('药屋外传');
  await expect(page.locator('.hoso-empty')).toHaveCount(0);
  await expect(page.locator('.sched-cols')).toHaveCount(0);

  // 同一搜索下改选「悬疑」：本周 3 条 + 目录仅「药屋谜案」，验证类型同时作用于目录
  await genres.getByRole('button', { name: '悬疑，3 条', exact: true }).click();
  await expect(weekRows(page)).toHaveCount(3);
  await expect(group(page).locator('#catalog-group-title')).toHaveText('本季其他作品 · 本周无排期（1 部）');
  await expect(catalogRows(page)).toHaveCount(1);
  await expect(catalogRows(page).first().locator('.sched-title')).toHaveText('药屋谜案');
  await expect(page.locator('.hoso-empty')).toHaveCount(0);

  // 取消类型：目录恢复两条命中
  await genres.getByRole('button', { name: '悬疑，3 条', exact: true }).click();
  await expect(group(page).locator('#catalog-group-title')).toHaveText('本季其他作品 · 本周无排期（2 部）');
  await expect(catalogRows(page)).toHaveCount(2);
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
  await expect(page.locator('.hoso-empty')).toHaveCount(0);

  await search(page, '霜月');
  await expect(weekRows(page)).toHaveCount(0);
  await expect(group(page)).toHaveCount(0);
  await expect(page.locator('.hoso-empty')).toHaveAttribute('data-empty-key', 'search-empty');

  await page
    .getByRole('group', { name: '按星期筛选' })
    .getByRole('button', { name: '周三 12.16，13 条更新', exact: true })
    .click();
  await expect(weekRows(page)).toHaveCount(13);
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
    const follow = catalogItems(page).first().locator('.sched-follow-btn');
    await expect(follow).toHaveAttribute('aria-pressed', 'false');
    await expect(follow).toHaveAttribute('aria-label', '追番：霜月恋歌');
  }

  expect(errors).toEqual([]);
});
