import { test, expect, type Locator, type Page, type Route } from '@playwright/test';

import {
  FIXTURE_NOWS,
  makeRuntimeBody as makeRuntimeBodyRaw,
  makeScheduleDoc as makeScheduleDocRaw,
} from '../../test/fixtures/schedule-fixtures.js';
import type { CatalogItem, ScheduleItem, ScheduleResponse } from '../../src/types';

// 夹具 JS 工厂的 nowIso 默认参数会被 TS 推断为单一字面量；E2E 需要任意 nowIso，故收窄为显式签名。
/* eslint-disable @typescript-eslint/no-explicit-any */
const makeScheduleDoc = makeScheduleDocRaw as (options?: { name?: string }) => any;
const makeRuntimeBody = makeRuntimeBodyRaw as (
  doc: any,
  options?: {
    nowIso?: string;
    isStale?: boolean;
    lastError?: { code: string; message: string } | null;
    refreshing?: boolean;
    manualCooldownSec?: number;
    manualRefreshAvailableAt?: string | null;
    authRequired?: boolean;
    lastAttemptAt?: string | null;
  },
) => ScheduleResponse;

/**
 * Task 10 弹窗 / 全量 UI 状态机 / 跨周轮询 / 减少动效 E2E（全部离线：page.route 拦截 /api/*，夹具仅测试数据）。
 * - [T10-DETAIL] 详情稀疏字段表、类型标签/工作室、简介直出与外链安全、断点、焦点锁与回焦
 * - [T10-DETAIL-CATALOG] 目录作品详情「本周无排期」小注与未知状态/空字段行省略
 * - [T10-REFRESH-OK] 手动更新后台直接 POST 不弹窗、同周数据替换、toast+live 播报、ef-done 脉冲与冷却归零不自动 POST
 * - [T10-REFRESH-FAIL] 后台失败自动弹错误详情、黄旗清洗文案、冷却重试原地切 working；关闭后台继续并以新周完成
 * - [T10-REFRESH-DISMISS] working 中手动关窗后请求继续且顶栏仍忙；随后失败不强开弹窗只出轻 toast
 * - [T10-AUTH] authRequired 口令弹窗精简结构、401 黄旗改正且保留输入、working 视图、成功自动关窗与冷却
 * - [T10-INIT] 无缓存 202→202→200（200ms 内不闪骨架、2s 轮询）；503 单按钮重试先 GET 恢复或再 POST
 * - [T10-ROLLOVER] 周一 00:00 后旧周 200/202 不改列表，匹配新周后重置今天；15s 超时停止轮询并出新文案黄旗
 * - [T10-RM] prefers-reduced-motion：后台刷新无弹窗 toast 无动画；口令 working 静态 24 格（前 6 格黄）+「正在更新」
 * - [T10-FIX-BUSY] 冻结 meta.refreshing:true 的 200 快照不产生永久忙碌态；后台忙碌只由客户端 working 驱动且无黄旗
 * - [T10-FIX-ROLLOVER-REFRESH] 跨周等待期间手动更新返回旧周：冻结 UI 不变，仍按成功收尾且轮询继续
 * - [T10-DESC-ZH] 中文简介优先、英文折叠、只有英文直出、无来源段落、双空整块不渲染
 */

test.describe.configure({ timeout: 180_000 });

const GET_PATTERN = '**/api/schedule';
const POST_PATTERN = '**/api/refresh';
const COVER_PATTERN = /^https:\/\/s4\.anilist\.co\//;
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

type Gate = { promise: Promise<void>; release: () => void };

function makeGate(): Gate {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function json(route: Route, status: number, body: unknown): Promise<void> {
  return route.fulfill({
    status,
    contentType: 'application/json',
    headers: { 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
  });
}

function errorBody(code: string, message: string, extra: Record<string, unknown> = {}) {
  return {
    error: {
      code,
      message,
      runId: 'run-e2e',
      attemptedAt: '2026-12-19T11:00:00.000Z',
      ...extra,
    },
  };
}

async function mockCovers(page: Page): Promise<void> {
  await page.route(COVER_PATTERN, async (route) => {
    await route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG });
  });
}

/** 固定浏览器时钟（Date.now 恒定、定时器真实运行）并打开页面。 */
async function openFixed(page: Page, nowIso: string, body: unknown): Promise<void> {
  await mockCovers(page);
  await page.clock.setFixedTime(new Date(nowIso));
  await page.route(GET_PATTERN, async (route) => {
    if (route.request().method() === 'GET') await json(route, 200, body);
    else await route.fulfill({ status: 405, body: '' });
  });
  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
}

/** 安装可控时钟并暂停（页面 JS 定时器只在 runFor 时触发）。 */
async function openPaused(page: Page, nowIso: string): Promise<void> {
  await page.clock.install({ time: new Date(nowIso) });
  await page.clock.pauseAt(new Date(nowIso));
}

function readyBody(
  nowIso: string = FIXTURE_NOWS.ready,
  options: Parameters<typeof makeRuntimeBody>[1] = {},
): ScheduleResponse {
  return makeRuntimeBody(makeScheduleDoc({ name: 'ready' }), { nowIso, ...options });
}

function globalNotice(page: Page) {
  return page.locator('.hoso-sched-col .ef-notice');
}

function rows(page: Page) {
  return page.locator('.sched-list .sched-row');
}

/** 按 dt 精确文本定位对应字段容器（避免子串或相邻行串扰）。 */
function detailField(dialog: Locator, label: string) {
  return dialog.locator('.detail-field').filter({
    has: dialog.page().locator('dt', { hasText: new RegExp(`^${label}$`) }),
  });
}

function installDoneObserver(page: Page): Promise<void> {
  return page.evaluate(() => {
    const btn = document.querySelector('.hoso-refresh-btn');
    if (!btn) throw new Error('缺少命令栏更新按钮');
    const store = window as unknown as { __hosoDone: number };
    store.__hosoDone = 0;
    new MutationObserver(() => {
      if (btn.classList.contains('ef-done')) store.__hosoDone += 1;
    }).observe(btn, { attributes: true, attributeFilter: ['class'] });
  });
}

test('[T10-DETAIL] 详情稀疏字段表、类型标签/工作室、简介直出与外链安全、断点、焦点锁与回焦', async ({
  page,
}) => {
  const body = readyBody();
  const fallbackItem = body.items.find((item) => item.mediaId === 810002)!;
  fallbackItem.bangumiUrl = null;
  fallbackItem.bangumiId = null;
  const satItems = body.items
    .filter((item) => item.weekday === 6)
    .sort((a, b) => a.airingAt - b.airingAt);
  const blankItem = satItems[0];
  expect(blankItem.mediaId).toBe(810001);
  expect(blankItem.cover).toBeNull();
  expect(blankItem.averageScore).toBeNull();
  expect(blankItem.description).toBe('');
  expect(blankItem.descriptionZh).toBe('');
  expect(blankItem.episodes).toBeNull();
  expect(blankItem.duration).toBeNull();

  await openFixed(page, FIXTURE_NOWS.ready, body);
  const listRows = rows(page);
  await expect(listRows).toHaveCount(12);

  // 键盘 Enter 打开第一条（空字段夹具）
  const firstRow = listRows.nth(0);
  await firstRow.focus();
  await expect(firstRow).toBeFocused();
  await page.keyboard.press('Enter');

  const dialog = page.locator('dialog.detail-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('open', '');
  expect(await dialog.evaluate((el) => (el as HTMLDialogElement).matches(':modal'))).toBe(true);

  // 打开时锁 body 滚动；初始焦点落在右上角关闭按钮
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden');
  const closeBtn = dialog.getByRole('button', { name: '关闭详情' });
  await expect(closeBtn).toHaveClass(/detail-close/);
  await expect(closeBtn).toHaveText('关闭');
  await expect(closeBtn).toBeFocused();
  const closeBox = await closeBtn.boundingBox();
  expect(closeBox).not.toBeNull();
  expect(Math.round(closeBox!.width)).toBe(44);
  expect(Math.round(closeBox!.height)).toBe(44);

  // 眉标改为 // DETAILS，不再出现 ANIME FILE 或 #mediaId
  await expect(dialog.locator('.detail-eyebrow')).toHaveText('// DETAILS');
  const title = dialog.locator('#detail-title');
  await expect(title).toHaveText(blankItem.title);
  await expect(dialog.locator('.detail-native')).toHaveText(blankItem.titleNative);
  await expect(dialog.locator('.detail-native')).toHaveAttribute('lang', 'ja');
  await expect(dialog.locator('.detail-romaji')).toHaveText(blankItem.titleRomaji);
  await expect(dialog.locator('.detail-romaji')).toHaveAttribute('lang', 'en');
  await expect(dialog.locator('.detail-tri i')).toHaveCount(3);
  expect(await dialog.innerText()).not.toContain('ANIME FILE');
  expect(await dialog.innerText()).not.toContain('#810001');

  // 封面占位
  await expect(dialog.getByRole('img', { name: '暂无封面' })).toHaveCount(1);
  await expect(dialog.locator('img')).toHaveCount(0);

  // 字段表只渲染有值行：dt 精确集合与顺序
  const fields = dialog.locator('.detail-fields');
  expect(await fields.locator('dt').allTextContents()).toEqual([
    '本周播出时间',
    '状态',
    '开播季',
    '开播日',
  ]);
  await expect(detailField(dialog, '本周播出时间')).toContainText('2026.12.19 周六 09:00');
  await expect(detailField(dialog, '本周播出时间')).toContainText('第 1 话');
  await expect(detailField(dialog, '本周播出时间').locator('time')).toBeVisible();
  await expect(detailField(dialog, '状态').locator('dd')).toHaveText('已播出');
  await expect(detailField(dialog, '开播季').locator('dd')).toHaveText('2026 秋');
  await expect(detailField(dialog, '开播日').locator('dd')).toHaveText('2026.10.02');

  // 评分/总话数/单集时长/类型/制作公司不再是空值行或 dt 行
  for (const label of ['评分', '总话数', '单集时长', '类型', '制作公司']) {
    await expect(detailField(dialog, label)).toHaveCount(0);
  }
  // 类型与制作公司迁移到标签列表与工作室小字
  await expect(dialog.locator('.detail-genre-tags')).toHaveAttribute('aria-label', '作品类型');
  await expect(dialog.locator('.detail-genre-tag')).toHaveText(['日常']);
  await expect(dialog.locator('.detail-studios')).toContainText('长标题工房');
  await expect(dialog.locator('.detail-sched-note')).toHaveCount(0);
  // 绝无占位词与简介空态块
  const blankText = await dialog.innerText();
  for (const placeholder of [
    '未标注',
    '暂无评分',
    '全话数未定',
    '话数未定',
    '暂无简介',
    '暂无中文简介',
    '简介来源',
  ]) {
    expect(blankText).not.toContain(placeholder);
  }
  await expect(dialog.locator('.detail-desc')).toHaveCount(0);

  // 底部 .detail-actions：只有追番按钮 + AniList/Bangumi 外链；底部「关闭」按钮已删除
  const actions = dialog.locator('.detail-actions');
  await expect(actions.locator('a[href]')).toHaveCount(2);
  await expect(actions.locator('button')).toHaveCount(1);
  await expect(actions.getByRole('button', { name: '关闭', exact: true })).toHaveCount(0);
  await expect(dialog.locator('button')).toHaveCount(2);
  const anilist = actions.getByRole('link', { name: '在 AniList 查看' });
  await expect(anilist).toHaveAttribute('href', blankItem.siteUrl);
  await expect(anilist).toHaveAttribute('target', '_blank');
  await expect(anilist).toHaveAttribute('rel', 'noopener noreferrer');
  const bangumi = actions.getByRole('link', { name: 'Bangumi 条目' });
  await expect(bangumi).toHaveAttribute('href', blankItem.bangumiUrl!);
  await expect(bangumi).toHaveAttribute('target', '_blank');
  await expect(bangumi).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(actions.getByRole('link', { name: '官方网站' })).toHaveCount(0);
  const allLinks = dialog.locator('a[href]');
  const linkCount = await allLinks.count();
  expect(linkCount).toBe(2);
  for (let i = 0; i < linkCount; i += 1) {
    const href = (await allLinks.nth(i).getAttribute('href')) ?? '';
    expect(href).toMatch(/^https?:\/\//);
    await expect(allLinks.nth(i)).toHaveAttribute('target', '_blank');
    await expect(allLinks.nth(i)).toHaveAttribute('rel', 'noopener noreferrer');
  }
  expect(await dialog.innerText()).not.toContain('·');

  // 焦点锁首尾循环：最后一个可聚焦元素 Tab 回首元素（关闭按钮），首元素 Shift+Tab 回末元素
  const focusBounds = await dialog.evaluate((el) => {
    const focusables = Array.from(
      el.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((node) => node.getClientRects().length > 0);
    return {
      firstClass: focusables[0]?.getAttribute('class') ?? '',
      lastTag: focusables[focusables.length - 1]?.tagName ?? '',
      lastHref: focusables[focusables.length - 1]?.getAttribute('href') ?? '',
    };
  });
  expect(focusBounds.firstClass).toContain('detail-close');
  expect(focusBounds.lastTag).toBe('A');
  const lastLink = dialog.locator(`a[href="${focusBounds.lastHref}"]`).last();
  await lastLink.focus();
  await expect(lastLink).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(closeBtn).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(lastLink).toBeFocused();

  // 连续 Tab 不逃出 dialog
  await closeBtn.focus();
  for (let i = 0; i < 10; i += 1) {
    await page.keyboard.press('Tab');
    const inside = await dialog.evaluate((el) => el.contains(document.activeElement));
    expect(inside).toBe(true);
  }

  // Esc 关闭：焦点回原触发行；body 滚动恢复
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(firstRow).toBeFocused();
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('');

  // 第二条：有封面 / 十分制评分 / 共 N 话 / 简介只有原文时直接显示英文文本且无折叠与来源
  const richItem = satItems.find((item) => item.mediaId === 810054)!;
  expect(richItem).toBeTruthy();
  expect(richItem.officialSite).toBeTruthy();
  expect(richItem.cover).toBeTruthy();
  const richIndex = satItems.findIndex((item) => item.mediaId === 810054);
  const richRow = listRows.nth(richIndex);
  await richRow.click();
  await expect(dialog).toBeVisible();
  const coverImg = dialog.locator('img.hoso-cover.is-detail');
  await expect(coverImg).toHaveCount(1);
  await expect(coverImg).toHaveAttribute('alt', `《${richItem.title}》封面`);
  await expect(title).toHaveText(richItem.title);
  await expect(detailField(dialog, '评分').locator('dd')).toHaveText('9.4');
  await expect(detailField(dialog, '总话数').locator('dd')).toHaveText('共 13 话');
  await expect(detailField(dialog, '单集时长').locator('dd')).toHaveText('23 分钟');
  await expect(detailField(dialog, '制作公司')).toHaveCount(0);
  await expect(dialog.locator('.detail-studios')).toContainText('J.C.STAFF');
  expect(await dialog.locator('.detail-genre-tag').allTextContents()).toEqual(richItem.genres);
  await expect(dialog.locator('.detail-desc-text')).toHaveText(richItem.description);
  await expect(dialog.locator('.detail-desc-original')).toHaveCount(0);
  await expect(dialog.locator('.detail-desc-source')).toHaveCount(0);
  await expect(dialog.locator('.detail-aliases')).toHaveCount(0);
  await expect(dialog.locator('.detail-actions a[href]')).toHaveCount(3);
  const official = dialog.locator('.detail-actions').getByRole('link', { name: '官方网站' });
  await expect(official).toHaveAttribute('href', richItem.officialSite!);
  await expect(official).toHaveAttribute('target', '_blank');
  await expect(official).toHaveAttribute('rel', 'noopener noreferrer');
  const bangumiEntry = dialog.locator('.detail-actions').getByRole('link', { name: 'Bangumi 条目' });
  await expect(bangumiEntry).toHaveAttribute('href', richItem.bangumiUrl!);
  const coverBox = await coverImg.boundingBox();
  expect(coverBox).not.toBeNull();
  expect(coverBox!.width / coverBox!.height).toBeCloseTo(2 / 3, 1);

  // 断点：≥720 两列 11rem；641–719 窄双列 8.5rem + 标题 1.4rem；≤640 单列（头部 6.5rem + 1fr）且无横向溢出
  const gridInfo = () =>
    dialog.evaluate((el) => {
      const scroll = el.querySelector('.detail-scroll') as HTMLElement;
      const titleEl = el.querySelector('#detail-title') as HTMLElement;
      const cs = getComputedStyle(scroll);
      return {
        columns: cs.gridTemplateColumns.split(' ').filter(Boolean),
        areas: cs.gridTemplateAreas,
        titleFont: parseFloat(getComputedStyle(titleEl).fontSize),
        scrollOverflowY: cs.overflowY,
        dialogBox: (el as HTMLElement).getBoundingClientRect().toJSON() as DOMRect,
        closeBox: (el.querySelector('.detail-close') as HTMLElement).getBoundingClientRect().toJSON() as DOMRect,
        vw: document.documentElement.clientWidth,
      };
    });

  const at1440 = await gridInfo();
  expect(at1440.columns).toHaveLength(2);
  expect(parseFloat(at1440.columns[0])).toBeCloseTo(176, 0);
  expect(at1440.scrollOverflowY).toBe('auto');

  await page.setViewportSize({ width: 720, height: 900 });
  const at720 = await gridInfo();
  expect(at720.columns).toHaveLength(2);
  expect(parseFloat(at720.columns[0])).toBeCloseTo(176, 0);

  await page.setViewportSize({ width: 719, height: 900 });
  const at719 = await gridInfo();
  expect(at719.columns).toHaveLength(2);
  expect(parseFloat(at719.columns[0])).toBeCloseTo(136, 0);
  expect(at719.titleFont).toBeCloseTo(22.4, 1);

  await page.setViewportSize({ width: 641, height: 900 });
  const at641 = await gridInfo();
  expect(at641.columns).toHaveLength(2);
  expect(parseFloat(at641.columns[0])).toBeCloseTo(136, 0);

  await page.setViewportSize({ width: 640, height: 900 });
  const at640 = await gridInfo();
  expect(at640.areas).toContain('cover heading');
  expect(at640.areas).toContain('fields fields');
  expect(parseFloat(at640.columns[0])).toBeCloseTo(104, 0);
  expect(at640.dialogBox.left).toBeGreaterThanOrEqual(0);
  expect(at640.dialogBox.right).toBeLessThanOrEqual(at640.vw + 0.5);
  expect(at640.closeBox.bottom).toBeLessThanOrEqual(900);
  expect(at640.closeBox.right).toBeLessThanOrEqual(at640.vw + 0.5);

  await page.setViewportSize({ width: 375, height: 812 });
  const at375 = await gridInfo();
  expect(at375.areas).toContain('cover heading');
  expect(at375.areas).toContain('fields fields');
  expect(at375.dialogBox.left).toBeGreaterThanOrEqual(0);
  expect(at375.dialogBox.right).toBeLessThanOrEqual(375 + 0.5);
  expect(at375.closeBox.right).toBeLessThanOrEqual(375 + 0.5);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

  await page.setViewportSize({ width: 1440, height: 900 });

  // 点击遮罩关闭；焦点回第二行
  await dialog.evaluate((el) => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await expect(dialog).toHaveCount(0);
  await expect(richRow).toBeFocused();
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('');

  // 第三条（周一 810002）：别名 + Bangumi 搜索回退链接；右上角「关闭」关闭并回焦
  const rail = page.getByRole('group', { name: '按星期筛选' });
  await rail.getByRole('button', { name: '周一 12.14，12 次更新', exact: true }).click();
  await expect(page.locator('#schedule-title')).toHaveText('周一更新');
  const mondayItems = body.items
    .filter((item) => item.weekday === 1)
    .sort((a, b) => a.airingAt - b.airingAt);
  const mondayIndex = mondayItems.findIndex((item) => item.mediaId === 810002);
  const mondayRow = rows(page).nth(mondayIndex);
  await mondayRow.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#detail-title')).toHaveText(fallbackItem.title);
  await expect(dialog.locator('.detail-aliases')).toContainText('别名');
  await expect(dialog.locator('.detail-aliases')).toContainText('藥屋少女的呢喃');
  const bangumiSearch = dialog.locator('.detail-actions').getByRole('link', { name: 'Bangumi 搜索' });
  await expect(bangumiSearch).toHaveAttribute(
    'href',
    `https://bgm.tv/subject_search/${encodeURIComponent(fallbackItem.title)}?cat=2`,
  );
  await expect(bangumiSearch).toHaveAttribute('target', '_blank');
  await expect(bangumiSearch).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(dialog.locator('.detail-actions').getByRole('link', { name: 'Bangumi 条目' })).toHaveCount(0);
  await closeBtn.click();
  await expect(dialog).toHaveCount(0);
  await expect(mondayRow).toBeFocused();
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('');
});

test('[T10-DETAIL-CATALOG] 目录作品详情「本周无排期」小注与未知状态/空字段行省略', async ({ page }) => {
  const body = readyBody();
  const toCatalogItem = (overrides: Record<string, unknown>): CatalogItem => {
    const {
      airingId: _airingId,
      airingAt: _airingAt,
      episode: _episode,
      weekday: _weekday,
      date: _date,
      time: _time,
      ...rest
    } = body.items[0] as ScheduleItem;
    return { ...rest, ...overrides } as CatalogItem;
  };
  body.catalog = [
    toCatalogItem({
      mediaId: 990101,
      title: '霜月恋歌测试片',
      titleNative: '霜月の恋歌',
      titleRomaji: 'Shimotsuki Test',
      status: 'FINISHED',
      genres: ['恋爱', '奇幻'],
      averageScore: 86,
      episodes: 12,
      duration: 24,
      startDate: '2026-10-04',
      premiereSeason: 'FALL',
      premiereYear: 2026,
      studios: ['霜月工房'],
      description: 'English synopsis text.',
      descriptionZh: '中文简介文本。',
      descriptionSource: 'bangumi',
      descriptionSourceUrl: 'https://bgm.tv/subject/999999',
      cover: null,
      siteUrl: 'https://anilist.co/anime/990101',
      bangumiUrl: null,
      bangumiId: null,
      officialSite: null,
      aliases: [],
    }),
    toCatalogItem({
      mediaId: 990102,
      title: '无状态零话数测试片',
      status: 'UNKNOWN_STATUS',
      genres: [],
      averageScore: null,
      episodes: 0,
      duration: 0,
      startDate: '2026-10-05',
      premiereSeason: 'FALL',
      premiereYear: 2026,
      studios: [],
      description: '',
      descriptionZh: '',
      cover: null,
      siteUrl: 'https://anilist.co/anime/990102',
      bangumiUrl: null,
      officialSite: null,
      aliases: [],
    }),
  ];

  await openFixed(page, FIXTURE_NOWS.ready, body);
  const dialog = page.locator('dialog.detail-dialog');

  // 目录作品 1：FINISHED 映射「已完结」，无本周播出时间行，有「本周无排期」小注
  const searchInput = page.locator('input[type="search"]');
  await searchInput.fill('霜月恋歌测试片');
  await searchInput.press('Enter');
  const catRow1 = page.locator('.hoso-catalog-group .sched-row').first();
  await expect(page.locator('.hoso-catalog-group .sched-row')).toHaveCount(1);
  await catRow1.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.detail-eyebrow')).toHaveText('// DETAILS');
  expect(await dialog.innerText()).not.toContain('#990101');
  await expect(dialog.locator('.detail-sched-note')).toHaveText('本周无排期');
  expect(await dialog.locator('.detail-fields dt').allTextContents()).toEqual([
    '状态',
    '评分',
    '总话数',
    '单集时长',
    '开播季',
    '开播日',
  ]);
  await expect(detailField(dialog, '本周播出时间')).toHaveCount(0);
  await expect(detailField(dialog, '状态').locator('dd')).toHaveText('已完结');
  await expect(detailField(dialog, '评分').locator('dd')).toHaveText('8.6');
  await expect(detailField(dialog, '总话数').locator('dd')).toHaveText('共 12 话');
  await expect(detailField(dialog, '单集时长').locator('dd')).toHaveText('24 分钟');
  await expect(detailField(dialog, '开播季').locator('dd')).toHaveText('2026 秋');
  await expect(detailField(dialog, '开播日').locator('dd')).toHaveText('2026.10.04');
  await expect(dialog.locator('.detail-studios')).toContainText('霜月工房');
  await expect(dialog.locator('.detail-genre-tag')).toHaveText(['恋爱', '奇幻']);
  await expect(dialog.locator('.detail-desc-text')).toHaveText('中文简介文本。');
  await expect(dialog.locator('.detail-desc-original')).toHaveCount(1);
  await expect(dialog.locator('.detail-desc-source')).toHaveCount(0);
  await expect(dialog.locator('a[href*="bgm.tv/subject/999999"]')).toHaveCount(0);
  await dialog.locator('.detail-close').click();
  await expect(dialog).toHaveCount(0);
  await expect(catRow1).toBeFocused();

  // 目录作品 2：未知状态不映射出中文 → 不渲染状态 dt；0 话数/0 时长/无评分/无简介全部省略
  await searchInput.fill('无状态零话数测试片');
  await searchInput.press('Enter');
  const catRow2 = page.locator('.hoso-catalog-group .sched-row').first();
  await expect(page.locator('.hoso-catalog-group .sched-row')).toHaveCount(1);
  await catRow2.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.detail-sched-note')).toHaveText('本周无排期');
  expect(await dialog.locator('.detail-fields dt').allTextContents()).toEqual(['开播季', '开播日']);
  await expect(dialog.locator('.detail-desc')).toHaveCount(0);
  await expect(dialog.locator('.detail-studios')).toHaveCount(0);
  await expect(dialog.locator('.detail-genre-tags')).toHaveCount(0);
  const text2 = await dialog.innerText();
  for (const forbidden of [
    '本周播出时间',
    'UNKNOWN_STATUS',
    '未标注',
    '暂无评分',
    '话数未定',
    '全话数未定',
    '暂无简介',
  ]) {
    expect(text2).not.toContain(forbidden);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(catRow2).toBeFocused();
});

test('[T10-REFRESH-OK] 后台手动更新不弹窗、替换数据、toast+live 播报、ef-done 脉冲与冷却归零不自动 POST', async ({
  page,
}) => {
  const nowIso = FIXTURE_NOWS.ready;
  await openPaused(page, nowIso);
  await mockCovers(page);

  const initialBody = readyBody(nowIso, {
    lastError: { code: 'upstream_5xx', message: '数据源暂时不可用，请稍后再试。' },
  });
  const nextBody = readyBody('2026-12-19T19:05:00+08:00');
  nextBody.meta.generatedAt = '2026-12-19T11:05:00.000Z';

  let getCount = 0;
  await page.route(GET_PATTERN, async (route) => {
    getCount += 1;
    await json(route, 200, initialBody);
  });
  const firstGate = makeGate();
  let postCount = 0;
  await page.route(POST_PATTERN, async (route) => {
    postCount += 1;
    if (postCount === 1) await firstGate.promise;
    await json(route, 200, nextBody);
  });

  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  expect(getCount).toBe(1);

  // 初始黄旗：P5（!isStale && lastError）flag 注意（不打断读屏），新文案不含「缓存」
  const notice = globalNotice(page);
  await expect(notice).toHaveCount(1);
  await expect(notice).toHaveText('自动刷新暂未成功，当前显示 12.19 19:00 的排期');
  await expect(notice).toHaveAttribute('data-flag', '注意');
  await expect(notice).not.toHaveAttribute('role', 'alert');
  await expect(notice).not.toContainText('缓存');

  // 先切到周三（同周更新后应保留日期）
  const rail = page.getByRole('group', { name: '按星期筛选' });
  await rail.getByRole('button', { name: '周三 12.16，13 次更新', exact: true }).click();
  await expect(page.locator('#schedule-title')).toHaveText('周三更新');
  await expect(rows(page)).toHaveCount(13);

  await installDoneObserver(page);
  const doneCount = () => page.evaluate(() => (window as unknown as { __hosoDone: number }).__hosoDone);

  // 点击顶栏「更新数据」：不弹窗，直接后台 POST；顶栏变「更新中…」、busy、disabled
  const refreshBtn = page.locator('.hoso-refresh-btn');
  await refreshBtn.click();
  await expect.poll(() => postCount).toBe(1);
  await expect(page.locator('dialog.refresh-dialog')).toHaveCount(0);
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'true');
  await expect(refreshBtn).toHaveAttribute('aria-label', '更新中…');
  await expect(refreshBtn).toBeDisabled();
  await expect(refreshBtn).not.toHaveClass(/ef-done/);

  // POST pending 期间七日轨与筛选照常可交互，且不弹优先级 6 横幅（仍只显示原 P5）
  await rail.getByRole('button', { name: '周二 12.15，9 次更新', exact: true }).click();
  await expect(page.locator('#schedule-title')).toHaveText('周二更新');
  await expect(rows(page)).toHaveCount(9);
  await page.locator('input[type="search"]').fill('药屋');
  await page.locator('input[type="search"]').press('Enter');
  await expect(page.locator('#schedule-title')).toHaveText('搜索结果');
  await expect(globalNotice(page)).toHaveText('自动刷新暂未成功，当前显示 12.19 19:00 的排期');
  await expect(page.locator('body')).not.toContainText('上次缓存');

  // 放行 POST：直接替换数据并关弹窗（从未打开）、设置冷却、ef-done 脉冲与 toast
  firstGate.release();
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'false');
  await expect(globalNotice(page)).toHaveCount(0);
  await expect(page.locator('#data')).toContainText('2026.12.19 19:05');
  await expect(dialogLocator(page)).toHaveCount(0);

  const toast = page.locator('.ef-toast');
  await expect(toast).toBeVisible();
  await expect(toast).toHaveText('排期已更新，本周 81 次');
  await expect(toast).not.toHaveAttribute('role', 'status');
  await expect(page.locator('[role="status"]')).toHaveCount(1);
  // live region 先被清空，60ms 后写入同一 toast 文本（暂停时钟下推进 100ms 触发）
  await expect(page.locator('.hoso-app > [role="status"]')).toHaveText('');
  await page.clock.runFor(100);
  await expect(page.locator('.hoso-app > [role="status"]')).toHaveText('排期已更新，本周 81 次');

  await expect(refreshBtn).toHaveClass(/ef-done/);
  await expect.poll(doneCount).toBe(1);
  // 成功即进入 10s 冷却
  await expect(refreshBtn).toBeDisabled();
  await expect(refreshBtn).toHaveAttribute('aria-label', /^冷却 \d+s$/);

  // 600ms 脉冲只触发并移除一次；toast 满 2s 后消失
  await page.clock.runFor(600);
  await expect(refreshBtn).not.toHaveClass(/ef-done/);
  expect(await doneCount()).toBe(1);
  await expect(toast).toBeVisible();
  await page.clock.runFor(1_500);
  await expect(toast).toHaveCount(0);
  expect(await doneCount()).toBe(1);

  // 冷却未归零前仍禁用；归零后恢复「更新数据」但绝不自动发下一次 POST
  await page.clock.runFor(7_000);
  await expect(refreshBtn).toBeDisabled();
  await expect(refreshBtn).toHaveAttribute('aria-label', /^冷却 \d+s$/);
  expect(postCount).toBe(1);
  await page.clock.runFor(2_000);
  await expect(refreshBtn).toBeEnabled();
  await expect(refreshBtn).toHaveAttribute('aria-label', '更新数据');
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'false');
  await page.clock.runFor(3_000);
  expect(postCount).toBe(1);
  await expect(page.locator('dialog.refresh-dialog')).toHaveCount(0);

  // 必须用户再次点击才发下一次 POST
  await refreshBtn.click();
  await expect.poll(() => postCount).toBe(2);
  await expect(toast).toHaveText('排期已更新，本周 81 次');
  await expect(page.locator('dialog.refresh-dialog')).toHaveCount(0);
});

function dialogLocator(page: Page) {
  return page.locator('dialog.refresh-dialog');
}

test('[T10-REFRESH-FAIL] 后台失败自动弹错误详情、清洗黄旗、冷却重试原地切 working；关闭后后台新周完成', async ({
  page,
}) => {
  const nowIso = FIXTURE_NOWS.ready;
  await openPaused(page, nowIso);
  await mockCovers(page);

  const initialBody = readyBody(nowIso);
  const newWeekBody = makeRuntimeBody(makeScheduleDoc({ name: 'new-week' }), {
    nowIso: FIXTURE_NOWS['new-week'],
  });

  await page.route(GET_PATTERN, async (route) => {
    await json(route, 200, initialBody);
  });
  const failGate = makeGate();
  const okGate = makeGate();
  const postAuth: string[] = [];
  let postCount = 0;
  await page.route(POST_PATTERN, async (route) => {
    postCount += 1;
    postAuth.push(route.request().headers()['authorization'] ?? '');
    if (postCount === 1) {
      await failGate.promise;
      await json(
        route,
        502,
        errorBody('upstream_5xx', '数据源暂时不可用，请稍后再试。已保留上次缓存'),
      );
      return;
    }
    await okGate.promise;
    await json(route, 200, newWeekBody);
  });

  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('.hoso-hero-range')).toContainText('12.14');
  await expect(rows(page)).toHaveCount(12);
  await expect(globalNotice(page)).toHaveCount(0);

  const dialog = dialogLocator(page);
  const refreshBtn = page.locator('.hoso-refresh-btn');

  // 后台 POST pending 期间：无弹窗、顶栏忙碌、无全局黄旗
  await page.locator('header').getByRole('button', { name: '更新数据' }).click();
  await expect.poll(() => postCount).toBe(1);
  await expect(dialog).toHaveCount(0);
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'true');
  await expect(refreshBtn).toHaveAttribute('aria-label', '更新中…');
  await expect(refreshBtn).toBeDisabled();
  await expect(globalNotice(page)).toHaveCount(0);

  failGate.release();

  // 失败：自动弹错误详情（只有错误态才弹），文案经 cleanErrorMessage 去掉「已保留上次缓存」和末尾句号
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('aria-labelledby', 'refresh-title');
  await expect(dialog.locator('#refresh-title')).toHaveText('// DATA REFRESH');
  const errBox = dialog.locator('.refresh-error');
  await expect(errBox).toBeVisible();
  const errNotice = dialog.locator('.refresh-error-notice');
  await expect(errNotice).toHaveAttribute('data-flag', '失败');
  await expect(errNotice).toHaveText('数据源暂时不可用，请稍后再试');
  expect(await errNotice.getAttribute('role')).toBeNull();
  await expect(errBox).not.toContainText('缓存');
  await expect(errBox).not.toContainText('上次成功更新');

  // 唯一重试按钮 + 唯一关闭按钮（无底部第二个关闭）
  const retryBtn = dialog.locator('.refresh-retry-btn');
  await expect(retryBtn).toHaveCount(1);
  await expect(retryBtn).toHaveText('重试');
  await expect(retryBtn).toBeDisabled();
  await expect(dialog.getByRole('button', { name: '重试', exact: true })).toHaveCount(1);
  await expect(dialog.locator('.refresh-retry-cooldown')).toHaveText('冷却中，还需 10 秒');
  const closeBtn = dialog.locator('.refresh-close');
  await expect(closeBtn).toHaveCount(1);
  await expect(closeBtn).toHaveAttribute('aria-label', '关闭更新');
  await expect(closeBtn).toHaveText('关闭');
  await expect(dialog.locator('button:has-text("关闭")')).toHaveCount(1);
  await expect(dialog.locator('button')).toHaveCount(2);

  // 主数据保留旧 81 条；手动失败不写全局黄旗
  await expect(rows(page)).toHaveCount(12);
  await expect(page.locator('#data')).toContainText('2026.12.19 19:00');
  await expect(globalNotice(page)).toHaveCount(0);
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'false');
  await expect(refreshBtn).toHaveAttribute('aria-label', /^冷却 \d+s$/);

  // 冷却推进：5s 时显示剩余 5 秒；10.2s 后重试恢复可用
  await page.clock.runFor(5_000);
  await expect(dialog.locator('.refresh-retry-cooldown')).toHaveText('冷却中，还需 5 秒');
  await page.clock.runFor(5_200);
  await expect(retryBtn).toBeEnabled();
  await expect(dialog.locator('.refresh-retry-cooldown')).toHaveCount(0);

  // 重试：原地切 working 视图（弹窗不关闭重开），无「更新中」按钮占位
  await retryBtn.click();
  await expect.poll(() => postCount).toBe(2);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.refresh-working')).toBeVisible();
  await expect(errBox).toHaveCount(0);
  await expect(dialog.locator('.refresh-working .ef-progress')).toHaveAttribute('aria-valuetext', '进度未知');
  await expect(dialog.locator('.refresh-working .ef-progress')).toHaveAttribute('aria-label', '正在更新数据');
  await expect(dialog.locator('.refresh-working .hoso-progress-label')).toHaveText('UPDATING');
  await expect(dialog.locator('.hoso-progress-text')).toHaveText('正在拉取最新排期，可关闭窗口后台继续');
  await expect(dialog.locator('.refresh-working button')).toHaveCount(0);
  await expect(dialog.locator('.refresh-working-btn')).toHaveCount(0);
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'true');
  await expect(refreshBtn).toHaveAttribute('aria-label', '更新中…');

  // working 态关闭弹窗：请求继续后台跑、顶栏仍 busy、无全局 P6 黄旗
  await closeBtn.click();
  await expect(dialog).toHaveCount(0);
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'true');
  await expect(refreshBtn).toBeDisabled();
  await expect(refreshBtn).toHaveAttribute('aria-label', '更新中…');
  await expect(globalNotice(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(12);
  expect(await page.evaluate(() => JSON.stringify(window.localStorage))).not.toContain('secret');

  // 后台完成（新周）：替换为新周数据、重置今天周一，弹窗不重开，toast 真实次数、顶栏进入冷却
  okGate.release();
  await expect(page.locator('#schedule-title')).toHaveText('周一更新');
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator('.hoso-board-date-dot')).toHaveText('12.21');
  await expect(page.locator('.hoso-board-date-dot')).toHaveAttribute('datetime', '2026-12-21');
  await expect(page.locator('.hoso-board-zh')).toHaveText('周一');
  const heroTimes = page.locator('.hoso-hero-range time');
  await expect(heroTimes.nth(0)).toHaveText('12.21');
  await expect(heroTimes.nth(0)).toHaveAttribute('datetime', '2026-12-21');
  await expect(heroTimes.nth(1)).toHaveText('12.27');
  await expect(globalNotice(page)).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'false');
  await expect(refreshBtn).toBeDisabled();
  await expect(refreshBtn).toHaveAttribute('aria-label', /^冷却 \d+s$/);

  const toast = page.locator('.ef-toast');
  await expect(toast).toBeVisible();
  await expect(toast).toHaveText('排期已更新，本周 4 次');
  await expect(toast).not.toHaveAttribute('role', 'status');
  await page.clock.runFor(2_100);
  await expect(toast).toHaveCount(0);
  expect(postAuth.every((value) => value === '')).toBe(true);
});

test('[T10-REFRESH-DISMISS] working 中手动关窗后请求继续且顶栏仍忙；随后失败不强开弹窗只出轻 toast', async ({
  page,
}) => {
  const nowIso = FIXTURE_NOWS.ready;
  await openPaused(page, nowIso);
  await mockCovers(page);

  await page.route(GET_PATTERN, async (route) => {
    await json(route, 200, readyBody(nowIso));
  });
  const secondGate = makeGate();
  let postCount = 0;
  await page.route(POST_PATTERN, async (route) => {
    postCount += 1;
    if (postCount === 1) {
      await json(route, 502, errorBody('upstream_5xx', '首次失败原因。'));
      return;
    }
    await secondGate.promise;
    await json(route, 502, errorBody('upstream_5xx', '后台重试超时，已保留上次缓存。'));
  });

  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  const dialog = dialogLocator(page);
  const refreshBtn = page.locator('.hoso-refresh-btn');

  // 首次后台失败 → 自动弹错误弹窗
  await refreshBtn.click();
  await expect(dialog.locator('.refresh-error')).toBeVisible();
  await expect(dialog.locator('.refresh-error-notice')).toHaveText('首次失败原因');
  expect(postCount).toBe(1);

  // 冷却结束后点重试进入 working，再手动关闭
  await page.clock.runFor(10_200);
  await dialog.locator('.refresh-retry-btn').click();
  await expect.poll(() => postCount).toBe(2);
  await expect(dialog.locator('.refresh-working')).toBeVisible();
  await dialog.locator('.refresh-close').click();
  await expect(dialog).toHaveCount(0);

  // 请求仍在后台：顶栏仍「更新中…」busy/disabled，无黄旗，不误清 working
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'true');
  await expect(refreshBtn).toBeDisabled();
  await expect(refreshBtn).toHaveAttribute('aria-label', '更新中…');
  await expect(globalNotice(page)).toHaveCount(0);
  await page.clock.runFor(2_000);
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'true');
  await expect(dialog).toHaveCount(0);

  // 后台失败：不重开弹窗，只弹轻 toast；顶栏转冷却；全局黄旗仍不出现
  secondGate.release();
  const toast = page.locator('.ef-toast');
  await expect(toast).toBeVisible();
  await expect(toast).toHaveText('更新未完成，可稍后重试');
  await expect(toast).not.toHaveAttribute('role', 'status');
  await expect(dialog).toHaveCount(0);
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'false');
  await expect(refreshBtn).toHaveAttribute('aria-label', /^冷却 \d+s$/);
  await expect(refreshBtn).toBeDisabled();
  await expect(globalNotice(page)).toHaveCount(0);
  await expect(page.locator('[role="status"]')).toHaveCount(1);
  await page.clock.runFor(100);
  await expect(page.locator('.hoso-app > [role="status"]')).toHaveText('更新未完成，可稍后重试');
  expect(postCount).toBe(2);
});

test('[T10-AUTH] authRequired 精简口令弹窗、401 黄旗保留输入、working 视图、成功自动关窗与冷却', async ({
  page,
}) => {
  const nowIso = FIXTURE_NOWS.ready;
  await openPaused(page, nowIso);
  await mockCovers(page);

  const body = readyBody(nowIso, { authRequired: true });
  await page.route(GET_PATTERN, async (route) => {
    await json(route, 200, body);
  });
  const seenTokens: string[] = [];
  const okGate = makeGate();
  let postCount = 0;
  await page.route(POST_PATTERN, async (route) => {
    postCount += 1;
    const header = route.request().headers()['authorization'] ?? '';
    seenTokens.push(header);
    if (header !== 'Bearer correct-secret') {
      await json(route, 401, errorBody('auth_failed', '管理口令不正确。'));
      return;
    }
    await okGate.promise;
    await json(route, 200, readyBody('2026-12-19T19:02:00+08:00', { authRequired: true }));
  });

  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');

  // 口令模式点顶栏「更新数据」只打开口令表单，0 POST
  await page.locator('header').getByRole('button', { name: '更新数据' }).click();
  const dialog = dialogLocator(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('open', '');
  expect(postCount).toBe(0);

  // 眉标只有 // DATA REFRESH，aria-labelledby 指向 #refresh-title
  await expect(dialog.locator('.refresh-eyebrow')).toHaveText('// DATA REFRESH');
  await expect(dialog.locator('.refresh-eyebrow')).toHaveAttribute('id', 'refresh-title');
  await expect(dialog).toHaveAttribute('aria-labelledby', 'refresh-title');
  await expect(dialog.locator('#refresh-title')).toHaveCount(1);

  // 已删参数三行、保存提示与第二个关闭按钮
  await expect(dialog.locator('.refresh-facts')).toHaveCount(0);
  const authDialogText = await dialog.innerText();
  expect(authDialogText).not.toContain('口令只用于这一次');
  expect(authDialogText).not.toContain('不会保存到浏览器');
  expect(authDialogText).not.toContain('AniList');
  const topClose = dialog.locator('.refresh-close');
  await expect(topClose).toHaveCount(1);
  await expect(topClose).toHaveAttribute('aria-label', '关闭更新');
  await expect(dialog.locator('button:has-text("关闭")')).toHaveCount(1);

  const input = dialog.getByLabel('管理口令');
  await expect(input).toHaveAttribute('type', 'password');
  await expect(input).toHaveAttribute('autocomplete', 'current-password');
  await expect(input).toBeFocused();
  const submit = dialog.locator('.refresh-start-btn');
  await expect(submit).toHaveText('开始更新');
  await expect(submit).toHaveAttribute('aria-busy', 'false');
  await expect(submit).toBeEnabled();

  // 错误口令 → 401：auth_failed 不进冷却，弹窗保持打开回到表单，黄旗 Notice flag=注意 且去句号，input 保留输入
  await input.fill('wrong-secret-123');
  await submit.click();
  await expect.poll(() => postCount).toBe(1);
  expect(seenTokens[0]).toBe('Bearer wrong-secret-123');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.refresh-working')).toHaveCount(0);
  const authErr = dialog.locator('.refresh-auth-error');
  await expect(authErr).toBeVisible();
  await expect(authErr).toHaveAttribute('data-flag', '注意');
  await expect(authErr).toHaveText('管理口令不正确');
  expect(await authErr.getAttribute('role')).toBeNull();
  await expect(input).toBeEnabled();
  await expect(input).toHaveValue('wrong-secret-123');
  await expect(submit).toBeEnabled();
  await expect(dialog.locator('.refresh-retry-cooldown')).toHaveCount(0);
  expect(await dialog.locator('.refresh-auth').innerText()).not.toContain('wrong-secret-123');
  expect(await page.evaluate(() => JSON.stringify(window.localStorage))).not.toContain('wrong-secret-123');
  expect(await page.evaluate(() => JSON.stringify(window.sessionStorage))).not.toContain('wrong-secret-123');
  expect(page.url()).not.toContain('wrong-secret-123');

  // 正确口令 → 原地切 working（表单卸载、无按钮占位、顶栏同时更新中…）→ 成功后弹窗自动关闭 + toast + 冷却
  await input.fill('correct-secret');
  await submit.click();
  await expect.poll(() => postCount).toBe(2);
  expect(seenTokens[1]).toBe('Bearer correct-secret');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.refresh-working')).toBeVisible();
  await expect(dialog.locator('.refresh-auth')).toHaveCount(0);
  await expect(dialog.locator('.refresh-working-btn')).toHaveCount(0);
  await expect(dialog.locator('.refresh-working')).toContainText('正在拉取最新排期，可关闭窗口后台继续');
  const refreshBtn = page.locator('.hoso-refresh-btn');
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'true');
  await expect(refreshBtn).toHaveAttribute('aria-label', '更新中…');
  await expect(refreshBtn).toBeDisabled();

  okGate.release();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.ef-toast')).toHaveText('排期已更新，本周 81 次');
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'false');
  await expect(refreshBtn).toBeDisabled();
  await expect(refreshBtn).toHaveAttribute('aria-label', /^冷却 \d+s$/);
  expect(await page.evaluate(() => JSON.stringify(window.localStorage))).not.toContain('correct-secret');
  expect(await page.evaluate(() => document.body.innerText)).not.toContain('correct-secret');
  expect(page.url()).not.toContain('correct-secret');

  // 冷却中顶栏按钮禁用点不开；冷却归零后可重开空口令表单，且不会自动 POST
  await refreshBtn.click({ force: true });
  await expect(dialog).toHaveCount(0);
  expect(postCount).toBe(2);
  await page.clock.runFor(10_500);
  await expect(refreshBtn).toBeEnabled();
  await expect(refreshBtn).toHaveAttribute('aria-label', '更新数据');
  await refreshBtn.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('管理口令')).toHaveValue('');
  await expect(dialog.locator('.refresh-auth-error')).toHaveCount(0);
  expect(postCount).toBe(2);
  await dialog.locator('.refresh-close').click();
  await expect(dialog).toHaveCount(0);
});

test('[T10-AUTH-NETERR] 口令弹窗内非口令网络错误在表单上方 Notice 展示并受冷却约束', async ({ page }) => {
  const nowIso = FIXTURE_NOWS.ready;
  await openPaused(page, nowIso);
  await mockCovers(page);

  const body = readyBody(nowIso, { authRequired: true });
  await page.route(GET_PATTERN, async (route) => {
    await json(route, 200, body);
  });
  let postCount = 0;
  await page.route(POST_PATTERN, async (route) => {
    postCount += 1;
    await json(
      route,
      502,
      errorBody('upstream_5xx', '数据源响应超时，已保留上次缓存。', { retryAfterSec: 6 }),
    );
  });

  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await page.locator('header').getByRole('button', { name: '更新数据' }).click();
  const dialog = dialogLocator(page);
  await expect(dialog).toBeVisible();

  await dialog.getByLabel('管理口令').fill('any-token');
  await dialog.locator('.refresh-start-btn').click();
  await expect.poll(() => postCount).toBe(1);

  // authRequired 优先渲染口令表单；错误 Notice 在表单上方，显示冷却剩余秒并禁用提交
  await expect(dialog.locator('.refresh-auth')).toBeVisible();
  await expect(dialog.locator('.refresh-error')).toHaveCount(0);
  await expect(dialog.locator('.refresh-auth-error')).toHaveAttribute('data-flag', '注意');
  await expect(dialog.locator('.refresh-auth-error')).toHaveText('数据源响应超时');
  await expect(dialog.locator('.refresh-retry-cooldown')).toHaveText('冷却中，还需 6 秒');
  await expect(dialog.locator('.refresh-start-btn')).toBeDisabled();
  await expect(dialog.getByLabel('管理口令')).toHaveValue('any-token');

  await page.clock.runFor(6_200);
  await expect(dialog.locator('.refresh-start-btn')).toBeEnabled();
  await expect(dialog.locator('.refresh-retry-cooldown')).toHaveCount(0);
});

test('[T10-INIT] 无缓存 202→202→200（200ms 内不闪骨架、preparing 2s 轮询）；503 单按钮重试先 GET 或再 POST', async ({
  page,
  context,
}) => {
  const nowIso = FIXTURE_NOWS.ready;
  await openPaused(page, nowIso);
  await mockCovers(page);

  // ---------- 分支 A：202 → 202 → 200 ----------
  const firstGetGate = makeGate();
  const readyBodyForInit = readyBody(nowIso);
  let getCount = 0;
  await page.route(GET_PATTERN, async (route) => {
    getCount += 1;
    const n = getCount;
    if (n === 1) {
      await firstGetGate.promise;
      await json(route, 202, {
        status: 'preparing',
        message: '正在准备第一份数据。',
        runId: 'run-init',
        serverNow: new Date(nowIso).toISOString(),
      });
      return;
    }
    if (n === 2) {
      await json(route, 202, {
        status: 'preparing',
        message: '正在准备第一份数据。',
        runId: 'run-init',
        serverNow: new Date('2026-12-19T19:00:02+08:00').toISOString(),
      });
      return;
    }
    await json(route, 200, readyBodyForInit);
  });

  await page.goto('/');
  await expect.poll(() => getCount).toBe(1);

  await page.clock.runFor(150);
  await expect(page.locator('.hoso-skeleton')).toHaveCount(0);
  await expect(page.locator('.hoso-preparing')).toHaveCount(0);

  await page.clock.runFor(80);
  const skeleton = page.locator('.hoso-skeleton');
  await expect(skeleton).toBeVisible();
  await expect(page.locator('header')).toBeVisible();
  await expect(skeleton).toContainText('正在载入本周放送');
  await expect(skeleton).toHaveAttribute('role', 'status');
  expect(await page.locator('.hoso-app').getAttribute('data-ready')).toBeNull();

  firstGetGate.release();
  const preparing = page.locator('.hoso-preparing');
  await expect(preparing).toBeVisible();
  await expect(preparing).toContainText('正在准备第一份数据');
  await expect(preparing).toContainText('正在拉取当季排期与本周放送…');
  const prepProgress = preparing.locator('.ef-progress.is-unknown');
  await expect(prepProgress).toHaveAttribute('role', 'progressbar');
  await expect(prepProgress).toHaveAttribute('aria-valuetext', '进度未知');
  await expect(prepProgress).toHaveAttribute('aria-label', '正在准备数据');
  await expect(page.locator('.hoso-skeleton')).toHaveCount(0);
  expect(await page.locator('.hoso-app').getAttribute('data-ready')).toBeNull();
  await page.clock.runFor(1900);
  expect(getCount).toBe(1);

  await page.clock.runFor(200);
  await expect.poll(() => getCount).toBe(2);
  await expect(preparing).toBeVisible();
  await page.clock.runFor(2000);
  await expect.poll(() => getCount).toBe(3);
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('h1')).toHaveText('本周放送');
  await expect(preparing).toHaveCount(0);
  await expect(rows(page)).toHaveCount(12);

  // ---------- 分支 B1：503 失败面板只有 1 个「重试」；retryInitial 先 GET，GET 直接 200 则 0 POST 恢复 ----------
  const page2 = await context.newPage();
  await openPaused(page2, nowIso);
  await mockCovers(page2);
  let get2 = 0;
  let post2 = 0;
  const get2Gate = makeGate();
  const okBody = readyBody(nowIso);
  await page2.route(GET_PATTERN, async (route) => {
    get2 += 1;
    if (get2 === 1) {
      await json(
        route,
        503,
        errorBody('internal_error', '数据源暂时不可用，请稍后再试。已保留上次缓存', {
          attemptedAt: '2026-12-19T11:00:00.000Z',
        }),
      );
      return;
    }
    await get2Gate.promise;
    await json(route, 200, okBody);
  });
  await page2.route(POST_PATTERN, async (route) => {
    post2 += 1;
    await json(route, 200, okBody);
  });

  await page2.goto('/');
  const failed2 = page2.locator('.hoso-failed');
  await expect(failed2).toBeVisible();
  await expect(page2.locator('.hoso-skeleton')).toHaveCount(0);
  await expect(failed2.locator('h2')).toHaveText('暂时拿不到排期');
  await expect(failed2.locator('.hoso-failed-eyebrow')).toHaveText('// UNAVAILABLE');
  const failedNotice2 = failed2.locator('.ef-notice');
  await expect(failedNotice2).toHaveAttribute('data-flag', '失败');
  await expect(failedNotice2).toHaveAttribute('role', 'alert');
  await expect(failedNotice2).toHaveText('数据源暂时不可用，请稍后再试');
  await expect(failedNotice2).not.toContainText('缓存');
  await expect(failed2).toContainText('上次尝试');
  await expect(failed2).toContainText('2026.12.19 19:00');
  await expect(failed2.locator('button')).toHaveCount(1);
  const retryBtn2 = failed2.locator('.hoso-failed-retry');
  await expect(retryBtn2).toHaveText('重试');
  await expect(failed2.getByRole('button', { name: '重新载入' })).toHaveCount(0);
  await expect(failed2.getByRole('button', { name: '重试更新' })).toHaveCount(0);
  expect(get2).toBe(1);

  // 点击「重试」→ 先 GET（pending 时按钮「重试中…」busy/disabled，POST 仍为 0）→ GET 200 后直接 ready
  await retryBtn2.click();
  await expect.poll(() => get2).toBe(2);
  await expect(retryBtn2).toHaveText('重试中…');
  await expect(retryBtn2).toHaveAttribute('aria-busy', 'true');
  await expect(retryBtn2).toBeDisabled();
  expect(post2).toBe(0);
  get2Gate.release();
  await expect(page2.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(page2.locator('h1')).toHaveText('本周放送');
  await expect(rows(page2)).toHaveCount(12);
  await expect(failed2).toHaveCount(0);
  expect(post2).toBe(0);
  await page2.close();

  // ---------- 分支 B2：retryInitial 的 GET 仍失败 → 串行发 1 次 POST，POST 也失败则留 failed 页并冷却 ----------
  const page3 = await context.newPage();
  await openPaused(page3, nowIso);
  await mockCovers(page3);
  let get3 = 0;
  let post3 = 0;
  const post3Gate = makeGate();
  await page3.route(GET_PATTERN, async (route) => {
    get3 += 1;
    await json(route, 503, errorBody('internal_error', '更新服务暂时不可用，请稍后再试。'));
  });
  await page3.route(POST_PATTERN, async (route) => {
    post3 += 1;
    await post3Gate.promise;
    await json(route, 502, errorBody('upstream_5xx', '上游接口异常，已保留上次缓存。'));
  });

  await page3.goto('/');
  const failed3 = page3.locator('.hoso-failed');
  await expect(failed3).toBeVisible();
  await expect(failed3.locator('.ef-notice')).toHaveText('更新服务暂时不可用，请稍后再试');
  expect(get3).toBe(1);
  expect(post3).toBe(0);

  await failed3.locator('.hoso-failed-retry').click();
  await expect.poll(() => post3).toBe(1);
  await expect.poll(() => get3).toBe(2); // 先 GET 失败再 POST
  const retryBtn3 = failed3.locator('.hoso-failed-retry');
  await expect(retryBtn3).toHaveAttribute('aria-busy', 'true');
  await expect(retryBtn3).toHaveText('重试中…');
  await expect(retryBtn3).toBeDisabled();

  post3Gate.release();
  await expect(failed3).toBeVisible();
  await expect(failed3.locator('.ef-notice')).toHaveText('上游接口异常');
  await expect(failed3.locator('.ef-notice')).not.toContainText('缓存');
  await expect(retryBtn3).toHaveAttribute('aria-busy', 'false');
  await expect(retryBtn3).toBeDisabled();
  await expect(retryBtn3).toHaveText('重试');
  await expect(failed3.locator('.hoso-failed-cooldown')).toHaveText('冷却中，还需 10 秒');
  await expect(failed3.locator('button')).toHaveCount(1);
  expect(post3).toBe(1);
  await page3.clock.runFor(10_200);
  await expect(retryBtn3).toBeEnabled();
  await expect(failed3.locator('.hoso-failed-cooldown')).toHaveCount(0);
  await page3.close();
});

test('[T10-ROLLOVER] 周一 00:00 后旧周 200/202 不改列表，匹配新周后重置今天；15s 超时停止轮询并出新文案黄旗', async ({
  page,
  context,
}) => {
  // ---------- 分支 A：旧周 200 → 202 → 新周 200 ----------
  const startIso = '2026-12-20T23:59:58+08:00'; // 周日 23:59:58
  const initialBody = readyBody(startIso);
  const oldWeek200 = readyBody('2026-12-21T00:00:03+08:00', { isStale: true });
  const newWeekBody = makeRuntimeBody(makeScheduleDoc({ name: 'new-week' }), {
    nowIso: '2026-12-21T00:00:07+08:00',
  });

  await mockCovers(page);
  await page.clock.setFixedTime(new Date(startIso));
  let getCount = 0;
  await page.route(GET_PATTERN, async (route) => {
    getCount += 1;
    const n = getCount;
    if (n === 1) return json(route, 200, initialBody);
    if (n === 2) return json(route, 200, oldWeek200);
    if (n === 3) {
      return json(route, 202, {
        status: 'preparing',
        message: '正在准备第一份数据。',
        runId: 'run-rollover',
        serverNow: new Date('2026-12-21T00:00:05+08:00').toISOString(),
      });
    }
    return json(route, 200, newWeekBody);
  });

  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);
  await expect(page.locator('.hoso-board-date-dot')).toHaveText('12.20');
  await expect(page.locator('.hoso-board-progress')).toHaveAttribute('aria-label', /\/ 81 次$/);
  expect(getCount).toBe(1);

  // 推过周一 00:00：进入等待态，旧标题/日期/列表不变，黄旗为 P4 正在载入文案（含 12.19 19:00 数据时间，无「缓存」）
  await page.clock.setFixedTime(new Date('2026-12-21T00:00:02+08:00'));
  const notice = globalNotice(page);
  await expect(notice).toHaveText('正在载入本周新排期，当前显示 12.19 19:00 的排期', { timeout: 8000 });
  await expect(notice).toHaveAttribute('data-flag', '注意');
  expect(await notice.getAttribute('role')).toBeNull();
  await expect(notice).not.toContainText('缓存');
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);
  await expect(page.locator('.hoso-board-date-dot')).toHaveText('12.20');
  await expect(page.locator('.hoso-board-date-dot')).toHaveAttribute('datetime', '2026-12-20');
  await expect(page.locator('.hoso-board-zh')).toHaveText('周日');
  await expect(page.locator('.hoso-hero-range time').nth(0)).toHaveText('12.14');
  await expect(page.locator('.hoso-hero-range time').nth(1)).toHaveText('12.20');
  await expect(page.locator('.hoso-board-progress')).toHaveAttribute('aria-label', /\/ 81 次$/);

  // 2s 轮询：第 2 次为旧周 200 → 忽略
  await expect.poll(() => getCount, { timeout: 8000 }).toBe(2);
  await page.waitForTimeout(150);
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);
  await expect(page.locator('.hoso-board-date-dot')).toHaveText('12.20');
  await expect(notice).toHaveText('正在载入本周新排期，当前显示 12.19 19:00 的排期');

  // 第 3 次 202 → 仍忽略并继续
  await expect.poll(() => getCount, { timeout: 8000 }).toBe(3);
  await page.waitForTimeout(150);
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);

  // 第 4 次新周 200 → 替换数据、重置为今天（周一）、退出等待
  await expect.poll(() => getCount, { timeout: 8000 }).toBe(4);
  await expect(page.locator('#schedule-title')).toHaveText('周一更新', { timeout: 5000 });
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator('.hoso-board-date-dot')).toHaveText('12.21');
  await expect(page.locator('.hoso-board-zh')).toHaveText('周一');
  await expect(page.locator('.hoso-hero-range time').nth(0)).toHaveText('12.21');
  await expect(page.locator('.hoso-hero-range time').nth(1)).toHaveText('12.27');
  await expect(page.locator('.hoso-board-progress')).toHaveAttribute('aria-label', /\/ 4 次$/);
  await expect(notice).toHaveCount(0);
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');

  // ---------- 分支 B：15s 超时 → 停止轮询，保留旧列表并显示 P4 超时文案黄旗 ----------
  const page2 = await context.newPage();
  await mockCovers(page2);
  await page2.clock.setFixedTime(new Date(startIso));
  let get2 = 0;
  await page2.route(GET_PATTERN, async (route) => {
    get2 += 1;
    if (get2 === 1) return json(route, 200, initialBody);
    return json(route, 200, oldWeek200);
  });
  await page2.goto('/');
  await expect(page2.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(page2.locator('#schedule-title')).toHaveText('周日更新');

  await page2.clock.setFixedTime(new Date('2026-12-21T00:00:02+08:00'));
  const notice2 = globalNotice(page2);
  await expect(notice2).toHaveText('正在载入本周新排期，当前显示 12.19 19:00 的排期', { timeout: 8000 });
  await expect.poll(() => get2, { timeout: 8000 }).toBe(2);

  await expect(notice2).toHaveText('本周新排期等待超时，当前显示 12.19 19:00 的排期', {
    timeout: 22_000,
  });
  await expect(notice2).toHaveAttribute('data-flag', '注意');
  await expect(page2.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page2)).toHaveCount(9);
  await expect(page2.locator('.hoso-hero-range time').nth(0)).toHaveText('12.14');
  await expect(page2.locator('.hoso-board-date-dot')).toHaveText('12.20');
  const countAtTimeout = get2;
  await page2.waitForTimeout(4500);
  expect(get2).toBe(countAtTimeout);
  await expect(page2.locator('#schedule-title')).toHaveText('周日更新');
  await page2.close();
});

test('[T10-RM] prefers-reduced-motion：后台手动刷新不弹窗且 toast 无动画；口令 working 静态 24 格', async ({
  page,
  context,
}) => {
  const nowIso = FIXTURE_NOWS.ready;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openFixed(page, nowIso, readyBody(nowIso));

  // 1) 非口令后台刷新：不弹窗，顶栏 aria-busy=true，toast 显示且无动画
  const bgGate = makeGate();
  let bgPost = 0;
  await page.route(POST_PATTERN, async (route) => {
    bgPost += 1;
    await bgGate.promise;
    await json(route, 200, readyBody('2026-12-19T19:01:00+08:00'));
  });
  await page.locator('header').getByRole('button', { name: '更新数据' }).click();
  await expect.poll(() => bgPost).toBe(1);
  const refreshBtn = page.locator('.hoso-refresh-btn');
  await expect(refreshBtn).toHaveAttribute('aria-busy', 'true');
  await expect(refreshBtn).toBeDisabled();
  await expect(page.locator('dialog.refresh-dialog')).toHaveCount(0);
  const bgRunning = await page.evaluate(() =>
    document.getAnimations().filter((a) => a.playState === 'running').length,
  );
  expect(bgRunning).toBe(0);

  bgGate.release();
  const bgToast = page.locator('.ef-toast');
  await expect(bgToast).toBeVisible();
  await expect(bgToast).toHaveText('排期已更新，本周 81 次');
  await expect(page.locator('dialog.refresh-dialog')).toHaveCount(0);
  const bgToastAnim = await bgToast.evaluate((el) => getComputedStyle(el).animationName);
  expect(bgToastAnim).toBe('none');

  // 2) 口令模式触发弹窗内 working：测试 UnknownProgress 的 .hoso-rm-only 与静态 24 格
  const page2 = await context.newPage();
  await page2.emulateMedia({ reducedMotion: 'reduce' });
  await openFixed(page2, nowIso, readyBody(nowIso, { authRequired: true }));
  const gate = makeGate();
  let postCount = 0;
  await page2.route(POST_PATTERN, async (route) => {
    postCount += 1;
    await gate.promise;
    await json(route, 200, readyBody('2026-12-19T19:01:00+08:00', { authRequired: true }));
  });

  await page2.locator('header').getByRole('button', { name: '更新数据' }).click();
  const dialog = page2.locator('dialog.refresh-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('管理口令').fill('rm-secret');
  await dialog.locator('.refresh-start-btn').click();
  await expect.poll(() => postCount).toBe(1);
  const working = dialog.locator('.refresh-working');
  await expect(working).toBeVisible();
  const progress = working.locator('.ef-progress.is-unknown');
  await expect(progress).toHaveAttribute('role', 'progressbar');
  await expect(progress).toHaveAttribute('aria-valuetext', '进度未知');
  await expect(progress).toHaveAttribute('aria-label', '正在更新数据');

  const rmText = working.locator('.hoso-rm-only');
  await expect(rmText).toBeVisible();
  await expect(rmText).toHaveText('正在更新');
  await expect(working.locator('.hoso-progress-text')).toHaveText('正在拉取最新排期，可关闭窗口后台继续');
  await expect(working.locator('.refresh-working-btn')).toHaveCount(0);
  const barStyle = await working.locator('.ef-progress.is-unknown > i').evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      cells: cs.getPropertyValue('--cells').trim(),
      backgroundImage: cs.backgroundImage,
      maskImage: cs.maskImage || cs.webkitMaskImage,
      animationName: cs.animationName,
    };
  });
  expect(barStyle.cells).toBe('24');
  expect(barStyle.backgroundImage).toContain('rgb(255, 250, 0)');
  expect(barStyle.backgroundImage).toContain('25%');
  expect(barStyle.maskImage).toContain('repeating-linear-gradient');
  expect(barStyle.animationName).toBe('none');

  await expect(page2.locator('.hoso-refresh-btn')).toHaveAttribute('aria-busy', 'true');
  const runningAnimations = await page2.evaluate(() =>
    document
      .getAnimations()
      .filter((animation) => animation.playState === 'running')
      .map((animation) => (animation as CSSAnimation).animationName ?? 'unknown'),
  );
  expect(runningAnimations).toEqual([]);

  // 放行成功：弹窗自动关闭、toast 显示且无动画
  gate.release();
  await expect(dialog).toHaveCount(0);
  const toast = page2.locator('.ef-toast');
  await expect(toast).toBeVisible();
  await expect(toast).toHaveText('排期已更新，本周 81 次');
  const toastAnimations = await page2.evaluate(() => {
    const el = document.querySelector('.ef-toast');
    if (!el) return ['missing'];
    return getComputedStyle(el).animationName === 'none' ? [] : [getComputedStyle(el).animationName];
  });
  expect(toastAnimations).toEqual([]);
  await expect(toast).toHaveCount(0, { timeout: 4000 });
  await page2.close();
});

test('[T10-FIX-BUSY] 冻结 meta.refreshing:true 不产生永久忙碌态，后台忙碌只由客户端 working 驱动', async ({
  page,
}) => {
  const nowIso = FIXTURE_NOWS.ready;
  await openFixed(page, nowIso, readyBody(nowIso, { refreshing: true }));

  const headerRefresh = page.locator('header').getByRole('button', { name: '更新数据' });
  await expect(headerRefresh).toHaveAttribute('aria-busy', 'false');
  await expect(headerRefresh).toBeEnabled();
  await expect(page.locator('.hoso-refresh-btn')).toContainText('更新数据');
  await expect(page.locator('.hoso-refresh-btn')).not.toHaveClass(/ef-done/);
  await expect(globalNotice(page)).toHaveCount(0);
  await page.waitForTimeout(600);
  await expect(headerRefresh).toHaveAttribute('aria-busy', 'false');
  await expect(headerRefresh).toBeEnabled();
  await expect(globalNotice(page)).toHaveCount(0);

  // 客户端 working：顶栏 busy 但不弹窗、无全局黄旗；成功后进冷却并出 toast
  const gate = makeGate();
  let postCount = 0;
  await page.route(POST_PATTERN, async (route) => {
    postCount += 1;
    await gate.promise;
    await json(route, 200, readyBody('2026-12-19T19:01:00+08:00'));
  });
  await headerRefresh.click();
  await expect.poll(() => postCount).toBe(1);
  await expect(page.locator('.hoso-refresh-btn')).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('.hoso-refresh-btn')).toBeDisabled();
  await expect(page.locator('.hoso-refresh-btn')).toHaveAttribute('aria-label', '更新中…');
  await expect(page.locator('dialog.refresh-dialog')).toHaveCount(0);
  await expect(globalNotice(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(12);

  gate.release();
  await expect(page.locator('.hoso-refresh-btn')).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('.hoso-refresh-btn')).toBeDisabled();
  await expect(page.locator('.hoso-refresh-btn')).toHaveAttribute('aria-label', /^冷却 \d+s$/);
  await expect(globalNotice(page)).toHaveCount(0);
  await expect(page.locator('.ef-toast')).toHaveText('排期已更新，本周 81 次');
});

test('[T10-FIX-ROLLOVER-REFRESH] 跨周等待期间手动更新返回旧周：冻结 UI 不变，成功收尾且轮询继续', async ({
  page,
}) => {
  const startIso = '2026-12-20T23:59:58+08:00';
  const initialBody = readyBody(startIso);
  const oldWeek200 = readyBody('2026-12-21T00:00:03+08:00', { isStale: true });
  const oldWeekPost = readyBody('2026-12-21T00:00:04+08:00', { isStale: true });
  oldWeekPost.meta.weekTotal = 7;
  oldWeekPost.meta.generatedAt = '2026-12-20T15:31:00.000Z';

  await mockCovers(page);
  await page.clock.setFixedTime(new Date(startIso));
  let getCount = 0;
  await page.route(GET_PATTERN, async (route) => {
    getCount += 1;
    if (getCount === 1) return json(route, 200, initialBody);
    return json(route, 200, oldWeek200);
  });
  const postGate = makeGate();
  let postCount = 0;
  await page.route(POST_PATTERN, async (route) => {
    postCount += 1;
    await postGate.promise;
    await json(route, 200, oldWeekPost);
  });

  await page.goto('/');
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);
  await expect(page.locator('.hoso-board-date-dot')).toHaveText('12.20');
  await expect(page.locator('#data')).toContainText('2026.12.19 19:00');
  expect(getCount).toBe(1);

  // 推过周一 00:00 进入跨周等待态：冻结旧周周日
  await page.clock.setFixedTime(new Date('2026-12-21T00:00:02+08:00'));
  const notice = globalNotice(page);
  await expect(notice).toHaveText('正在载入本周新排期，当前显示 12.19 19:00 的排期', { timeout: 8000 });
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);
  await expect(page.locator('.hoso-board-zh')).toHaveText('周日');

  await installDoneObserver(page);
  const doneCount = () => page.evaluate(() => (window as unknown as { __hosoDone: number }).__hosoDone);

  // 手动更新：后台直接 POST 不弹窗；返回旧周仍按成功收尾（toast / 冷却 / doneNonce）但不改冻结 UI
  await page.locator('header').getByRole('button', { name: '更新数据' }).click();
  await expect.poll(() => postCount).toBe(1);
  await expect(page.locator('dialog.refresh-dialog')).toHaveCount(0);
  await expect(page.locator('.hoso-refresh-btn')).toHaveAttribute('aria-busy', 'true');
  postGate.release();

  await expect(page.locator('.ef-toast')).toHaveText('排期已更新，本周 7 次');
  await expect.poll(doneCount).toBe(1);
  await expect(page.locator('dialog.refresh-dialog')).toHaveCount(0);
  const topBtn = page.locator('.hoso-refresh-btn');
  await expect(topBtn).toHaveAttribute('aria-busy', 'false');
  await expect(topBtn).toBeDisabled();
  await expect(topBtn).toHaveAttribute('aria-label', /^冷却 \d+s$/);

  // 冻结 UI 完全不变
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);
  await expect(page.locator('.hoso-board-date-dot')).toHaveText('12.20');
  await expect(page.locator('.hoso-board-zh')).toHaveText('周日');
  await expect(page.locator('.hoso-hero-range time').nth(0)).toHaveText('12.14');
  await expect(page.locator('.hoso-hero-range time').nth(1)).toHaveText('12.20');
  await expect(page.locator('.hoso-board-progress')).toHaveAttribute('aria-label', /\/ 81 次$/);
  await expect(page.locator('#data')).toContainText('2026.12.19 19:00');
  await expect(page.locator('#data')).not.toContainText('23:31');
  await expect(notice).toHaveText('正在载入本周新排期，当前显示 12.19 19:00 的排期');

  // 冷却中按钮禁用点击不弹窗、不发新 POST；等待态未被退出，2s 轮询继续
  await topBtn.click({ force: true });
  await expect(page.locator('dialog.refresh-dialog')).toHaveCount(0);
  expect(postCount).toBe(1);
  const countBefore = getCount;
  await expect.poll(() => getCount, { timeout: 6000 }).toBeGreaterThan(countBefore);
  await expect(page.locator('#schedule-title')).toHaveText('周日更新');
  await expect(rows(page)).toHaveCount(9);
  await expect(page.locator('.hoso-board-date-dot')).toHaveText('12.20');
});

test('[T10-DESC-ZH] 中文简介优先、英文折叠、只有英文直出、无来源段落、双空整块不渲染', async ({ page }) => {
  const body = readyBody();
  const satItems = body.items
    .filter((item) => item.weekday === 6)
    .sort((a, b) => a.airingAt - b.airingAt);
  expect(satItems).toHaveLength(12);

  // 行 A：中文 + 英文原文折叠 + 来源字段（来源字段不得渲染）
  const rowA = satItems[1];
  const englishA = rowA.description.trim();
  expect(englishA).not.toBe('');
  rowA.descriptionZh = '中文剧情简介甲。';
  rowA.descriptionSource = 'bangumi';
  rowA.descriptionSourceUrl = 'https://bgm.tv/subject/12345';

  // 行 B：只有中文（无英文原文 → 不出现折叠；自译来源不渲染）
  const rowB = satItems[2];
  rowB.descriptionZh = '中文剧情简介乙。';
  rowB.description = '';
  rowB.descriptionSource = 'self';
  rowB.descriptionSourceUrl = null;

  // 行 C：只有英文
  const rowC = satItems[3];
  rowC.descriptionZh = '';
  rowC.descriptionSource = null;
  rowC.descriptionSourceUrl = null;
  rowC.description = 'English synopsis only.';

  // 行 D：中文与英文皆空
  const rowD = satItems[4];
  rowD.descriptionZh = '';
  rowD.descriptionSource = null;
  rowD.descriptionSourceUrl = null;
  rowD.description = '';

  await openFixed(page, FIXTURE_NOWS.ready, body);
  const listRows = rows(page);
  await expect(listRows).toHaveCount(12);
  const dialog = page.locator('dialog.detail-dialog');
  const descText = dialog.locator('.detail-desc > .detail-desc-text');
  const openRow = async (index: number) => {
    await listRows.nth(index).click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('open', '');
  };
  const closeDialog = async () => {
    await dialog.locator('.detail-close').click();
    await expect(dialog).toHaveCount(0);
  };

  // 行 A：中文优先 + 英文折叠可键盘展开/收起，无来源段落/来源链接
  await openRow(1);
  await expect(descText).toHaveText('中文剧情简介甲。');

  const detailsA = dialog.locator('details.detail-desc-original');
  await expect(detailsA).toHaveCount(1);
  await expect(detailsA).not.toHaveAttribute('open', '');
  const summaryA = detailsA.locator('summary.detail-desc-original-summary');
  await expect(summaryA).toHaveText('查看英文原文');
  const originalTextA = detailsA.locator('p.detail-desc-original-text');
  await expect(originalTextA).toHaveAttribute('lang', 'en');
  await expect(originalTextA).toHaveText(englishA);

  await expect(dialog.locator('.detail-close')).toBeFocused();
  for (let i = 0; i < 6 && !(await summaryA.evaluate((el) => el === document.activeElement)); i += 1) {
    await page.keyboard.press('Tab');
  }
  await expect(summaryA).toBeFocused();
  const summaryFocus = await summaryA.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth };
  });
  expect(summaryFocus.outlineStyle).not.toBe('none');
  expect(summaryFocus.outlineWidth).toBe('2px');
  const summaryBox = await summaryA.boundingBox();
  expect(summaryBox).not.toBeNull();
  expect(summaryBox!.height).toBeGreaterThanOrEqual(44);

  await summaryA.click();
  await expect(detailsA).toHaveAttribute('open', '');
  await expect(originalTextA).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  const narrow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(narrow.scrollWidth).toBeLessThanOrEqual(narrow.clientWidth);
  const panelBox = await dialog.locator('.detail-panel').boundingBox();
  expect(panelBox).not.toBeNull();
  expect(panelBox!.x).toBeGreaterThanOrEqual(-0.5);
  expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(375 + 0.5);
  await page.setViewportSize({ width: 1440, height: 900 });

  await summaryA.focus();
  await page.keyboard.press('Enter');
  await expect(detailsA).not.toHaveAttribute('open', '');
  await expect(originalTextA).toBeHidden();

  await expect(dialog.locator('.detail-desc-source')).toHaveCount(0);
  await expect(dialog.locator('a[href*="subject/12345"]')).toHaveCount(0);
  expect(await dialog.innerText()).not.toContain('简介来源');
  await closeDialog();

  // 行 B：只有中文 → 显示中文，无英文折叠，无来源
  await openRow(2);
  await expect(descText).toHaveText('中文剧情简介乙。');
  await expect(dialog.locator('details.detail-desc-original')).toHaveCount(0);
  await expect(dialog.locator('.detail-desc-source')).toHaveCount(0);
  expect(await dialog.innerText()).not.toContain('简介来源');
  await closeDialog();

  // 行 C：只有英文 → 直接显示英文正文，不显示「暂无中文简介」、无折叠、无来源
  await openRow(3);
  await expect(descText).toHaveText('English synopsis only.');
  await expect(dialog.locator('.detail-desc')).toContainText('简介');
  await expect(dialog.locator('details.detail-desc-original')).toHaveCount(0);
  await expect(dialog.locator('.detail-desc-source')).toHaveCount(0);
  expect(await dialog.innerText()).not.toContain('暂无中文简介');
  await closeDialog();

  // 行 D：中英文皆空 → .detail-desc 整块不渲染，无「暂无简介。」
  await openRow(4);
  await expect(dialog.locator('.detail-desc')).toHaveCount(0);
  await expect(dialog.locator('details.detail-desc-original')).toHaveCount(0);
  await expect(dialog.locator('.detail-desc-source')).toHaveCount(0);
  expect(await dialog.innerText()).not.toContain('暂无简介');
  await closeDialog();
});
