import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test, type Page } from '@playwright/test';

import {
  FIXTURE_NOWS,
  SCREENSHOT_DIR,
  expectNoHorizontalOverflow,
  gotoReady,
  json,
  makeBody,
  mockRefresh,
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
        return { wrap: cs.overflowWrap, width: el.getBoundingClientRect().width, scrollWidth: el.scrollWidth };
      });
      expect(['anywhere', 'break-word']).toContain(titleStyle.wrap);
      expect(titleStyle.scrollWidth).toBeLessThanOrEqual(titleStyle.width + 1);
      expect(await genres.evaluate((el) => getComputedStyle(el).flexWrap)).toBe('wrap');
      expect(await page.locator('.hoso-aside').evaluate((el) => getComputedStyle(el).position)).not.toBe('sticky');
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
      expect((await aside.boundingBox())!.y).toBeGreaterThan((await page.locator('.sched-list').boundingBox())!.y);
      expect(await genres.evaluate((el) => getComputedStyle(el).flexWrap)).toBe('wrap');
    } else {
      // ≥901：侧栏 sticky
      expect(await page.locator('.hoso-aside').evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
      const inner = await rows(page).first().locator('.sched-row-inner').evaluate((el) =>
        getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length,
      );
      expect(inner).toBe(4);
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

  // ---------- 更新弹窗 640 / 641 / 719 / 720 ----------
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await mockRefresh(page, async (route) => {
    await gate;
    await json(route, 200, makeBody('ready', READY_NOW));
  });
  await page.locator('header').getByRole('button', { name: '更新数据' }).click();
  const refreshDialog = page.locator('dialog.refresh-dialog');
  await expect(refreshDialog).toBeVisible();
  for (const width of [640, 641, 719, 720]) {
    await page.setViewportSize({ width, height: 900 });
    await expectDialogBoundary(page, 'refresh');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${width}-light-refresh.png`) });
  }
  release();
  await expect(refreshDialog.locator('.refresh-success-summary')).toHaveText('当季开播 122 部 / 本周 81 条更新');
  await refreshDialog.getByRole('button', { name: '完成' }).click();
  await expect(refreshDialog).toHaveCount(0);
});

test('[VISUAL] 颜色/形状预算', async ({ page }) => {
  await gotoReady(page, 'ready', READY_NOW);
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
 * 断言双行字标、切角分层、内嵌 serverNow 与零控制台错误。旧产物应 RED，重构建后 GREEN。
 */
test('[VISUAL-STANDALONE] 单文件离线页 file:// 外观与双行字标', async ({ page }) => {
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

  const standaloneUrl = pathToFileURL(path.resolve('番剧时间表.html')).href;
  await page.goto(standaloneUrl);

  const h1 = page.locator('h1');
  const hollow = page.locator('.hoso-hero-hollow');
  await expect(h1).toHaveText('本周放送');
  await expect(hollow).toHaveText('THIS WEEK');

  // 双行独立：空心行在正常流（static），顶边在实心 h1 底边之下，不重叠。
  await expect(hollow).toHaveCSS('position', 'static');
  const h1Box = await h1.boundingBox();
  const hollowBox = await hollow.boundingBox();
  expect(h1Box).not.toBeNull();
  expect(hollowBox).not.toBeNull();
  expect(hollowBox!.y).toBeGreaterThan(h1Box!.y + h1Box!.height - 2);

  // 切角分层：主按钮左上 135deg、下一部右上、周列左上（新角度）。
  const ctaMask = await page.locator('.hoso-hero-cta').evaluate((el) => {
    const cs = getComputedStyle(el);
    return cs.maskImage || cs.webkitMaskImage;
  });
  expect(ctaMask).toContain('135deg');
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
