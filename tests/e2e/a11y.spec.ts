import { expect, test, type Page } from '@playwright/test';

import {
  FIXTURE_NOWS,
  colorPair,
  contrast,
  expectNoHorizontalOverflow,
  gotoReady,
  json,
  makeBody,
  mockRefresh,
  openDetailByKeyboard,
  readLiveSequence,
  watchLiveRegion,
} from './helpers';

/**
 * Task 11 无障碍 / 主题 / 减少动效 / 类型稳定态验收（P13、P14、P16–P18）。
 * 全部离线：gotoReady 与 mockRefresh 拦截 /api/*，主题由外部 theme-init.js 与应用状态驱动。
 */

test.describe.configure({ timeout: 180_000 });

const READY_NOW = FIXTURE_NOWS.ready;
const rows = (page: Page) => page.locator('.sched-list .sched-row');

/** §5.9 对比度表：按主题取计算 token 色对并逐项校验下限。 */
async function expectContrastTable(page: Page, theme: 'light' | 'dark'): Promise<void> {
  const tokens = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const read = (name: string) => cs.getPropertyValue(name).trim();
    return {
      paper: read('--ef-paper'),
      panel: read('--ef-panel'),
      ink: read('--ef-ink'),
      ink2: read('--ef-ink-2'),
      chip: read('--ef-chip'),
      signal: read('--ef-signal'),
      onSignal: read('--ef-on-signal'),
      cmd: '#161616',
      cmdFg: '#ededed',
      cmd2: '#b8b8b8',
    };
  });
  const pairs: [string, number][] =
    theme === 'light'
      ? [
          ['ink / paper', 16.4],
          ['ink / panel', 18.1],
          ['ink-2 / paper', 6.1],
          ['ink-2 / panel', 6.7],
          ['ink-2 / chip', 5.2],
          ['ink / signal', 16.3],
          ['panel / ink', 18.1],
          ['cmdFg / cmd', 15.5],
          ['cmd2 / cmd', 9.1],
        ]
      : [
          ['ink / paper', 15.0],
          ['ink / panel', 13.6],
          ['ink-2 / paper', 7.0],
          ['ink-2 / panel', 6.3],
          ['ink-2 / chip', 5.4],
          ['ink / signal', 16.3],
          ['panel / ink', 13.6],
          ['cmdFg / cmd', 15.5],
          ['cmd2 / cmd', 9.1],
          ['signal / paper', 15.8],
        ];
  const values: [string, number][] = [
    ['ink / paper', contrast(tokens.ink, tokens.paper)],
    ['ink / panel', contrast(tokens.ink, tokens.panel)],
    ['ink-2 / paper', contrast(tokens.ink2, tokens.paper)],
    ['ink-2 / panel', contrast(tokens.ink2, tokens.panel)],
    ['ink-2 / chip', contrast(tokens.ink2, tokens.chip)],
    ['ink / signal', contrast(tokens.onSignal, tokens.signal)],
    ['panel / ink', contrast(tokens.panel, tokens.ink)],
    ['cmdFg / cmd', contrast(tokens.cmdFg, tokens.cmd)],
    ['cmd2 / cmd', contrast(tokens.cmd2, tokens.cmd)],
    ['signal / paper', contrast(tokens.signal, tokens.paper)],
  ];
  for (const [name, min] of pairs) {
    const value = values.find(([key]) => key === name)![1];
    expect(value, `${theme} ${name}`).toBeGreaterThanOrEqual(min - 0.06);
  }

  // 真实计算色对：正文 / 看板 / chip / 命令栏 / 黄底墨字 / 选中列反白
  const body = await colorPair(page, 'body');
  expect(contrast(body.fg, body.bg)).toBeGreaterThanOrEqual((theme === 'light' ? 16.4 : 15.0) - 0.06);
  const board = await colorPair(page, '.hoso-board');
  expect(contrast(board.fg, board.bg)).toBeGreaterThanOrEqual((theme === 'light' ? 18.1 : 13.6) - 0.06);
  // chip 的填充写在 `background: linear-gradient(...var(--fill))` 里，取 computed --fill 作为有效背景
  const chip = await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll('button.hoso-genre')).find(
      (node) => node.getAttribute('aria-pressed') === 'false',
    ) ?? document.querySelector('button.hoso-genre');
    const cs = getComputedStyle(el!);
    return { fg: cs.color, bg: cs.getPropertyValue('--fill').trim() };
  });
  expect(chip.bg).not.toBe('');
  const chipBg = chip.bg.startsWith('var(') ? tokens.chip : chip.bg;
  expect(contrast(chip.fg, chipBg)).toBeGreaterThanOrEqual((theme === 'light' ? 5.2 : 5.4) - 0.06);
  const cmd = await colorPair(page, 'header.hoso-cmdbar');
  expect(contrast(cmd.fg, cmd.bg)).toBeGreaterThanOrEqual(15.5 - 0.06);
  const signal = await colorPair(page, '.countdown-block .countdown-digits');
  expect(signal.bg).toBe('rgb(255, 250, 0)');
  expect(contrast(signal.fg, signal.bg)).toBeGreaterThanOrEqual(16.3 - 0.06);
  const selected = await colorPair(page, '.hoso-rail-day.is-selected');
  expect(contrast(selected.fg, selected.bg)).toBeGreaterThanOrEqual((theme === 'light' ? 18.1 : 13.6) - 0.06);
}

test('[P13] 详情弹窗键盘与回退', async ({ page }) => {
  await gotoReady(page, 'ready', READY_NOW);
  const { row, dialog } = await openDetailByKeyboard(page, 0);
  expect(await dialog.evaluate((el) => (el as HTMLDialogElement).matches(':modal'))).toBe(true);
  await expect(dialog).toHaveAttribute('aria-labelledby', 'detail-title');
  const closeBtn = dialog.getByRole('button', { name: '关闭详情' });
  await expect(closeBtn).toBeFocused();
  expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);

  // Tab / Shift+Tab 循环不逃逸
  for (let i = 0; i < 10; i += 1) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  for (let i = 0; i < 10; i += 1) {
    await page.keyboard.press('Shift+Tab');
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }

  // 无封面占位；空字段行省略且无占位词，类型/工作室移出 dt，无简介整块不渲染
  await expect(dialog.getByRole('img', { name: '暂无封面' })).toHaveCount(1);
  await expect(dialog.locator('img')).toHaveCount(0);
  await expect(dialog.locator('.detail-eyebrow')).toHaveText('// DETAILS');
  expect(await dialog.innerText()).not.toContain('#810001');
  const fields = dialog.locator('.detail-fields');
  expect(await fields.locator('dt').allTextContents()).toEqual([
    '本周播出时间',
    '状态',
    '开播季',
    '开播日',
  ]);
  for (const label of ['评分', '总话数', '单集时长', '类型', '制作公司']) {
    await expect(fields.locator('dt', { hasText: label })).toHaveCount(0);
  }
  for (const placeholder of ['暂无评分', '全话数未定', '话数未定', '未标注', '暂无简介']) {
    expect(await dialog.innerText()).not.toContain(placeholder);
  }
  await expect(dialog.locator('.detail-desc')).toHaveCount(0);
  await expect(dialog.locator('.detail-genre-tag')).toHaveText(['日常']);
  await expect(dialog.locator('.detail-studios')).toContainText('长标题工房');

  // 外链白名单与窗口安全属性；底部无第二个关闭按钮
  const links = dialog.locator('.detail-actions a[href]');
  const count = await links.count();
  expect(count).toBe(2);
  expect(await dialog.locator('a[href]').count()).toBe(count);
  for (let i = 0; i < count; i += 1) {
    const href = await links.nth(i).getAttribute('href');
    expect(href).toMatch(/^https?:\/\//);
    await expect(links.nth(i)).toHaveAttribute('target', '_blank');
    await expect(links.nth(i)).toHaveAttribute('rel', 'noopener noreferrer');
  }
  await expect(dialog.locator('.detail-actions button')).toHaveCount(1);
  await expect(dialog.locator('.detail-actions').getByRole('button', { name: '关闭', exact: true })).toHaveCount(0);
  await expect(dialog.locator('button')).toHaveCount(2);

  // 首尾循环精确断言：末元素 Tab 回首元素（关闭按钮）
  const lastHref = await links.nth(count - 1).getAttribute('href');
  const lastLink = links.nth(count - 1);
  expect(await lastLink.getAttribute('href')).toBe(lastHref);
  await lastLink.focus();
  await page.keyboard.press('Tab');
  await expect(closeBtn).toBeFocused();
  await closeBtn.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(lastLink).toBeFocused();

  // Esc 关闭：动画结束后焦点回原触发按钮
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(row).toBeFocused();
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('');

  // 再点遮罩关一次
  const row2 = rows(page).nth(1);
  await row2.click();
  await expect(dialog).toBeVisible();
  await dialog.evaluate((el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  await expect(dialog).toHaveCount(0);
  await expect(row2).toBeFocused();
});

test('[P14] 双主题与对比度', async ({ page, browser }) => {
  // 系统深色首次访问：内容绘制前 data-theme 已由外部 theme-init.js 写好
  const darkContext = await browser.newContext({ colorScheme: 'dark', viewport: { width: 1440, height: 900 } });
  const darkPage = await darkContext.newPage();
  await darkPage.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      (window as unknown as { __themeAtDomReady?: string }).__themeAtDomReady =
        document.documentElement.dataset.theme;
    });
  });
  await gotoReady(darkPage, 'ready', READY_NOW);
  expect(await darkPage.evaluate(() => (window as unknown as { __themeAtDomReady?: string }).__themeAtDomReady)).toBe('dark');
  await expect(darkPage.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(darkPage.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#191919');
  const inlineScripts = await darkPage.evaluate(() =>
    Array.from(document.querySelectorAll('script')).filter((el) => !el.getAttribute('src')).length,
  );
  expect(inlineScripts).toBe(0);
  await expectContrastTable(darkPage, 'dark');

  // 切浅色再切深色并刷新：localStorage 与 meta 同步，无扩散动画
  await darkPage.waitForTimeout(1000);
  const animations = () =>
    darkPage.evaluate(() =>
      document.getAnimations().map((a) => {
        const effect = a.effect as KeyframeEffect | null;
        const el = effect?.target instanceof Element ? effect.target : null;
        return {
          name: (a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty ?? 'unknown',
          duration: typeof a.effect?.getTiming().duration === 'number' ? Number(a.effect.getTiming().duration) : 0,
          target: el ? `${el.tagName}.${String(el.className)}` : 'unknown',
        };
      }),
    );
  const beforeToggle = await animations();
  const themeBtn = darkPage.locator('header').getByRole('button', { name: '切换为浅色主题' });
  await expect(themeBtn).toHaveCount(1);
  await themeBtn.click();
  await expect(darkPage.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await darkPage.evaluate(() => window.localStorage.getItem('hoso-theme'))).toBe('light');
  await expect(darkPage.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f4f4f2');
  await expect(darkPage.locator('header').getByRole('button', { name: '切换为深色主题' })).toBeVisible();
  // 周列选中态颜色有 0.12s 过渡；主题切换后等过渡落定再取计算色，避免采到中间态。
  await darkPage.waitForTimeout(220);
  await expectContrastTable(darkPage, 'light');
  // 主题切换直接换 token：不新增 >150ms 的扩散动画，html/body 自身也没有过渡
  const added = (await animations()).filter(
    (entry) => !beforeToggle.some((prev) => prev.name === entry.name && prev.duration === entry.duration && prev.target === entry.target),
  );
  // 主题按钮自身的 hover 擦入（kit .ef-btn::before/::after）不算主题扩散动画
  const diffusion = added.filter(
    (entry) => entry.duration > 150 && !entry.target.includes('hoso-theme-btn'),
  );
  expect(diffusion, JSON.stringify(added)).toEqual([]);
  const rootTransitions = await darkPage.evaluate(() => ({
    html: getComputedStyle(document.documentElement).transitionDuration,
    body: getComputedStyle(document.body).transitionDuration,
  }));
  expect(rootTransitions.html).toBe('0s');
  expect(rootTransitions.body).toBe('0s');
  await darkPage.locator('header').getByRole('button', { name: '切换为深色主题' }).click();
  await expect(darkPage.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await darkPage.evaluate(() => window.localStorage.getItem('hoso-theme'))).toBe('dark');
  await darkPage.reload();
  await expect(darkPage.locator('.hoso-app')).toHaveAttribute('data-ready', 'true');
  await expect(darkPage.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(darkPage.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#191919');
  await darkContext.close();

  // 系统浅色首次访问
  const lightContext = await browser.newContext({ colorScheme: 'light', viewport: { width: 1440, height: 900 } });
  const lightPage = await lightContext.newPage();
  await gotoReady(lightPage, 'ready', READY_NOW);
  await expect(lightPage.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(lightPage.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f4f4f2');
  await expectContrastTable(lightPage, 'light');
  await lightContext.close();
});

test.describe('减少动态效果', () => {
  test.use({ reducedMotion: 'reduce' });

  test('[P16] 减少动态效果', async ({ page, context }) => {
    // 1) 非口令后台手动刷新：不弹窗、顶栏 aria-busy=true、toast 无动画显示并在 2s 后移除
    await gotoReady(page, 'ready', READY_NOW);
    let releaseBg!: () => void;
    const bgGate = new Promise<void>((resolve) => {
      releaseBg = resolve;
    });
    await mockRefresh(page, async (route) => {
      await bgGate;
      await json(route, 200, makeBody('ready', '2026-12-19T19:01:00+08:00'));
    });
    await page.locator('header').getByRole('button', { name: '更新数据' }).click();
    await expect(page.locator('.hoso-refresh-btn')).toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('.hoso-refresh-btn')).toBeDisabled();
    await expect(page.locator('dialog.refresh-dialog')).toHaveCount(0);
    expect(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)).toBe(0);

    releaseBg();
    const bgToast = page.locator('.ef-toast');
    await expect(bgToast).toHaveText('排期已更新，本周 81 次');
    const bgToastStyle = await bgToast.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { animation: cs.animationName, transition: cs.transitionDuration };
    });
    expect(bgToastStyle.animation).toBe('none');
    expect(bgToastStyle.transition).toBe('0s');
    await expect(page.locator('dialog.refresh-dialog')).toHaveCount(0);
    await expect(bgToast).toHaveCount(0, { timeout: 4000 });

    // 切日 / 切主题 / 内容、状态、倒计时仍更新
    const rail = page.getByRole('group', { name: '按星期筛选' });
    await rail.getByRole('button', { name: '周三 12.16，13 次更新', exact: true }).click();
    await expect(page.locator('#schedule-title')).toHaveText('周三更新');
    await expect(rows(page)).toHaveCount(13);
    await page.locator('header').getByRole('button', { name: '切换为深色主题' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.clock.setFixedTime(new Date('2026-12-19T19:01:00+08:00'));
    await expect(page.locator('.hoso-board-clock-time')).toHaveText('19:01:00', { timeout: 6000 });
    expect(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)).toBe(0);
    await expectNoHorizontalOverflow(page);

    // 2) 口令模式触发弹窗内 UnknownProgress：静态 24 格（前 6 格黄）+「正在更新」纯文本，无运行中动画
    const page2 = await context.newPage();
    await page2.emulateMedia({ reducedMotion: 'reduce' });
    await gotoReady(page2, 'ready', READY_NOW, { authRequired: true });
    let releaseAuth!: () => void;
    const authGate = new Promise<void>((resolve) => {
      releaseAuth = resolve;
    });
    await mockRefresh(page2, async (route) => {
      await authGate;
      await json(route, 200, makeBody('ready', '2026-12-19T19:01:00+08:00', { authRequired: true }));
    });
    await page2.locator('header').getByRole('button', { name: '更新数据' }).click();
    const dialog = page2.locator('dialog.refresh-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('管理口令').fill('rm-secret');
    await dialog.locator('.refresh-start-btn').click();
    await expect(dialog.locator('.refresh-working')).toBeVisible();

    const working = dialog.locator('.refresh-working');
    const bar = await working.locator('.ef-progress.is-unknown > i').evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        cells: cs.getPropertyValue('--cells').trim(),
        image: cs.backgroundImage,
        mask: cs.maskImage || cs.webkitMaskImage,
        animation: cs.animationName,
      };
    });
    expect(bar.cells).toBe('24');
    expect(bar.image).toContain('rgb(255, 250, 0)');
    expect(bar.image).toContain('25%');
    expect(bar.mask).toContain('repeating-linear-gradient');
    expect(bar.animation).toBe('none');
    await expect(working.locator('.hoso-rm-only')).toBeVisible();
    await expect(working.locator('.hoso-rm-only')).toHaveText('正在更新');
    await expect(working.locator('.hoso-progress-label')).toHaveText('UPDATING');
    await expect(working.locator('.hoso-progress-text')).toHaveText('正在拉取最新排期，可关闭窗口后台继续');
    await expect(working.locator('.ef-progress.is-unknown')).toHaveAttribute('aria-valuetext', '进度未知');
    await expect(working.locator('.refresh-working-btn')).toHaveCount(0);
    await expect(working.locator('button')).toHaveCount(0);
    await expect(page2.locator('.hoso-refresh-btn')).toHaveAttribute('aria-busy', 'true');
    await expect(page2.locator('.hoso-skeleton')).toHaveCount(0);

    const running = await page2.evaluate(() =>
      document.getAnimations().filter((a) => a.playState === 'running').map((a) => (a as CSSAnimation).animationName ?? 'unknown'),
    );
    expect(running).toEqual([]);

    releaseAuth();
    await expect(dialog).toHaveCount(0);
    const toast = page2.locator('.ef-toast');
    await expect(toast).toHaveText('排期已更新，本周 81 次');
    const toastStyle = await toast.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { animation: cs.animationName, transition: cs.transitionDuration };
    });
    expect(toastStyle.animation).toBe('none');
    expect(toastStyle.transition).toBe('0s');
    await expect(toast).toHaveCount(0, { timeout: 4000 });
    await page2.close();
  });
});

test('[P17] 焦点/语义/键盘全程', async ({ page }) => {
  // authRequired：打开更新弹窗只显示口令表单（不发起 POST），保证关闭时触发按钮仍可用、可验证回焦
  await gotoReady(page, 'ready', READY_NOW, { authRequired: true });

  // 跳过链接是首个可聚焦元素，且焦点可见
  await page.keyboard.press('Tab');
  const firstFocus = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const cs = getComputedStyle(el);
    return { cls: el.className, outline: cs.outlineWidth, rect: el.getBoundingClientRect().toJSON() };
  });
  expect(String(firstFocus.cls)).toContain('hoso-skip');
  expect(firstFocus.outline).toBe('2px');
  expect(firstFocus.rect.width).toBeGreaterThan(0);
  expect(firstFocus.rect.height).toBeGreaterThan(0);

  // 全程 Tab：没有不可见焦点
  const invisible: string[] = [];
  for (let i = 0; i < 45; i += 1) {
    await page.keyboard.press('Tab');
    const state = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const cs = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return {
        tag: el.tagName,
        cls: String(el.className),
        visible: cs.visibility === 'visible' && rect.width > 0 && rect.height > 0 && rect.right > 0,
      };
    });
    if (!state.visible) invisible.push(`${state.tag}.${state.cls}`);
  }
  expect(invisible).toEqual([]);

  // 语义：无嵌套可点元素、h1 唯一、地标与 aria-labelledby 有效、所有 <time> 有 dateTime
  expect(await page.locator('button button, a button, a a').count()).toBe(0);
  await expect(page.locator('h1')).toHaveCount(1);
  for (const tag of ['main', 'section', 'aside', 'footer']) {
    expect(await page.locator(tag).count()).toBeGreaterThanOrEqual(1);
  }
  const brokenLabels = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[aria-labelledby]')).filter((el) =>
      (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).some((id) => !document.getElementById(id)),
    ).length,
  );
  expect(brokenLabels).toBe(0);
  await expect(page.locator('aside')).toHaveAttribute('aria-label', '侧栏');
  const missingDateTime = await page.evaluate(() =>
    Array.from(document.querySelectorAll('time')).filter((el) => !el.getAttribute('datetime')).length,
  );
  expect(missingDateTime).toBe(0);

  // 可访问名不含每秒变化的秒数；role=status 不每秒改；无中间点
  const labels = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[aria-label]')).map((el) => el.getAttribute('aria-label') ?? ''),
  );
  expect(labels.filter((text) => /\d{2}:\d{2}:\d{2}/.test(text))).toEqual([]);
  await watchLiveRegion(page);
  await page.waitForTimeout(2200);
  expect(await readLiveSequence(page)).toEqual([]);
  expect(await page.locator('body').innerText()).not.toContain('·');

  // 切日 / 搜索后的 live 摘要（切日次数为「次更新」，搜索无筛选仍为「条结果」）
  await page.getByRole('group', { name: '按星期筛选' })
    .getByRole('button', { name: '周三 12.16，13 次更新', exact: true })
    .click();
  await expect(page.locator('.hoso-app > [role="status"]')).toHaveText('已切换到周三，13 次更新');
  await page.locator('input[type="search"]').fill('药屋');
  await expect(page.locator('.hoso-app > [role="status"]')).toHaveText('搜索「药屋」，全周共 3 条结果');
  await page.locator('.hoso-clear').click();
  expect((await readLiveSequence(page)).length).toBeGreaterThanOrEqual(1);
  await expect(page.locator('[role="status"]')).toHaveCount(1);

  // 今日看板：唯一黄底 .countdown-block 位于可点击 .hoso-next 内，progressbar 有中文计数 aria-label
  await expect(page.locator('.countdown-block')).toHaveCount(1);
  await expect(page.locator('.hoso-next .countdown-block')).toHaveCount(1);
  await expect(page.locator('.hoso-board-progress')).toHaveAttribute('aria-label', /^本周已播 \d+ \/ \d+ 次$/);

  // 两个弹窗关闭都回到原位
  const { row, dialog } = await openDetailByKeyboard(page, 0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(row).toBeFocused();
  const headerRefresh = page.locator('header').getByRole('button', { name: '更新数据' });
  await headerRefresh.click();
  const refreshDialog = page.locator('dialog.refresh-dialog');
  await expect(refreshDialog).toBeVisible();
  await expect(refreshDialog).toHaveAttribute('aria-labelledby', 'refresh-title');
  await expect(refreshDialog.getByLabel('管理口令')).toBeVisible();
  // 口令弹窗初始焦点在口令输入框，Tab 焦点圈在关闭按钮与提交按钮之间循环
  await expect(refreshDialog.getByLabel('管理口令')).toBeFocused();
  const submitBtn = refreshDialog.locator('.refresh-start-btn');
  await submitBtn.focus();
  await expect(submitBtn).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(refreshDialog.locator('.refresh-close')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(submitBtn).toBeFocused();
  await refreshDialog.locator('.refresh-close').click();
  await expect(refreshDialog).toHaveCount(0);
  await expect(headerRefresh).toBeFocused();

  // 再次打开按 Esc 关闭同样归还顶栏焦点（口令弹窗关闭不产生冷却，按钮仍可聚焦）
  await headerRefresh.click();
  await expect(refreshDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(refreshDialog).toHaveCount(0);
  await expect(headerRefresh).toBeFocused();

  // 跳过链接点击后 #schedule-title 获焦
  await page.locator('.hoso-skip').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#schedule-title')).toBeFocused();
});

test('[P19] 切角看板主按钮（下一部 .hoso-next）键盘 focus 圈可见', async ({ page }) => {
  await gotoReady(page, 'ready', READY_NOW);
  const cta = page.locator('.hoso-next');
  await expect(cta).toBeVisible();

  // 用 Tab 走到主按钮，确保 :focus-visible 生效
  for (let i = 0; i < 15 && !(await cta.evaluate((el) => el === document.activeElement)); i += 1) {
    await page.keyboard.press('Tab');
  }
  await expect(cta).toBeFocused();

  const outline = await cta.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { style: cs.outlineStyle, width: cs.outlineWidth, offset: cs.outlineOffset };
  });
  expect(outline.style).not.toBe('none');
  expect(outline.width).toBe('2px');
  expect(outline.offset).toBe('-4px');
});

test('[P18] 类型筛选稳定态', async ({ page }) => {
  await gotoReady(page, 'ready', READY_NOW);
  const group = page.getByRole('group', { name: '按类型筛选' });
  const more = group.locator('button.hoso-genre-more');
  const chips = group.locator('button.hoso-genre');
  const collapsedCount = await chips.count();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  const moreBefore = await more.innerText();

  // 从展开区选中“机甲”，再输入关键词使其计数为 0
  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(chips).toHaveCount(19);
  await group.getByRole('button', { name: '机甲，1 条', exact: true }).click();
  await expect(rows(page)).toHaveCount(1);
  await page.locator('input[type="search"]').fill('药屋');
  await expect(page.locator('#schedule-title')).toHaveText('搜索结果');
  const mechaZero = group.getByRole('button', { name: '机甲，0 条', exact: true });
  await expect(mechaZero).toHaveCount(1);
  await expect(mechaZero).toHaveAttribute('aria-pressed', 'true');
  await expect(mechaZero).toBeEnabled();
  await expect(group.locator('button[aria-pressed="true"]')).toHaveCount(1);
  await expect(page.locator('.hoso-sched-count')).toHaveText('本周 0 / 其他 0');
  await expect(page.locator('.hoso-empty')).toHaveAttribute('data-empty-key', 'search-genre-empty');

  // 展开 → 收起：选中项仍置顶紧随“全部”，其他高亮不漂移
  const expandedLabels = await chips.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  expect(expandedLabels[0]).toBe('全部，3 条');
  expect(expandedLabels.includes('机甲，0 条')).toBe(true);
  if (await more.getAttribute('aria-expanded') === 'true') await expect(more).toHaveText('收起');
  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  expect((await chips.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label'))))[1]).toBe('机甲，0 条');
  await expect(chips.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(group.locator('button[aria-pressed="true"]')).toHaveCount(1);
  const moreAfter = await more.innerText();
  expect(moreAfter).toMatch(/^更多 \+\d+$/);
  expect(moreAfter).not.toBe(moreBefore);
  expect(await chips.count()).toBeLessThan(19);
  expect(await chips.count()).toBeGreaterThanOrEqual(collapsedCount);

  // 可见结果与 chip 计数一致：取消选中类型后 3 条
  await chips.nth(1).click();
  await expect(page.locator('.hoso-sched-count')).toHaveText('本周 3 / 其他 0');
  await expect(rows(page)).toHaveCount(3);
  await expect(group.getByRole('button', { name: '全部，3 条', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(group.locator('button[aria-pressed="true"]')).toHaveCount(1);
  await expectNoHorizontalOverflow(page);
});
