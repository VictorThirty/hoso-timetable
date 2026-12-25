import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test, type Page } from '@playwright/test';

import {
  FIXTURE_NOWS,
  SCREENSHOT_DIR,
  corsHeaders,
  expectNoHorizontalOverflow,
  gotoReady,
  mockFollowsApi,
  openDetailByKeyboard,
} from './helpers';

/**
 * Task 11 响应式 / 弹窗边界 / 视觉预算验收（P15、[VISUAL]）。
 * 截图写入 test-results/screenshots/{width}-{theme}.png 及弹窗边界图，供人工目检。
 */

test.describe.configure({ timeout: 180_000 });

const READY_NOW = FIXTURE_NOWS.ready;
const rows = (page: Page) => page.locator('.sched-list .sched-row');

interface Viewport {
  width: number;
  height: number;
}

const VIEWPORTS: Viewport[] = [
  { width: 375, height: 812 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
];

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  const current = await page.locator('html').getAttribute('data-theme');
  if (current === theme) return;
  await page.locator('header').getByRole('button', { name: `切换为${theme === 'dark' ? '深色' : '浅色'}主题` }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  // 等 120ms 的颜色过渡完全落地再截图/审计，避免拍到中间态的灰底灰字
  await page.waitForTimeout(220);
}

/** 命令栏单行、不重叠、无内部横向滚动。 */
async function expectCommandBarSingleRow(page: Page): Promise<void> {
  const header = page.locator('header.hoso-cmdbar');
  await expect(header).toBeVisible();
  const info = await header.evaluate((el) => {
    const cs = getComputedStyle(el);
    const boxes = Array.from(el.children).map((child) => {
      const r = child.getBoundingClientRect();
      return { tag: child.tagName, cls: String(child.className), left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width };
    });
    return { wrap: cs.flexWrap, height: el.getBoundingClientRect().height, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, boxes };
  });
  expect(info.wrap).toBe('nowrap');
  expect(info.height).toBeLessThanOrEqual(68);
  expect(info.scrollWidth).toBeLessThanOrEqual(info.clientWidth + 1);
  const visible = info.boxes.filter((box) => box.width > 0);
  for (let i = 1; i < visible.length; i += 1) {
    expect(visible[i].left, `命令栏重叠 ${info.boxes[i].cls}`).toBeGreaterThanOrEqual(visible[i - 1].right - 1);
  }
}

interface DialogBoundaryInfo {
  overflowY: string;
  columns: string[];
  areas: string;
  dialogBox: DOMRect;
  closeBox: DOMRect;
  viewportWidth: number;
}

/** 详情/更新弹窗：内部可滚、关闭按钮始终在面板内可见。 */
async function expectDialogBoundary(page: Page, kind: 'detail' | 'refresh'): Promise<DialogBoundaryInfo> {
  const dialog = page.locator(`dialog.${kind}-dialog`);
  await expect(dialog).toBeVisible();
  const info = await dialog.evaluate((el, k) => {
    const scroll = el.querySelector(k === 'detail' ? '.detail-scroll' : '.refresh-scroll') as HTMLElement;
    const close = el.querySelector(k === 'detail' ? '.detail-close' : '.refresh-close') as HTMLElement;
    const dialogBox = el.getBoundingClientRect();
    const closeBox = close.getBoundingClientRect();
    const cs = getComputedStyle(scroll);
    return {
      overflowY: cs.overflowY,
      columns: cs.gridTemplateColumns.split(' ').filter(Boolean),
      areas: cs.gridTemplateAreas,
      dialogBox: dialogBox.toJSON(),
      closeBox: closeBox.toJSON(),
      viewportWidth: document.documentElement.clientWidth,
    };
  }, kind);
  expect(info.overflowY).toBe('auto');
  expect(info.dialogBox.left).toBeGreaterThanOrEqual(-0.5);
  expect(info.dialogBox.right).toBeLessThanOrEqual(info.viewportWidth + 0.5);
  expect(info.closeBox.left).toBeGreaterThanOrEqual(info.dialogBox.left - 0.5);
  expect(info.closeBox.right).toBeLessThanOrEqual(info.dialogBox.right + 0.5);
  expect(info.closeBox.top).toBeGreaterThanOrEqual(info.dialogBox.top - 0.5);
  expect(info.closeBox.bottom).toBeLessThanOrEqual(info.dialogBox.bottom + 0.5);
  expect(info.closeBox.width).toBeGreaterThanOrEqual(40);
  await expectNoHorizontalOverflow(page);
  return info;
}

test('[P15] 三档响应式与弹窗边界', async ({ page }) => {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await gotoReady(page, 'ready', READY_NOW);
  const genres = page.getByRole('group', { name: '按类型筛选' });
  const rail = page.getByRole('group', { name: '按星期筛选' });

  for (const vp of VIEWPORTS) {
    await page.setViewportSize(vp);
    await expectNoHorizontalOverflow(page);
    await expectCommandBarSingleRow(page);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${vp.width}-${theme}.png`) });
    }
    await setTheme(page, 'light');

    if (vp.width === 375) {
      // 七日轨 7 列每列 ≥44×88；命令栏四项可见；触控 chips 44；输入 ≥16；长标题不撑宽
      const days = rail.locator('button.hoso-rail-day');
      await expect(days).toHaveCount(7);
      for (let i = 0; i < 7; i += 1) {
        const box = await days.nth(i).boundingBox();
        expect(box, `七日轨第 ${i + 1} 列`).not.toBeNull();
        expect(box!.width).toBeGreaterThanOrEqual(44);
        expect(box!.height).toBeGreaterThanOrEqual(88);
      }
      for (const selector of ['.hoso-brand', '.hoso-cmd-clock', '.hoso-theme-btn', '.hoso-refresh-btn']) {
        await expect(page.locator(`header ${selector}`)).toBeVisible();
      }
      const chip = genres.locator('button.hoso-genre').first();
      expect(Math.round((await chip.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
      const inputFont = await page.locator('input[type="search"]').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      expect(inputFont).toBeGreaterThanOrEqual(16);
      const titleStyle = await rows(page).first().locator('.sched-title').evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          whiteSpace: cs.whiteSpace,
          overflowX: cs.overflowX,
          textOverflow: cs.textOverflow,
          wrap: cs.overflowWrap,
          width: el.getBoundingClientRect().width,
          scrollWidth: el.scrollWidth,
        };
      });
      // 单行省略：nowrap + hidden + ellipsis；长标题自身 scrollWidth>clientWidth 属正常截断，页面整体不得横向溢出
      expect(titleStyle.whiteSpace).toBe('nowrap');
      expect(titleStyle.overflowX).toBe('hidden');
      expect(titleStyle.textOverflow).toBe('ellipsis');
      expect(titleStyle.wrap).not.toBe('anywhere');
      expect(titleStyle.width).toBeLessThanOrEqual(vp.width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 0.5)).toBe(true);
      // 紧凑七日卡：CSS min-height 92px（移动端），且 MON 英文缩写与「N 次」仍可见；无可见「七天放送」标题
      const railMinH = await days.first().evaluate((el) => parseFloat(getComputedStyle(el).minHeight));
      expect(railMinH).toBe(92);
      await expect(days.first().locator('.hoso-rail-en')).toHaveText('MON');
      await expect(days.first().locator('.hoso-rail-en')).toBeVisible();
      await expect(days.first().locator('.hoso-rail-unit')).toBeVisible();
      await expect(page.locator('#rail-title')).toHaveClass(/hoso-sr-only/);
      expect(await genres.evaluate((el) => getComputedStyle(el).flexWrap)).toBe('wrap');
      expect(await page.locator('.hoso-aside').evaluate((el) => getComputedStyle(el).position)).not.toBe('sticky');
      // 0 追番窄屏不渲染 #follows，侧栏仅 #next/#data 两块
      expect(await page.locator('aside.hoso-aside > section').evaluateAll((els) => els.map((el) => el.id))).toEqual(['next', 'data']);
    } else if (vp.width === 768) {
      // 721–900：仍是桌面四列行、侧栏非 sticky 且在列表后、chips 可换行
      const inner = await rows(page).first().locator('.sched-row-inner').evaluate((el) => {
        const cs = getComputedStyle(el);
        return { cols: cs.gridTemplateColumns.split(' ').filter(Boolean).length, areas: cs.gridTemplateAreas };
      });
      expect(inner.cols).toBe(4);
      expect(inner.areas).toContain('time cover body side');
      const aside = page.locator('.hoso-aside');
      expect(await aside.evaluate((el) => getComputedStyle(el).position)).not.toBe('sticky');
      // 结果区单列：侧栏整体落在列表之后（其内部两块并排）
      expect(await page.locator('.hoso-results').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(1);
      expect(await aside.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(2);
      expect(await aside.locator('> section').evaluateAll((els) => els.map((el) => el.id))).toEqual(['next', 'data']);
      expect((await aside.boundingBox())!.y).toBeGreaterThan((await page.locator('.sched-list').boundingBox())!.y);
      expect(await genres.evaluate((el) => getComputedStyle(el).flexWrap)).toBe('wrap');
    } else {
      // ≥901：侧栏 sticky + 紧凑首屏：看板紧凑、七日卡 min-height 88px、首屏前 3 行条目完整落在 900px 视口内
      expect(await page.locator('.hoso-aside').evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
      const inner = await rows(page).first().locator('.sched-row-inner').evaluate((el) =>
        getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length,
      );
      expect(inner).toBe(4);
      const compact = await page.evaluate(() => {
        const board = document.querySelector('.hoso-board')!.getBoundingClientRect();
        const firstRail = document.querySelector('.hoso-rail-day') as HTMLElement;
        const items = Array.from(document.querySelectorAll('.sched-item')).slice(0, 3).map((el) => el.getBoundingClientRect());
        return {
          boardHeight: board.height,
          railMinH: parseFloat(getComputedStyle(firstRail).minHeight),
          firstTop: items[0]?.top ?? Infinity,
          lastBottom: items[items.length - 1]?.bottom ?? Infinity,
          innerHeight: window.innerHeight,
        };
      });
      expect(compact.boardHeight).toBeLessThan(110);
      expect(compact.railMinH).toBe(88);
      expect(compact.firstTop).toBeLessThan(560);
      expect(compact.lastBottom).toBeLessThanOrEqual(compact.innerHeight);
    }
  }

  // ---------- 详情弹窗 640 / 641 / 719 / 720 ----------
  await page.setViewportSize({ width: 1440, height: 900 });
  const { dialog } = await openDetailByKeyboard(page, 0);
  for (const width of [640, 641, 719, 720]) {
    await page.setViewportSize({ width, height: 900 });
    const info = await expectDialogBoundary(page, 'detail');
    const first = parseFloat(info.columns[0]);
    if (width <= 640) {
      expect(info.areas).toContain('cover heading');
      expect(info.areas).toContain('fields fields');
      expect(first).toBeCloseTo(104, 0);
    } else if (width <= 719) {
      expect(info.columns).toHaveLength(2);
      expect(first).toBeCloseTo(136, 0); // 8.5rem 窄双列
    } else {
      expect(info.columns).toHaveLength(2);
      expect(first).toBeCloseTo(176, 0); // 11rem 标准双列
    }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${width}-light-detail.png`) });
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // ---------- 更新弹窗 640 / 641 / 719 / 720（authRequired=true 走口令弹窗稳定打开，无冷却） ----------
  // 正常后台刷新不再弹窗；用独立页面避免改动本页 route/时钟与状态。
  const refreshPage = await page.context().newPage();
  await gotoReady(refreshPage, 'ready', READY_NOW, { authRequired: true });
  await refreshPage.locator('header').getByRole('button', { name: '更新数据' }).click();
  const refreshDialog = refreshPage.locator('dialog.refresh-dialog');
  await expect(refreshDialog).toBeVisible();
  await expect(refreshDialog.locator('input')).toBeVisible();
  for (const width of [640, 641, 719, 720]) {
    await refreshPage.setViewportSize({ width, height: 900 });
    await expectDialogBoundary(refreshPage, 'refresh');
    await refreshPage.screenshot({ path: path.join(SCREENSHOT_DIR, `${width}-light-refresh.png`) });
  }
  await refreshPage.locator('.refresh-close').click();
  await expect(refreshDialog).toHaveCount(0);
  // 直接关闭口令弹窗未发起刷新，顶栏按钮不进入冷却
  const refreshBtn = refreshPage.locator('header .hoso-refresh-btn');
  await expect(refreshBtn).toBeEnabled();
  await expect(refreshBtn).toHaveAttribute('aria-label', '更新数据');
  await refreshPage.close();
});

test('[VISUAL] 颜色/形状预算', async ({ page }) => {
  // 0 追番干净首屏：已追按钮也是黄底，不在本用例引入追番以免撑大 yellowBig 计数口径
  await gotoReady(page, 'ready', READY_NOW);
  await expect(page.locator('.is-following')).toHaveCount(0);
  await expect(page.locator('.hoso-hero-hollow')).toHaveCount(0);
  // endfield.css 里唯一的 radial-gradient 是 :root[data-ef-ground='grid'] 下
  // .ef-contours::before 的遮罩（不是装饰性背景渐变）；本项目用 data-ef-ground="contours"。
  // 静态断言把这一点写进规则，动态审计同时覆盖伪元素，避免 body * 漏检造成空验证。
  const kitCss = readFileSync(path.resolve('src/vendor/endfield/endfield.css'), 'utf8');
  const radialLines = kitCss.split(/\r?\n/).filter((line) => line.includes('radial-gradient'));
  expect(radialLines.length).toBeGreaterThan(0);
  for (const line of radialLines) {
    expect(line).toMatch(/(?:-webkit-)?mask:\s*radial-gradient/);
  }
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    const audit = await page.evaluate(() => {
      const elements = Array.from(document.querySelectorAll('body *'));
      const radius = elements.filter((el) => getComputedStyle(el).borderRadius !== '0px').length;
      const textShadow = elements.filter((el) => getComputedStyle(el).textShadow !== 'none').length;
      const shadows: string[] = [];
      const backgrounds: { cls: string; image: string }[] = [];
      const twoTone: string[] = [];
      const oversized: string[] = [];
      // brief 逐字白名单：.ef-btn/.ef-chip/.ef-tag/.ef-state/.ef-panel.cut-*/.ef-seal/.ef-tri；
      // 不借「等切角/选中/徽章类」自行扩充，也不放松 .ef-panel 的 cut-* 限制。
      const cutClasses = /\b(ef-btn|ef-chip|ef-tag|ef-state|ef-seal|ef-tri)\b/;
      const panelCutClass = /(?:^|\s)cut-[\w-]+/;
      // 大面积装饰渐变不得出现：白名单渐变仅限小面积切角/选中/徽章与进度/高亮指示器。
      // 6000px² 远高于实测 chip(2703)/seal(1296)/进度条(4396)/marker(1753)，远低于看板(>100000)。
      // 唯一例外是 brief 明许的「斜线纹硬影」独立元素（hoso-board-shadow 的 repeating-linear-gradient）。
      const SMALL_AREA_CAP = 6000;
      for (const el of elements) {
        const cs = getComputedStyle(el);
        const cls = String(el.className);
        const label = `${el.tagName}.${cls.split(' ')[0]}`;
        const rect = el.getBoundingClientRect();
        const area = rect.width * rect.height;
        if (cs.boxShadow !== 'none') {
          const parts = cs.boxShadow.split(/\s+/);
          const inset = parts.includes('inset');
          const lengths = parts.filter((p) => /^-?[\d.]+px$/.test(p)).map(parseFloat);
          const blur = lengths[2] ?? 0;
          const ok = inset && blur === 0 && lengths.every((v) => Math.abs(v) <= 4);
          if (!ok) shadows.push(`${label}:${cs.boxShadow}`);
        }
        if (cs.backgroundImage !== 'none') {
          const image = cs.backgroundImage;
          // 透明停靠点不算颜色；computed 会把 color-mix 解析成 color(srgb ...) 形式，也要计入。
          const colors = (image.match(/(?:rgba?|color)\([^)]+\)/g) ?? []).filter(
            (c) => !/^rgba\(0,\s*0,\s*0,\s*0\)$/.test(c) && !/\/\s*0\)$/.test(c),
          );
          const distinct = new Set(colors).size;
          const gradientCount = (image.match(/gradient\(/g) ?? []).length;
          const diagonal = /^linear-gradient\((-?45|-?135)deg,/.test(image);
          // 等高线遮罩：只允许 kit 的两张 contour SVG，且不得夹带任何渐变层。
          const urls = image.match(/url\([^)]*\)/g) ?? [];
          const contour = gradientCount === 0 && urls.length > 0 && urls.every((u) => /contour-[ab]\.svg/.test(u));
          // 斜线纹：必须是 ±45°/±135° 的 repeating-linear-gradient，且只有 1 种非透明色。
          const hatch = /^repeating-linear-gradient\((-?45|-?135)deg,/.test(image)
            && gradientCount === 1 && distinct <= 1;
          // 切角渐变：±45°/±135°、单层、单色、brief 白名单类（.ef-panel 必须带 cut-*）、面积封顶。
          const cutAllowed = cutClasses.test(cls) || (/\bef-panel\b/.test(cls) && panelCutClass.test(cls));
          const cut = diagonal && gradientCount === 1 && distinct <= 1 && cutAllowed && area <= SMALL_AREA_CAP;
          // 单色填充渐变：只给 kit 进度条 i 与高亮指示器，面积同样封顶，不开放给任意元素/任意角度的装饰层。
          const indicator = el.matches('.ef-progress > i, .ef-marker');
          const mono = !diagonal && /^linear-gradient\(/.test(image) && gradientCount === 1
            && distinct <= 1 && indicator && area <= SMALL_AREA_CAP;
          if (gradientCount > 0 && distinct >= 2) twoTone.push(`${label}:${image}`);
          if (gradientCount > 0 && area > SMALL_AREA_CAP && !hatch) oversized.push(`${label}:${Math.round(area)}px²`);
          if (!contour && !hatch && !cut && !mono) backgrounds.push({ cls: label, image });
        }
      }
      // 伪元素轮次：body * 不含 ::before/::after，单独检查 pseudo 的 backgroundImage / maskImage。
      // 只允许 .ef-contours::before 的等高线遮罩使用 radial-gradient；任何伪元素装饰背景都不允许。
      const pseudoRadial: { owner: string; pseudo: string; property: string; image: string }[] = [];
      for (const el of elements) {
        for (const pseudo of ['::before', '::after']) {
          const ps = getComputedStyle(el, pseudo);
          const owner = `${el.tagName}.${String(el.className).trim().replace(/\s+/g, '.')}.${pseudo}`;
          for (const [property, value] of [
            ['backgroundImage', ps.backgroundImage],
            ['maskImage', ps.maskImage],
            ['webkitMaskImage', ps.webkitMaskImage],
          ] as const) {
            if (typeof value === 'string' && value.includes('radial-gradient')) {
              pseudoRadial.push({ owner, pseudo, property, image: value });
            }
          }
        }
      }
      const yellowBig = elements
        .filter((el) => getComputedStyle(el).backgroundColor === 'rgb(255, 250, 0)')
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { cls: `${el.tagName}.${String(el.className).split(' ')[0]}`, area: r.width * r.height, top: r.top, bottom: r.bottom };
        })
        .filter((entry) => entry.area >= 3000 && entry.top < 900 && entry.bottom > 0);
      return {
        radius,
        textShadow,
        shadows,
        backgrounds,
        twoTone,
        oversized,
        radial: elements.filter((el) => getComputedStyle(el).backgroundImage.includes('radial-gradient')).length,
        pseudoRadial,
        yellowBig,
        font: getComputedStyle(document.body).fontFamily,
        text: document.body.innerText,
      };
    });
    expect(audit.radius, `${theme} 圆角`).toBe(0);
    expect(audit.textShadow, `${theme} text-shadow`).toBe(0);
    expect(audit.shadows, `${theme} 装饰性投影`).toEqual([]);
    expect(audit.backgrounds, `${theme} 违规背景图`).toEqual([]);
    expect(audit.twoTone, `${theme} 2 色以上装饰性渐变`).toEqual([]);
    expect(audit.oversized, `${theme} 大面积装饰渐变`).toEqual([]);
    expect(audit.radial, `${theme} radial-gradient`).toBe(0);
    expect(
      audit.pseudoRadial.filter((entry) => entry.property === 'backgroundImage'),
      `${theme} 伪元素装饰性 radial-gradient 背景`,
    ).toEqual([]);
    for (const entry of audit.pseudoRadial) {
      expect(entry.owner, '仅允许 .ef-contours::before 的等高线遮罩出现 radial-gradient').toContain('.ef-contours.::before');
      expect(entry.pseudo).toBe('::before');
      expect(['maskImage', 'webkitMaskImage']).toContain(entry.property);
    }
    expect(audit.yellowBig).toHaveLength(1);
    expect(audit.yellowBig[0].cls).toContain('countdown-block');
    expect(audit.text).not.toContain('·');
    expect(audit.font).toContain('Saira');
    expect(audit.font).toContain('Noto Sans SC');
    await expectNoHorizontalOverflow(page);
  }
});

/**
 * Task 4 单文件离线页（plan Review Focus 5）：以 file:// 双击打开构建产物，
 * 断言紧凑单行字标、切角分层、内嵌 serverNow 与零控制台错误。
 */
test('[VISUAL-STANDALONE] 单文件离线页 file:// 外观与紧凑字标', async ({ page }) => {
  // 该用例依赖构建产物；clean checkout 下需先 build:standalone，产物缺失时跳过整个用例。
  test.skip(
    !existsSync(path.resolve('番剧时间表.html')),
    '需先运行 npm run build:standalone 生成离线产物（番剧时间表.html 缺失）',
  );

  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(String(err)));

  // standalone 下 getSchedule 在线优先请求 127.0.0.1:8787（跨源，file:// Origin 为 null）：
  // 统一用带 CORS 头的 Playwright route 拦截，避免依赖本机是否运行真实后端、也避免 CORS/404 控制台报错。
  const html = readFileSync(path.resolve('番剧时间表.html'), 'utf8');
  const embeddedMatch = /<script id="hoso-standalone-data">window\.__HOSO_STANDALONE_DATA__ = ([\s\S]*?);<\/script>/.exec(html);
  const embeddedRaw = embeddedMatch?.[1] ?? '';
  // serializeEmbeddedData 会在 JSON 两侧包裹 DATA_BEGIN/DATA_END 注释标记，截取首个 { 到末个 }。
  const jsonStart = embeddedRaw.indexOf('{');
  const jsonEnd = embeddedRaw.lastIndexOf('}');
  const embeddedData = jsonStart >= 0 && jsonEnd > jsonStart ? JSON.parse(embeddedRaw.slice(jsonStart, jsonEnd + 1)) : null;
  await page.route('http://127.0.0.1:8787/api/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders(request), body: '' });
      return;
    }
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/schedule' && embeddedData) {
      // 返回与内嵌快照一致的 200 排期，serverNow 对齐固定时钟：既验证在线优先路径，又与内嵌快照展示一致
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { ...corsHeaders(request), 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          ...embeddedData,
          serverNow: new Date('2026-12-14T08:00:00+08:00').toISOString(),
        }),
      });
      return;
    }
    if (pathname === '/api/follows' || pathname.startsWith('/api/follows/')) {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { ...corsHeaders(request), 'Cache-Control': 'no-store' },
      body: JSON.stringify(pathname === '/api/health' ? { app: 'hoso-timetable' } : { ok: true }),
    });
  });
  await mockFollowsApi(page);

  // 内嵌快照为 12.14 周（仅 13 条周一排期）；固定到当天早间保证状态带存在下一部按钮（真实墙钟 12.25 已全部播出无 .hoso-next）。
  await page.clock.setFixedTime(new Date('2026-12-14T08:00:00+08:00'));
  const standaloneUrl = pathToFileURL(path.resolve('番剧时间表.html')).href;
  await page.goto(standaloneUrl);
  await expect(page.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');

  const h1 = page.locator('h1');
  await expect(h1).toHaveText('本周放送');
  await expect(page.locator('.hoso-hero-hollow')).toHaveCount(0);
  await expect(page.locator('.hoso-hero-cta')).toHaveCount(0);
  await expect(page.locator('.hoso-hero-range')).toBeVisible();
  await expect(page.locator('.hoso-hero-range time')).toHaveCount(2);
  const h1FontSize = await h1.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(h1FontSize).toBeGreaterThanOrEqual(48);
  expect(h1FontSize).toBeLessThanOrEqual(56);

  // 切角分层：状态带下一部按钮与七日卡切角保留。
  await expect(page.locator('.hoso-board .hoso-next')).toBeVisible();
  const nextClip = await page.locator('.hoso-next').evaluate((el) => getComputedStyle(el).clipPath);
  expect(nextClip).toMatch(/calc\(100% - \d+(?:\.\d+)?px\) 0px/);
  expect(nextClip).toMatch(/100% \d+(?:\.\d+)?px/);
  expect(nextClip).not.toContain('100% calc(100% - 10px)');
  const railClip = await page.locator('.hoso-rail-day').first().evaluate((el) => getComputedStyle(el).clipPath);
  expect(railClip).toContain('polygon');
  expect(railClip).toMatch(/\d+(?:\.\d+)?px 0px/);
  expect(railClip).toMatch(/0px \d+(?:\.\d+)?px/);

  // 内嵌快照带 serverNow（字符串且可解析），双击即用。
  const serverNow = await page.evaluate(() =>
    (window as unknown as { __HOSO_STANDALONE_DATA__?: { serverNow?: unknown } })
      .__HOSO_STANDALONE_DATA__?.serverNow,
  );
  expect(typeof serverNow).toBe('string');
  expect(Number.isNaN(Date.parse(serverNow as string))).toBe(false);

  // 无控制台错误（等一拍让首屏稳定）。
  await page.waitForTimeout(300);
  expect(consoleErrors, `file:// 控制台错误: ${consoleErrors.join(' | ')}`).toEqual([]);
});
