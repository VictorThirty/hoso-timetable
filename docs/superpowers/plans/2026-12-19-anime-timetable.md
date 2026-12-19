# 放送表（Anime Timetable）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在本机 Windows 上交付一个只监听 `127.0.0.1:8787` 的个人当季新番周表：北京时间周排期、全周搜索/类型筛选、详情与手动刷新、04:00 自动刷新与补刷、缓存自愈、后台常驻与可回滚安装。

**Architecture:** 单仓库 Node ESM：`shared/` 存放无依赖的北京时间、倒计时、搜索、格式化与 UI 状态纯函数，浏览器与 Node 共用；`server/` 用 Express 提供 API、静态站点、单飞刷新、原子缓存、调度与诊断；`src/` 是 React 19 + Vite 8 前端，复制 `endfield-ui` 的 CSS/等高线资产形成工业广播控制台；`scripts/` 用 PowerShell 计划任务、VBS 隐藏启动器与看门狗实现登录常驻。所有第三方响应都有契约、超时、退避与降级边界，默认测试完全离线。

**Tech Stack:** Node.js `>=20.19`（ESM，内置 `fetch`/`node:test`）、React `19.3.x`、Vite `8.4.x`、TypeScript 最新稳定版、Express `5.3.x`、compression `1.8.x`、Ajv `8.20.x`、undici `8.14.x`、bangumi-data `0.3.x`、`@fontsource-variable/saira` 与 `@fontsource-variable/noto-sans-sc` `5.3.x`、`concurrently` `10.1.x`（仅 dev，MIT，用于 `npm run dev` 并行拉起 API 与 Vite）、`@playwright/test` `1.66.x`（仅 dev）。不引入 `node-cron`、日期库、UI 组件库、状态库、图标包、Motion、axios、jsdom 或 axe。复用开源库完成多进程管理、HTTP、压缩、校验与浏览器测试，不自行编写同类轮子。

**Spec:** `docs/superpowers/specs/2026-12-19-anime-timetable-design.md`（v1.1，已批准；计划本身批准后才开始实现）

## Global Constraints

- Node `>=20.19`；React/React DOM `19.3.x`；Vite `8.4.x`、`@vitejs/plugin-react` `6.x`（dev）；Express `5.3.x`、compression `1.8.x`、Ajv `8.20.x`、undici `8.14.x`、bangumi-data `0.3.x`（lockfile 精确版本，当前 `0.3.241`）；字体 `5.3.x`；Playwright `1.66.x` 仅 dev。`package-lock.json` 提交且为版本唯一依据；README 不写浮动的 `^`。
- 不新增规格未列出的库；`dev` 用开源 `concurrently`（devDependency，10.1.x，MIT）并行拉起 API 与 Vite，不自己写进程管理脚本（spec §6.1 即要求 concurrently）。
- 服务默认只绑定 `127.0.0.1:8787`，不监听局域网/公网；无 CORS；`trust proxy=false`。
- 数据目录默认 `%LOCALAPPDATA%\HosoTimetable`（`HOSO_DATA_DIR` 覆盖）：`data/schedule.json`、`data/status.json`、`data/refresh.lock`、`cache/`、`logs/`、`runtime/`、`launcher/`、`config.json`、`install-state.json`。
- 开发固定 `npm run dev`：API `--port 8788 --data-dir .dev-data --dev-api`，Vite `5173` 代理 `/api` 到 `http://127.0.0.1:8788` 且 `changeOrigin: true`；不触碰生产 `8787` 与生产数据。
- 所有业务时间只用 `Asia/Shanghai`（UTC+8，无夏令时）；`shared/time.js` 是唯一实现，`server/lib/time.js` 只重导出；禁止业务代码用本机时区 getter；单测在 `TZ=UTC` 与 `TZ=America/New_York` 都通过。
- 周窗口半开 `[周一 00:00, 下周一 00:00)`；AniList `airingAt_greater = weekStartEpoch - 1`、`airingAt_lesser = weekEndEpoch`；全部输出再用北京时间严格过滤。
- 04:00 自动刷新（`nextRefreshAt` 严格晚于当前时刻）；整轮刷新预算 `55_000ms`；单请求超时 `15_000ms`；最多 3 次尝试，延迟基础 `1.5s/3s` + `0–250ms` 抖动；`Retry-After` 上限 `10s`；每查询最多 10 页；AniList 单页响应上限 `2 MB`，bangumi-data `12 MB`；bangumi 子预算上限 `20s`。
- 手动 `POST /api/refresh` 成功后 10 秒冷却（失败也冷却），`429 + retryAfterSec + Retry-After`；自动/看门狗/CLI 不受手动冷却限制；自动单目标最多 5 次尝试 `T+0/+2m/+15m/+1h/+4h`，之后停止到目标变化。
- 服务超时 `requestTimeout=90s`、`headersTimeout=15s`、`keepAliveTimeout=5s`；`app="hoso-timetable"` 是 health 身份字段；挂死只比较 `refreshing && now-refreshStartedAt > 90s`，不读 `lastAttempt.at`；拉起节流 2 分钟，连续 2 次确认，登录/启动 30 秒宽限。
- `GET /api/schedule` 返回 `200 {meta,items,serverNow}`、`202 preparing` 或 `503 error`；`meta` 运行期字段为 `nextRefreshAt/isStale/lastAttemptAt/lastError/refreshing/manualCooldownSec/manualRefreshAvailableAt/authRequired`；缓存不因任何致命失败被覆盖。
- 安全：Host 白名单、POST `Content-Type: application/json`（否则 415）、Origin 同 Host（`--dev-api` 额外允许 `http://localhost:5173`、`http://127.0.0.1:5173`）、`Sec-Fetch-Site` 仅 `same-origin|none`；非回环且无 `HOSO_ADMIN_TOKEN` 启动退出码 2；token 用 SHA-256 + `timingSafeEqual`；CSP 禁止内联脚本；`theme-init.js` 必须是外部文件。
- 界面：`<html lang="zh-CN" data-ef-accent="yellow" data-ef-paper="neutral" data-ef-cut="standard" data-ef-ground="contours" data-ef-density="standard" data-ef-motion="full">`；`<body class="ef ef-contours">`；Saira + Noto Sans SC；单一酸性黄 `#FFFA00`（只做填充，不做浅色主题文字/线），无红、无圆角、无投影/发光/渐变、无 `·` 文案；切角只给可点元素；装饰性 `//` 眉标英文是中文直译。
- 交互目标：桌面触控目标 `≥44px`（桌面 chip 可 36px、触控媒体查询必须 44px）；输入 `≥16px`；375/768/1440 无横向滚动；焦点可见、关闭回原触发元素；`prefers-reduced-motion` 下全部动效关闭，未知进度显示静态 24 格（前 6 格黄）+“正在更新（进度未知）”。
- 默认 `npm test` 离线（`node --test server/__tests__`）；E2E 用 `page.route` 拦截 `/api/*`；`test:live` 显式可选；Windows 脚本默认只跑 `-DryRun` 与临时目录，不在单测中注册真实任务；真实安装/卸载只在 T13 验收执行。
- 安装升级只调用 `npm run build:next`，绝不调用会清空运行中 `dist/` 的 `npm run build`；升级失败必须恢复旧 `dist`、启动器、`install-state.json` 并重启旧服务。
- 测试夹具必须标注“测试数据”，只存在 `test/fixtures/` 与 `tests/e2e/`，不进入生产构建或界面。

## Review Focus

1. **跨周轮询把旧周 200 当成功**：周一 00:00 后，服务端仍可能返回 200 + 旧 `weekStartDate` + `isStale=true`；页面若直接替换就会把上周行套进新周标题和日期。测试：T7 `ui-state.test.js`、T10 轮询测试、T11 `[P8]`。
2. **上游 HTTP 200 但 GraphQL `errors` 非空，以及 429/5xx/预算耗尽**：重试会放大限流，误当成功会清空或污染数据；429 的 `Retry-After` 可能是秒数或 HTTP 日期。测试：T3 `fetch-json.test.js`、`providers.test.js`、T11 `[P12]`。
3. **Windows 升级在切换后 health 失败**：最容易留下新 `dist` + 旧配置或服务停摆；回滚必须恢复三件套并验证旧 health。测试：T12 `windows-scripts.test.js`（临时目录事务 + `-DryRun`）、T13 真实安装验收。
4. **375px 下长中文/日文标题 + 无封面或破图**：`nowrap` 标题、缺失封面或长别名会撑宽页面或压住状态列；必须 `overflow-wrap:anywhere`、两行截断、固定 36×50 占位且无横向滚动。测试：T9 CSS 断点、T11 `[P1]`、`[P15]`、`[P17]`。
5. **`prefers-reduced-motion` 下未知进度仍在循环或只剩空白**：必须停止循环但保留 24 格静态块、前 6 格黄和可读状态文案，按钮仍 `aria-busy`。测试：T10 `[T10-RM]`、T11 `[P16]`。

## File Structure（责任锁定）

```text
package.json  package-lock.json  .gitignore  tsconfig.json  vite.config.ts  playwright.config.ts
shared/{time,airing,search,format,ui-state}.js + 同名 .d.ts   # 无依赖纯函数，前后端共用
shared/schedule.schema.json                                   # schedule.json 核心契约（schemaVersion:1）
server/index.js server/runtime.js server/app.js server/config.js server/logger.js
server/refresh.js server/scheduler.js server/cli-refresh.js server/cli-doctor.js
server/lib/{time,errors,proxy,fetch-json,atomic-file,storage,schema,transform}.js
server/lib/{security,auth}.js
server/providers/{anilist,bangumi-data}.js
public/{theme-init.js,favicon.svg}
src/{main.tsx,App.tsx,api.ts,types.ts}
src/hooks/{useNow.ts,useMediaQuery.ts,useScheduleController.ts}
src/lib/{search.ts,airing.ts}
src/components/{CommandBar,Hero,TodayBoard,WeekRail,AiringStatus,ScheduleSection,ScheduleRow,SearchBox,GenreFilter,Sidebar,NextUpPanel,DataPanel,Footer,Cover,Notice,EmptyState,Skeleton,DetailDialog,RefreshDialog,ErrorBoundary}.tsx
src/styles/app.css
src/vendor/endfield/{endfield.css,LICENSE,tokens.json,contours/contour-a.svg,contours/contour-b.svg}
test/fixtures/{anilist-airing.json,anilist-seasons.json,bangumi-data.json,schedule-fixtures.js}
tests/e2e/{fixture-server.mjs,helpers.ts,core.spec.ts,time.spec.ts,refresh.spec.ts,a11y.spec.ts,visual.spec.ts}
tests/live/live-smoke.mjs
server/__tests__/{time,shared-pure,transform,schema,fetch-json,providers,atomic-file,storage,refresh,config,logger,scheduler,api,security,cli-doctor,ui-state,windows-scripts,docs-contract}.test.js
scripts/{install-windows,uninstall-windows,service-status,service-control,health-repair}.ps1  scripts/lib/common.ps1
docs/runbook.md  README.md  THIRD-PARTY-NOTICES.md
```

---

### Task 1: 工作区、依赖与共享纯函数（时间/倒计时/搜索/格式）

**Files:**
- Create: `.gitignore`, `package.json`, `package-lock.json`（`npm install` 生成）, `tsconfig.json`（仅 `{"compilerOptions":{"noEmit":true}}` 占位；完整配置在 T7 写入）
- Create: `shared/time.js`, `shared/time.d.ts`, `shared/airing.js`, `shared/airing.d.ts`, `shared/search.js`, `shared/search.d.ts`, `shared/format.js`, `shared/format.d.ts`, `server/lib/time.js`
- Test: `server/__tests__/time.test.js`, `server/__tests__/shared-pure.test.js`

**Interfaces:**
- Consumes: 无。
- Produces: `shared/time.js`：`BEIJING_TZ='Asia/Shanghai'`、`AUTO_REFRESH_TIME='04:00'`、`getBeijingParts(ms)`、`getWeekStartDate(nowMs): string`、`getBeijingWeekday(nowMs): 1..7`、`getWeekInfo(nowMs): WeekInfo`（`weekStartDate,weekEndDate,weekStartEpoch,weekEndEpoch,weekStartMs,weekEndMs,isoWeekYear,weekNumber,weekDays,seasons,seasonLabel,seasonLabelEn`）、`getLatestBoundaryMs(nowMs)`、`getNextRefreshAt(nowMs)`、`isBoundarySatisfied(generatedAtMs,nowMs)`、`computeIsStale(cacheMeta,nowMs)`、`getTargetKey(cacheMeta,nowMs)`（无缓存/周不一致为 `${当前周一}|week-switch`，否则 `${当前周一}|boundary:${最近04:00边界的ISO UTC}`）、`secondsToBeijingSlot(epochSec): {weekday,date,time,label}`、`formatBeijingDateTime(ms): 'YYYY.MM.DD HH:mm'`、`getAutoBackoffAt(attempt,nowMs): number|null`（`1→+2m,2→+15m,3→+1h,4→+4h,5→null`）、`MAX_AUTO_ATTEMPTS=5`；`server/lib/time.js` 仅 `export * from '../../shared/time.js'`。
- Produces: `shared/airing.js`：`DEFAULT_DURATION_MIN=30`、`sortItems(items)`（`airingAt,mediaId,episode(null 后),airingId`）、`getAiringStatus(item,nowMs)`→`{kind:'upcoming'|'soon'|'airing'|'ended',label,countdown,ariaText,alert,draft}`、`pickNextUp(items,nowMs)`→`{kind:'next'|'airing'|'all-aired'|'empty-week',item,remainingMs}`、`buildNextUpView(items,nowMs)`→`{mode,primary,more,futureCount}`（`next` 最多 primary+4；`airing` 最多 2；两者共用 `pickNextUp`）、`getBoardProgress(items,nowMs)`→`{pastCount,total,ratio}`。
- Produces: `shared/search.js`：`foldText(text)`、`compactText(text)`、`matchesItem(item,query)`、`filterSearch(items,query)`（保持输入顺序）、`countGenres(items): {label,count}[]`（全周出现条数降序，并列中文标签字典序）。
- Produces: `shared/format.js`：`formatEpisode(n|null)`、`formatScore(n|null)`、`formatDateDot('YYYY-MM-DD')`、`formatShortDate`、`formatDateTimeDot(iso|ms)`、`formatClock(ms,withSeconds=true)`、`formatWeekdayDate(weekday,date)`（如 `周六 12.19`）、`formatGenreList(genres,max=3)`、`formatDuration(min|null)`、`formatTotalEpisodes(n|null)`、`buildBangumiSearchUrl(title)`（`https://bgm.tv/subject_search/${encodeURIComponent(title)}?cat=2`）、`buildDetailLinks(item)`→`{anilist,bangumi,bangumiIsSearch,official}`。

- [ ] **Step 1: 初始化仓库与工具链**

```bash
git init -b main
```

`.gitignore` 至少含 `node_modules/`、`dist/`、`dist.next/`、`dist.prev/`、`.dev-data/`、`test-results/`、`playwright-report/`、`.env`。`package.json` 设 `"type":"module"`、`"engines":{"node":">=20.19"}`；依赖按 Global Constraints 的次版本线用 `~` 锁定并由 lockfile 定精确版：dependencies `react`、`react-dom`、`express`、`compression`、`ajv`、`undici`、`bangumi-data`、`@fontsource-variable/saira`、`@fontsource-variable/noto-sans-sc`；devDependencies `vite`、`@vitejs/plugin-react`、`typescript`、`@types/node`、`@types/react`、`@types/react-dom`、`concurrently`、`@playwright/test`。脚本固定为：

```json
{"dev":"concurrently -k -n server,web -c yellow,cyan \"npm run dev:server\" \"npm run dev:web\"","dev:server":"node server/index.js --port 8788 --data-dir .dev-data --dev-api","dev:web":"vite --port 5173 --strictPort","typecheck":"tsc --noEmit","build":"tsc --noEmit && vite build","build:next":"vite build --outDir dist.next --emptyOutDir","start":"node server/index.js","refresh":"node server/cli-refresh.js","doctor":"node server/cli-doctor.js","test":"node --test server/__tests__","test:e2e":"npm run build && playwright test","test:live":"node tests/live/live-smoke.mjs","verify":"npm run typecheck && npm test && npm run build","service:install":"powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/install-windows.ps1","service:uninstall":"powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/uninstall-windows.ps1","service:status":"powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/service-status.ps1","service:start":"powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/service-control.ps1 -Action start","service:stop":"powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/service-control.ps1 -Action stop"}
```

安装依赖：`npm install`。`vite.config.ts` 配 `server.port=5173`、`server.strictPort=true`、`build.outDir='dist'`（`vite.config.ts` 与完整 `tsconfig.json` 在 T7 创建/补全；T1 只建上述最小 tsconfig 占位，不提前实现前端配置）。`dev` 由 `concurrently -k` 并行启动 `dev:server`（8788）与 `dev:web`（5173），任一退出立即结束另一进程并返回对应退出码；不自写进程管理脚本。

- [ ] **Step 2: 写失败的时间/调度测试并确认失败**

```js
// server/__tests__/time.test.js（测试名与关键断言）
test('周日 23:59 → 周一 03:59 边界满足但周不一致即 stale', () => {
  const mon = Date.parse('2026-12-21T03:59:00+08:00');
  assert.equal(getWeekInfo(mon).weekStartDate, '2026-12-21');
  assert.equal(computeIsStale({weekStartDate:'2026-12-14',generatedAt:'2026-12-20T04:00:00+08:00'}, mon), true);
});
test('周四 23:59:59.999 至周五 00:00 同一周，仍为 2026-W53 与两季', () => {
  for (const iso of ['2026-12-31T23:59:59.999+08:00','2027-01-01T00:00:00+08:00']) {
    const w = getWeekInfo(Date.parse(iso));
    assert.equal(w.weekStartDate, '2026-12-28');
    assert.equal(w.isoWeekYear, 2026); assert.equal(w.weekNumber, 53);
    assert.deepEqual(w.seasons, [{season:'FALL',seasonYear:2026},{season:'WINTER',seasonYear:2027}]);
    assert.equal(w.seasonLabel, '2026 秋 → 2027 冬'); assert.equal(w.seasonLabelEn, 'FALL 2026 → WINTER 2027');
  }
});
test('2027-01-04 周一 00:00 为 2027-W01 / WINTER 2027', () => { /* weekStartDate=2027-01-04, isoWeekYear=2027, weekNumber=1 */ });
test('04:00 整点与 23:59:59.999 的 nextRefreshAt 严格晚于 now', () => {
  assert.equal(new Date(getNextRefreshAt(Date.parse('2026-12-21T04:00:00.000+08:00'))).toISOString(), '2026-12-21T20:00:00.000Z');
  assert.equal(new Date(getNextRefreshAt(Date.parse('2026-12-21T03:59:59.999+08:00'))).toISOString(), '2026-12-20T20:00:00.000Z');
  assert.equal(isBoundarySatisfied(Date.parse('2026-12-21T04:00:00+08:00'), Date.parse('2026-12-21T04:00:00+08:00')), true);
});
test('targetKey 区分周切换、04:00 边界与缓存就绪', () => {
  assert.equal(getTargetKey(null, Date.parse('2026-12-21T04:00:00+08:00')), '2026-12-21|week-switch');
  assert.equal(getTargetKey({weekStartDate:'2026-12-21',generatedAt:'2026-12-20T04:00:00+08:00'}, Date.parse('2026-12-21T04:00:00+08:00')), '2026-12-21|boundary:2026-12-20T20:00:00.000Z');
});
test('自动退避 5 次表', () => { /* attempt 1..4 对应 +2m,+15m,+1h,+4h；5 → null */ });
```

运行：`node --test server/__tests__/time.test.js`；期望 `ERR_MODULE_NOT_FOUND` 或断言失败。再用 `TZ=UTC node --test server/__tests__/time.test.js` 与 `TZ=America/New_York node --test server/__tests__/time.test.js` 复现同一失败。

- [ ] **Step 3: 实现 `shared/time.js` 与 `server/lib/time.js`，通过双时区测试**

用 UTC 毫秒算术完成全部边界（北京时间 = `ms + 8h` 后用 `Date.UTC` 字段，禁止本机时区 getter；周一起始 `weekday` 1..7）。`weekDays` 为 7 个 `{weekday,en,zh,short,date,label}`，`en` 为 `MON..SUN`、`zh` 为 `周一..周日`、`short` 为 `一..日`、`label` 为 `MM.DD`。运行上述三条测试命令，期望全 PASS。

- [ ] **Step 4: 写倒计时/搜索/格式失败测试并确认失败**

```js
// server/__tests__/shared-pure.test.js
test('状态四个边界精确且 duration 缺失/非正回退 30 分钟', () => {
  const start = Date.parse('2026-12-19T19:30:00+08:00'), sec = start/1000;
  for (const duration of [null, 0, -5]) {
    assert.equal(getAiringStatus({airingAt:sec,duration}, start-3_600_000).kind, 'soon');
    assert.equal(getAiringStatus({airingAt:sec,duration}, start-1).kind, 'upcoming');
    assert.equal(getAiringStatus({airingAt:sec,duration}, start).kind, 'airing');
    assert.equal(getAiringStatus({airingAt:sec,duration}, start+30*60_000-1).kind, 'airing');
    assert.equal(getAiringStatus({airingAt:sec,duration}, start+30*60_000).kind, 'ended');
    assert.deepEqual([getAiringStatus({airingAt:sec,duration}, start).alert, getAiringStatus({airingAt:sec,duration}, start+30*60_000).draft], [true,true]);
  }
});
test('下一部排除正在播出，无未来时回退最早结束的正在播出，再回退两句终态', () => { /* 覆盖 R4 四种 kind 与 buildNextUpView 数量上限 */ });
test('搜索折叠/紧凑匹配中文、原名、英文、别名并保持稳定顺序', () => { /* 药屋命中 aliases；filterSearch 顺序等于输入；countGenres 频次降序 */ });
test('格式与详情外链回退', () => {
  assert.equal(formatEpisode(null),'集数未定'); assert.equal(formatEpisode(0),'第 0 话'); assert.equal(formatEpisode(8),'第 8 话');
  assert.equal(formatScore(null),'暂无评分'); assert.equal(formatScore(84),'84 / 100');
  assert.equal(formatEpisode(undefined),'集数未定');
  const links = buildDetailLinks({siteUrl:'https://anilist.co/anime/1',title:'药屋',bangumiUrl:null,officialSite:null});
  assert.equal(links.bangumi, 'https://bgm.tv/subject_search/%E8%8D%AF%E5%B1%8B?cat=2'); assert.equal(links.bangumiIsSearch, true); assert.equal(links.official, null);
});
```

运行：`node --test server/__tests__/shared-pure.test.js`；期望失败。

- [ ] **Step 5: 实现 `airing.js`/`search.js`/`format.js` 与 `.d.ts`，运行通过并提交**

倒计时剩余秒数用 `Math.floor/ceil` 保证整点边界已由精确比较决定；`upcoming` 超过 24 小时格式 `N天 HH:mm:ss`；行辅助文本只给粗粒度 `ariaText`。实现后运行 `node --test server/__tests__/time.test.js server/__tests__/shared-pure.test.js`（再各跑一次 `TZ=UTC`、`TZ=America/New_York`），期望全 PASS。

```bash
git add .gitignore package.json package-lock.json tsconfig.json shared server/lib/time.js server/__tests__
git commit -m "chore: bootstrap workspace and shared timetable primitives"
```

---

### Task 2: 数据契约、转换/中文名合并、清洗与夹具

**Files:**
- Create: `shared/schedule.schema.json`, `server/lib/errors.js`, `server/lib/transform.js`, `server/lib/schema.js`
- Create: `test/fixtures/anilist-airing.json`, `test/fixtures/anilist-seasons.json`, `test/fixtures/bangumi-data.json`, `test/fixtures/schedule-fixtures.js`
- Test: `server/__tests__/transform.test.js`, `server/__tests__/schema.test.js`

**Interfaces:**
- Consumes: T1 的 `getWeekInfo`、`getNextRefreshAt`、`secondsToBeijingSlot`、`formatEpisode`。
- Produces `server/lib/errors.js`：`ERROR_MESSAGES`（§4.5 全部错误码中文默认句）、`class RefreshError extends Error { constructor(code, message=ERROR_MESSAGES[code], {runId=null,attemptedAt=null,retryAfterSec=null,status=null,cause=null}={}) }`、`isRetryableCode(code)`、`toErrorObject(err, extra={})`。
- Produces `server/lib/schema.js`：`validateScheduleDoc(doc): {ok:boolean, errors:string[]}`（Ajv 2020-12 `allErrors`，`validateFormats:false`）、`assertScheduleInvariants(doc): string[]`。
- Produces `server/lib/transform.js`：`buildBangumiIndex(payload): BangumiIndex`、`cleanDescription(raw): string`、`sanitizeExternalUrl(raw): string|null`、`sanitizeAniListCoverUrl(raw): string|null`、`normalizeGenres(raw): string[]`、`transformSchedule({rawSchedules,seasonMediaIds,week,bangumiIndex,bangumiSource,nowMs,fetchedAt,requests,endpoint='https://graphql.anilist.co'}): {doc:ScheduleDoc, stats:{idHits,titleHits,unmatched,matchedBy}}`。`rawSchedules.length===0` 抛 `RefreshError('empty_schedule_payload')`；`>0` 但过滤后 0 返回合法空周。
- Produces `test/fixtures/schedule-fixtures.js`：`makeBaseWeek(nowIso='2026-12-19T19:00:00+08:00')`、`makeRawAiring(overrides)`、`makeScheduleDoc({name:'ready'|'empty-today'|'empty-week'|'multi-edge'|'stale'|'new-week'})`（测试数据标记；T4/T6/T11 复用；所有 doc 必须过 `validateScheduleDoc` + `assertScheduleInvariants`）。

- [ ] **Step 1: 写失败契约/转换测试并确认失败**

```js
// server/__tests__/schema.test.js
test('schema 拒绝缺失字段、错误类型与额外字段', () => { /* 无 items / dayCounts 长度非 7 / runtime isStale 混入存储 doc / airingAt 非整数 */ });
test('不变量拒绝计数不符、跨周边界、重复 airingId、北京时间派生字段错位', () => {
  const doc = makeScheduleDoc({name:'ready'}); assert.deepEqual(assertScheduleInvariants(doc), []);
  const bad = structuredClone(doc); bad.meta.dayCounts[0] += 1; assert.ok(assertScheduleInvariants(bad).length > 0);
  const out = structuredClone(doc); out.items[0].airingAt = Date.parse(doc.meta.weekEnd)/1000; assert.ok(assertScheduleInvariants(out).length > 0);
});
```

```js
// server/__tests__/transform.test.js
test('保留同作品多场次与 episode null/0，过滤成人/非 ANIME 且过滤前不计数；titleNative 不用 romaji 顶替', () => { /* 两条不同 airingId 同 mediaId 都在；isAdult/type=MANGA 不计数；无 native 的条目 titleNative==='' 且 title 才回退 romaji，不把 romaji 塞进 titleNative/lang=ja */ });
test('原始 0 条抛 empty_schedule_payload；原始 >0 过滤后 0 为合法空周', () => { /* 后者 doc.items=[] 且 weekTotal=0 */ });
test('中文名回退链、ID 命中、唯一标题命中、歧义不命中、别名去重上限 20', () => {
  // 标题链：bangumi zh-Hans[0] → native → romaji → english → `未命名作品 #<mediaId>`
  // 关键形状 fixtures 中同标题两作品 → titleHits 不增且保留原名
});
test('简介去标签/解码实体/压缩空白/2000 码点截断；URL 白名单', () => {
  assert.equal(cleanDescription('<p>A &amp; B<br>C &#x4e2d;</p>'), 'A & B C 中');
  assert.equal(Array.from(cleanDescription('字'.repeat(2001))).length, 2001); // 2000 + …
  assert.equal(sanitizeExternalUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeExternalUrl('http://example.com/'), 'http://example.com/');
  assert.equal(sanitizeAniListCoverUrl('https://evil.test/a.jpg'), null);
  assert.equal(sanitizeAniListCoverUrl('http://s4.anilist.co/a.jpg'), null); // 封面要求 https
  assert.equal(sanitizeAniListCoverUrl('https://s4.anilist.co/a.jpg'), 'https://s4.anilist.co/a.jpg');
});
test('边界包含 weekStart、排除 weekEnd；genres 中文映射、未知保留、去重保序', () => { /* 未知 'X-Genre' 原样 */ });
```

运行：`node --test server/__tests__/transform.test.js server/__tests__/schema.test.js`；期望失败。

- [ ] **Step 2: 固化 `shared/schedule.schema.json`、错误类与夹具**

schema 用 JSON Schema 2020-12、`additionalProperties:false`、`schemaVersion:const 1`。`meta` 必填核心字段：`generatedAt,nextRefreshAt,seasonLabel,seasonLabelEn,seasons,weekStartDate,weekEndDate,weekStart,weekEnd,isoWeekYear,weekNumber,weekDays,dayCounts,seasonTotal,weekTotal,weekMediaTotal,refreshTimezone,autoRefreshTime,sources`；`sources.anilist={endpoint,fetchedAt,requests}`；`sources.bangumiData={mode:'cache'|'bundled'|'none',version,fetchedAt:string|null,matchedBy:'id'|'title'|'mixed'|'none',idHits,titleHits,unmatched,fallbacks:{remote,cache,bundled}}`。item 必填/可空严格按 §4.2（`airingId,mediaId,idMal,title,titleNative,titleRomaji,titleEnglish,aliases,titleFromBangumi,cover,siteUrl,bangumiId,bangumiUrl,officialSite,genres,averageScore,episodes,duration,format,status,premiereSeason,premiereYear,startDate,studios,description,airingAt,episode,weekday,date,time`），不设 `coverColor`。日期用 pattern，`episode` 可为 `null` 或 `>=0`；`averageScore` 0–100 整数或 null；`episodes/duration` 正整数或 null。

夹具 `anilist-airing.json` 包成 `{data:{Page:{pageInfo:{hasNextPage:false},airingSchedules:[…]}}}` 或测试读取其 `airingSchedules`；至少含 ID 命中、唯一标题命中、歧义标题、同作品两场、`episode:null/0`、`duration:null`、`isAdult:true`、`type:'MANGA'`、`airingAt===weekStartEpoch`、`airingAt===weekEndEpoch`、未知格式、HTML 简介、`javascript:` 官网。
夹具 `schedule-fixtures.js` 的 `makeScheduleDoc({name})` 在 T2 即固定全部名称与核心规模，不许拖到后续任务才补：`ready` = 总 81 条、`weekday=6`（2026-12-19）12 条、`weekMediaTotal=76`（5 部作品各 2 场）、`seasonTotal=122`、`dayCounts=[12,9,13,11,15,12,9]`，下一部为周六 19:30，且含 1 条 70+ 字长中文标题、1 条 `cover:null`、1 条 `averageScore:null`、1 条 `description:''`、搜索词“药屋”分别命中中文/原名/别名各 1 条的三个独立条目；`empty-today` = 今日 0 条、下一部在周三 12.16 19:30；`multi-edge` = 同作品两场 + `duration:null`（开场后 30 分钟才 ended）+ `episode:null` + `episode:0`；`empty-week` = 0 条；`stale` = 旧周（12.14 起）；`new-week` = 新周（12.21 起）。`ready` 的上述计数在 T2 测试中断言，并由 T8/T11 直接复用。所有工厂先构造原始行再调用真实 `transformSchedule` 生成（非手改 summary），所有输出过 `validateScheduleDoc + assertScheduleInvariants`。`bangumi-data.json` 顶层 `{items:[…]}`，`sites` 用 `aniList` 实际键（匹配忽略大小写），条目含 `titleTranslate.zh-Hans/zh-Hant/en`。

- [ ] **Step 3: 实现 schema 校验与转换，跑过测试**

不变量至少检查：`dayCounts` 长度/非负/和、`weekTotal===items.length`、`weekMediaTotal`、`airingId` 唯一且稳定排序、`airingAt∈[weekStartEpoch,weekEndEpoch)`、每项 `weekday/date/time` 等于 `secondsToBeijingSlot`、`dayCounts` 与逐项统计一致、`weekStartDate/weekEndDate` 与 `weekStart/weekEnd` 和 `weekDays` 一致、`seasons` 1–2 项且标签由 `weekStartDate/weekEndDate` 重算一致、ISO 周一致、`seasonTotal/weekMediaTotal` 非负。转换先按 `media && type==='ANIME' && isAdult===false && weekStartEpoch<=airingAt<weekEndEpoch` 过滤，再按 `airingId` 去重，再映射；`bangumi` 命中统计按最终去重后的不同 `mediaId` 计（先 ID 后唯一标题；多候选/零候选不算）；`genres` 映射表：Action 动作、Adventure 冒险、Comedy 喜剧、Drama 剧情、Ecchi 福利、Fantasy 奇幻、Horror 恐怖、Mahou Shoujo 魔法少女、Mecha 机甲、Music 音乐、Mystery 悬疑、Psychological 心理、Romance 恋爱、Sci-Fi 科幻、Slice of Life 日常、Sports 运动、Supernatural 超自然、Thriller 惊悚。`titleNative` 只取 `title.native || ''`（**不得**用 romaji/english 顶替，避免误标 `lang="ja"` 和详情重复），`titleRomaji` 取 `title.romaji || ''`，`titleEnglish` 取 `title.english || null`；只有展示名 `title` 按“bangumi zh-Hans → native → romaji → english → `未命名作品 #<mediaId>`”回退。`bangumiId`/`bangumiUrl`/`officialSite` 只在匹配条目且 ID 纯数字/URL 合格时存在。`cleanDescription` 先解码命名与十进制/十六进制数字实体，再把标签替换为空格，压空白、trim、按码点截断 2000 后加 `…`。实现 `fixtures` 工厂调用真实 `transformSchedule` 生成文档，保证自洽。

运行：`node --test server/__tests__/transform.test.js server/__tests__/schema.test.js`；期望 PASS。

- [ ] **Step 4: 提交**

```bash
git add shared/schedule.schema.json server/lib/errors.js server/lib/schema.js server/lib/transform.js test/fixtures server/__tests__
git commit -m "feat: add schedule contract, transformer and fixtures"
```

---

### Task 3: 外部 JSON 抓取、重试预算、AniList 与 bangumi-data 提供者

**Files:**
- Create: `server/lib/proxy.js`, `server/lib/atomic-file.js`, `server/lib/fetch-json.js`, `server/providers/anilist.js`, `server/providers/bangumi-data.js`
- Test: `server/__tests__/fetch-json.test.js`, `server/__tests__/atomic-file.test.js`, `server/__tests__/providers.test.js`

**Interfaces:**
- Consumes: T2 `RefreshError`、`isRetryableCode`、`validateScheduleDoc` 约定的 payload 形状；无磁盘存储依赖（仅 `atomicWriteFile` 与 cache 路径）。
- Produces `server/lib/atomic-file.js`：`atomicWriteFile(filePath, data, {fsImpl=fs.promises, retryDelays=[50,150,400]}={}): Promise<void>`（同目录 `.tmp-*` → `writeFile`/`handle.sync()` → close → rename；遇 `EPERM/EACCES/EBUSY` 重试；失败清理临时文件并抛 `RefreshError('cache_io')`）。
- Produces `server/lib/proxy.js`：`createProxyDispatcher(proxyUrl): {dispatcher: ProxyAgent|null, enabled:boolean}`；只返回 dispatcher，不保存/打印凭据 URL。
- Produces `server/lib/fetch-json.js`：`createRefreshBudget(limitMs=55000, now=Date.now): Budget`（`{limitMs,deadline,requests,remainingMs(),addRequest()}`）；`parseRetryAfter(value,nowMs): number|null`（毫秒，支持秒数与 HTTP-date）；`createFetchJson({fetchImpl=globalThis.fetch, now=Date.now, sleep, random=Math.random, dispatcher=undefined, setTimeoutImpl=setTimeout, clearTimeoutImpl=clearTimeout}={})` → `{fetchJson(req): Promise<{json,status,headers,attempts,dateHeader}>}`。`req`：`{url,method='GET',headers={},body,maxBytes,budget,timeoutMs=15000,retries=3,graphql=false,allowNotModified=false}`。
- Produces `server/providers/anilist.js`：`ANILIST_ENDPOINT='https://graphql.anilist.co'`、`createAniListProvider({fetchJson,endpoint=ANILIST_ENDPOINT,now=Date.now})` → `{fetchWeekSchedule({week,budget}), fetchSeasonMediaIds({seasons,budget}), probe({budget})}`。`fetchWeekSchedule` → `{rawSchedules,requests,fetchedAt,dateHeader,clockSkewMs}`；`fetchSeasonMediaIds` → `{mediaIds:number[],requests}`。
- Produces `server/providers/bangumi-data.js`：`readBangumiVersion(cwd=process.cwd()): string`、`validateBangumiPayload(payload): boolean`、`createBangumiDataProvider({fetchJson,dataDir,version,bundledPath,now=Date.now,fsImpl=fs.promises}={})` → `{load({budget}): Promise<{payload:any|null, meta:{mode:'cache'|'bundled'|'none', version, fetchedAt:string|null, fallbacks:{remote:boolean,cache:boolean,bundled:boolean}}}>}`。`load` 永不抛致命错误给刷新。

- [ ] **Step 1: 写失败的抓取/重试/原子写测试**

```js
// server/__tests__/fetch-json.test.js
test('429 按 Retry-After 秒数/HTTP 日期等待且最多 3 次尝试', async () => {
  // 第1次 429 Retry-After: 2 → sleep 收到 2000+jitter；第2次 503；第3次 200 → attempts=3
});
test('GraphQL 200 且 errors 非空抛 graphql_errors 且不重试', async () => { /* fetch 调用次数=1；err.code='graphql_errors' */ });
test('非 JSON Content-Type / 超大响应 / 预算不足均正确分类且不污染重试', () => { /* bad_payload / payload_too_large / budget_exceeded */ });
test('网络错误分类 dns_error/tls_error/network_unreachable，单请求超时 timeout 可重试', () => { /* cause.code ENOTFOUND/CERT_* */ });
test('每请求超时取 min(15000, 剩余预算)，重试延迟不越过整轮截止', () => { /* fake now/sleep 断言传入 timeout 与剩余值 */ });
```

```js
// server/__tests__/atomic-file.test.js
test('先写临时文件再 rename；EPERM 按 50/150/400ms 重试成功', async () => { /* 注入 fsImpl，记录 rename 次数 4 */ });
test('重试耗尽保留旧文件并抛 cache_io', async () => { /* 目标原内容不变，无残留 tmp */ });
```

运行：`node --test server/__tests__/fetch-json.test.js server/__tests__/atomic-file.test.js`；期望失败。

- [ ] **Step 2: 实现 `fetch-json.js`、`atomic-file.js`、`proxy.js` 并通过**

`fetchJson` 每次尝试 `budget.addRequest()` 并检查 `remainingMs()>0`；超时控制器在 `min(timeoutMs, remaining)` 中止：整轮 deadline 到 → `budget_exceeded`，否则 `timeout`。仅网络错、超时、429、5xx 重试；`Content-Type` 不含 `json` 为 `bad_payload`；按 `arrayBuffer()` 后字节数判断 `maxBytes`；GraphQL `json.errors?.length` → `graphql_errors`；响应 `dateHeader = headers.get('date')`。429 有 `Retry-After` 时 `delay=min(retryAfterMs,10000,remaining)`；延迟+抖动若超过剩余预算直接抛最后错误（预算为 0 用 `budget_exceeded`）。`allowNotModified` 且 304 时不解析正文、`json:null`。`proxy.js` 仅在 URL 非空时 `new ProxyAgent(url)`。

运行：`node --test server/__tests__/fetch-json.test.js server/__tests__/atomic-file.test.js`；期望 PASS。

- [ ] **Step 3: 写失败的提供者测试**

```js
// server/__tests__/providers.test.js
test('AniList 周查询传 airingAt_greater=weekStartEpoch-1，50/页，最多 10 页', async () => { /* 断言 variables、hasNextPage 翻页、第 10 页仍有下一页抛 payload_too_large */ });
test('AniList seasons 各自分页、按 ID 去重合并、不改 item 集合', async () => { /* 两季各两页，重复 id 只计一次，返回 mediaIds */ });
test('AniList 缺 data.Page 或 GraphQL errors 失败，绝不当作空周', async () => { /* bad_payload / graphql_errors */ });
test('bangumi 24h 缓存、If-None-Match 304 续期、200 校验后替换', async () => { /* 三次 load：fresh 不发请求；过期 304 更新 fetchedAt；200 写 cache */ });
test('bangumi 远端失败回退旧缓存→bundled→none，且请求/结果上限 12MB', async () => { /* mode/fallbacks 与 fetchedAt 断言；网络抛错被吞掉 */ });
test('bangumi 顶层 items 无效判坏；bundled 缺失返回 none', async () => { /* validateBangumiPayload */ });
```

运行：`node --test server/__tests__/providers.test.js`；期望失败。

- [ ] **Step 4: 实现两个提供者并通过**

AniList 两个查询的字段集合逐项按 §4.1：周查询每次 `Page(page:$page, perPage:50){pageInfo{hasNextPage} airingSchedules(airingAt_greater:$from, airingAt_lesser:$to, sort:TIME){id mediaId episode airingAt media{id idMal type isAdult title{romaji native english} coverImage{extraLarge large} siteUrl description(asHtml:false) genres episodes duration format status averageScore popularity season seasonYear startDate{year month day} studios(isMain:true){nodes{name}}}}}`；当季查询 `Page(page:$page, perPage:50){pageInfo{hasNextPage} media(season:$season, seasonYear:$seasonYear, type:ANIME, isAdult:false, sort:[POPULARITY_DESC]){id}}`。每查询第 10 页仍 `hasNextPage===true` → `payload_too_large`；缺 `data.Page` → `bad_payload`；`fetchJson` 传 `graphql:true,maxBytes:2*1024*1024`。`probe` 用 `Page(perPage:1){media(id:1){id}}` 测延迟。`clockSkewMs` = `Date.parse(dateHeader) - now()`（无 Date 头为 null）。

bangumi 文件：缓存 `cache/bangumi-data-<version>.json`、元数据 `cache/bangumi-data.meta.json`（含 `etag,fetchedAt,version`）。远端 URL 固定 `https://cdn.jsdelivr.net/npm/bangumi-data@${version}/dist/data.json`，不传 `@latest`；使用 `min(20_000, budget.remainingMs())` 的独立子预算，`maxBytes:12*1024*1024,allowNotModified:true`；校验器要求对象且 `items` 为数组、每项有字符串 `title` 与数组 `sites`。`fallbacks` 语义：正常命中均为 false；远端尝试失败 → `remote:true`；随后用旧缓存 → `cache:true`；用快照 → `bundled:true`。远端 200 有效或 304 有效后都写/续 `meta`，`mode:'cache'`，`fetchedAt` 为本次时间；写入失败仍可用内存 payload 但尝试失败不致命。

运行：`node --test server/__tests__/fetch-json.test.js server/__tests__/atomic-file.test.js server/__tests__/providers.test.js`；期望 PASS。

- [ ] **Step 5: 提交**

```bash
git add server/lib/proxy.js server/lib/atomic-file.js server/lib/fetch-json.js server/providers server/__tests__
git commit -m "feat: add resilient fetch and upstream providers"
```

---

### Task 4: 缓存/状态/锁持久化与刷新单飞管理器

**Files:**
- Create: `server/lib/storage.js`, `server/refresh.js`
- Test: `server/__tests__/storage.test.js`, `server/__tests__/refresh.test.js`

**Interfaces:**
- Consumes: T1 `getWeekInfo,computeIsStale,getNextRefreshAt,getTargetKey,getLatestBoundaryMs,getAutoBackoffAt,formatBeijingDateTime`；T2 `validateScheduleDoc,assertScheduleInvariants,RefreshError,toErrorObject`；T3 `atomicWriteFile,createRefreshBudget`。
- Produces `server/lib/storage.js`：`createStorage({dataDir,now=Date.now,logger=null})` → `{paths,ensureDirs(),cleanStaleTemps(maxAgeMs=600000),loadCache(),saveSchedule(doc),loadStatus(),saveStatus(status),acquireLock({runId,pid=process.pid,nowMs,waitMs=2000}),readLock()}`。`paths`：`dataDir,data,cache,logs,schedule,status,lock,corruptPath(ts)`。`loadCache()` → `{state:'ok',doc}` \| `{state:'missing'}` \| `{state:'corrupt',reason,quarantined}`（损坏文件改名为 `schedule.corrupt-<yyyyMMdd-HHmmss>.json`，不删除）；`acquireLock` 失败抛 `RefreshError('lock_busy')`，返回 `{release():Promise<void>}`。
- Produces `server/refresh.js`：`createRefreshManager({storage,fetchSchedule,logger,config,serviceInfo:{version,pid,port,host,dataDir,startedAtMs},now=Date.now,idFactory=randomUUID,newBudget=createRefreshBudget,clockSkewWarnMs=300000})` → `{init(),getSnapshot(nowMs?),refresh({trigger,nowMs,attempt=null,targetKey=null}),getHealth(nowMs?),getCacheMeta(),getStatus(),isRefreshing(),getLastLoadState()}`。`fetchSchedule({week,nowMs,budget,runId})` → `{doc,clockSkewMs}`；`refresh` 返回成功响应体，失败抛 `RefreshError`；`getSnapshot` 返回 `{status:200|202|503, body}`；`getHealth` 返回 §4.3 完整 health 对象。
- `StatusDoc` 固定：`{schemaVersion:1,lastAttemptAt,lastOk,lastError,lastSuccessAt,trigger,runId,durationMs,attempts,targetKey,nextAttemptAt}`。

- [ ] **Step 1: 写失败的持久化/锁测试并确认失败**

```js
// server/__tests__/storage.test.js
test('损坏 JSON/schema 不符/不变量失败都改名隔离并返回 corrupt，不把部分数据交给调用方', async () => { /* 三种输入各建临时 dataDir；文件改名为 schedule.corrupt-*；再次 load 为 missing */ });
test('saveSchedule 原子写且旧文件在 rename 全失败时保留', async () => { /* 注入/只读触发 cache_io；原 JSON 字节不变 */ });
test('跨进程锁：wx 互斥；同 runId 才可释放；>120s 或死 pid 可抢占；2s 超时 lock_busy', async () => { /* 第二个 runId 等待约 2s 后抛 RefreshError；stale 立即抢占 */ });
test('cleanStaleTemps 只清理 data/cache 中超过 10 分钟的 *.tmp-*', async () => { /* 新 tmp 保留 */ });
```

运行：`node --test server/__tests__/storage.test.js`；期望失败。

- [ ] **Step 2: 实现 `storage.js` 并通过**

`loadCache` 顺序：读文件（ENOENT→missing）→ JSON.parse → `validateScheduleDoc` → `assertScheduleInvariants`；任何失败 `rename(schedule, corruptPath(now()))`；rename 失败只记日志并仍返回 `corrupt, quarantined:null`，原文件保留。`saveSchedule/saveStatus` 用 `atomicWriteFile`，JSON 字符串写入。锁文件内容 `{pid,createdAt:new Date(nowMs).toISOString(),runId}`；持锁者存活用 `process.kill(pid,0)`（ESRCH=死，EPERM=活）；等待轮询 100ms；释放前重读并仅删除 `runId` 相同的锁。`ensureDirs` 创建 `data/cache/logs`。运行测试，期望 PASS。

- [ ] **Step 3: 写失败的刷新状态机测试并确认失败**

```js
// server/__tests__/refresh.test.js
test('5 个并发 manual refresh 共享单飞，只调用一次 fetchSchedule，完成后开始 10s 冷却', async () => { /* fetch 延迟 resolver；5 个 Promise 同 runId；请求数 1；返回 meta.manualCooldownSec===10；立即第 6 次抛 cooldown+retryAfterSec=10 */ });
test('手动失败也冷却；自动触发绕过手动冷却但受单飞约束', async () => { /* 第1次 reject；立即 manual 429；auto 仍执行；auto 完成后 manual 仍受上次 manual 完成时间约束 */ });
test('失败保留旧缓存，状态 lastError 仅在失败尝试不早于 generatedAt 时暴露', async () => { /* 先成功 doc A，再失败；200 meta.lastError 非空且 items 仍 A；再成功后 lastError=null */ });
test('无缓存：刷新中 202 preparing；失败 503 带 runId/attemptedAt；成功后 200', async () => { /* 用 deferred promise 检查中间 snapshot */ });
test('成功校验失败/写盘失败均不替换内存缓存，状态落盘失败不影响已成功缓存', async () => { /* bad_payload / cache_io 分支 */ });
test('跨进程锁冲突抛 lock_busy；init 清陈旧临时文件并加载 corrupt 状态', async () => { /* 预置他进程活锁；health cache.state='corrupt' */ });
test('自动失败按 attempt 写 nextAttemptAt，success 清空 attempts/nextAttemptAt', async () => { /* attempt=3 → +1h；success → attempts 0,nextAttemptAt null */ });
test('health 字段完整：app/version/pid/port/host/startedAt/uptimeSec/dataDir/cache/boundarySatisfied/refreshing/refreshStartedAt/refreshRunId/nextRefreshAt/lastAttempt/sourceMode', async () => { /* 断言 app==='hoso-timetable' 与挂死只读 refreshStartedAt */ });
```

运行：`node --test server/__tests__/refresh.test.js`；期望失败。

- [ ] **Step 4: 实现 `refresh.js` 并通过**

状态与规则：`init` 调 `ensureDirs/cleanStaleTemps/loadCache/loadStatus`，记住 `lastLoadState`（`ok|missing|corrupt`）与 status。`refresh` 开始时若 `trigger==='manual'` 且 `now-lastManualCompletedAt<10000` → 抛 `RefreshError('cooldown', '操作太频繁，请稍后再试。', {retryAfterSec:ceil(rem/1000)})`；否则若已有 in-flight 则加入同一 Promise（不新增外部请求），并标记 manual waiter。新刷新同步设置 `inFlight={runId,startedAtMs,promise}` 后再进入异步体，保证紧接着的 `getSnapshot` 看到 `refreshing=true`。异步体：`acquireLock` → `budget=newBudget(55000, now)` → `fetchSchedule` → 用完成时刻 `now()` 重写 `doc.meta.generatedAt` 与 `doc.meta.nextRefreshAt` → `validateScheduleDoc`+`assertScheduleInvariants`（失败 `bad_payload`）→ `saveSchedule`（失败 `cache_io`）→ 替换内存 cache 与 `lastLoadState='ok'` → 写成功 status（`attempts:0,nextAttemptAt:null`；写 status 失败只记日志）→ 清理 in-flight 并设 `lastManualCompletedAt=now()`（有 manual waiter 时，成功或失败都设）。失败：把任意错误规范为 `RefreshError`（未知错误 `network_unreachable` 或保留 cause code），写 status：`lastOk:false,lastError:{code,message},lastSuccessAt:上一成功时间||cache.generatedAt`；自动调用带 `attempt,targetKey` 时写 `attempts:attempt,nextAttemptAt:getAutoBackoffAt(attempt,now)`（null 保留 null）；手动失败保留既有 attempts/nextAttemptAt，不增加。永远在 finally 释放锁、清 in-flight。`getSnapshot` 每次重算运行期 meta 字段、冷却剩余（`0..10` 向上取整，`manualRefreshAvailableAt` 为 exact 可用时刻或 null）；缓存存在总返回 200（即使 `isStale/refreshing/lastError`）；无缓存且 refreshing 返回 202；无缓存有失败 status 返回 503 `attemptedAt=status.lastAttemptAt`；其他无缓存返回 503 `{code:'no_cache',message:'数据尚未就绪，请稍后重试。',runId:null}`。`getHealth` 中 `cache.state` 按内存 cache / `lastLoadState==='corrupt'` / missing；`lastAttempt` 为 `{at:lastAttemptAt,ok:lastOk,error:lastError}` 或 null；`sourceMode={anilist:'live',bangumiData:cache?.meta.sources.bangumiData.mode??'none'}`；`boundarySatisfied` 无缓存 false；时钟偏差超阈值记 `clock.skew` 告警。

运行：`node --test server/__tests__/storage.test.js server/__tests__/refresh.test.js`；期望 PASS。

- [ ] **Step 5: 提交**

```bash
git add server/lib/storage.js server/refresh.js server/__tests__
git commit -m "feat: add atomic cache storage and single-flight refresh manager"
```

---

### Task 5: 配置优先级、JSON 日志与 04:00 调度/退避

**Files:**
- Create: `server/config.js`, `server/logger.js`, `server/scheduler.js`
- Test: `server/__tests__/config.test.js`, `server/__tests__/logger.test.js`, `server/__tests__/scheduler.test.js`

**Interfaces:**
- Consumes: T1 `getNextRefreshAt,computeIsStale,isBoundarySatisfied,getTargetKey,getAutoBackoffAt,MAX_AUTO_ATTEMPTS`；T2 `RefreshError`。
- Produces `server/config.js`：`ConfigError extends Error {exitCode}`、`isLoopbackHost(host): boolean`、`loadConfig({argv=process.argv.slice(2),env=process.env,platform=process.platform,fsImpl=fs}={}): Config`。`Config`：`{host,port,dataDir,devApi,adminToken,proxyUrl,allowedHosts:string[],allowedOrigins:string[],authRequired,distDir,projectRoot,requestTimeoutMs:90000,headersTimeoutMs:15000,keepAliveTimeoutMs:5000}`。
- Produces `server/logger.js`：`createLogger({logDir,now=Date.now,consoleImpl=console,maxBytes=5*1024*1024,fsImpl=fs}={})` → `{info(event,fields?),warn(event,fields?),error(event,fields?),log(level,event,fields?)}`。
- Produces `server/scheduler.js`：`createScheduler({manager,logger,now=Date.now,timers={setTimeout,clearTimeout,setInterval,clearInterval},watchdogIntervalMs=600000})` → `{start(),stop(),check(reason): 'started'|'skipped-refreshing'|'skipped-not-needed'|'skipped-backoff'|'skipped-exhausted',whenIdle(): Promise<void>,getNextTimerAt()}`；`reason` 为 `'startup'|'schedule'|'watchdog'|'request'`。

- [ ] **Step 1: 写失败的配置/日志测试**

```js
// server/__tests__/config.test.js
test('优先级 CLI > env > <dataDir>/config.json > 默认；config.json 只读 host/port', () => { /* --port 9000 覆盖 HOSO_PORT；--data-dir 决定配置文件位置；token/代理不落 config.json */ });
test('默认 127.0.0.1:8787 与平台默认数据目录', () => { /* win32→%LOCALAPPDATA%\\HosoTimetable；linux→XDG_STATE_HOME/hoso-timetable 或 ~/.local/state/hoso-timetable */ });
test('非法端口/config 抛 ConfigError；非回环无 token 退出码 2', () => { /* port 80/70000/abc；host 0.0.0.0 无 token → authRequired 抛出 exitCode 2；有 token authRequired=true */ });
test('devApi 额外 Host 8788 与 Origin 5173；生产模式没有这些例外', () => { /* allowedHosts/allowedOrigins 精确数组 */ });
```

```js
// server/__tests__/logger.test.js
test('JSON Lines 写入、字段白名单与 5MB 轮转保留 .1', () => { /* 日志含 ts/level/event/runId；token/代理 URL/原始响应被剔除；超限先移 .1 */ });
test('写日志失败回退 console，不影响调用方', () => { /* fsImpl 抛错不传播 */ });
```

运行：`node --test server/__tests__/config.test.js server/__tests__/logger.test.js`；期望失败。

- [ ] **Step 2: 实现 `config.js` 与 `logger.js` 并通过**

`loadConfig` 先解析 CLI/env 得 `dataDir`，再读 `<dataDir>/config.json`（不存在忽略；非法 JSON/端口报中文 `ConfigError`），合并 host/port，最后算 `authRequired = !isLoopbackHost(host) || Boolean(adminToken)`；`!isLoopbackHost && !adminToken` 抛 exitCode 2。`allowedHosts` 默认 `[`127.0.0.1:${port}`,`localhost:${port}`,`[::1]:${port}`]`（非回环为 `${host}:${port}` 及配置 host 的 localhost 形式不额外加）；`--dev-api` 追加 `localhost:8788`,`127.0.0.1:8788`；`allowedOrigins` 默认 `http://${host}:${port}` 及 `http://127.0.0.1:${port}`、`http://localhost:${port}`；devApi 追加 5173 两个 origin。`proxyUrl = env.HOSO_HTTPS_PROXY || env.HTTPS_PROXY || env.https_proxy || ''`。日志只允许字段：`runId,trigger,durationMs,code,message,attempt,data`；`data` 递归只保留 `version,port,launcher,dataDir,pages,items,hits,requests,weekTotal,seasonTotal,bangumiMode,mode,reason,path,bytes`；未知键丢弃，任何字符串形如 URL 带 `@` 或 `token=` 的值丢弃。轮转在写入前检查当前文件大小，超 5MB 时删除 `.1`、rename 当前为 `.1`、再写新文件；错误只回退 `consoleImpl`。

- [ ] **Step 3: 写失败的调度器测试并确认失败**

```js
// server/__tests__/scheduler.test.js
test('04:00 setTimeout 自续；睡眠后事件循环晚触发只补刷一次并重算下一个边界', async () => { /* 注入假 timers/now：从 23:00 推进跨 04:00，再跨两天；check 只 started 一次；下一 timer 为次日 04:00 */ });
test('每次 GET/轻量 check 只在 needs（无缓存、周不一致、或 04:00 边界未满足）+ 未刷新 + 退避允许时触发', async () => { /* cache ok 且 boundary 满足 → skipped-not-needed；cache 为当天 04:00 之前生成（boundary 未满足）→ 必须触发而非 skipped；refreshing → skipped-refreshing */ });
test('同 targetKey 自动退避 5 次后停止；targetKey 变化重置；手动不受 nextAttemptAt 约束', async () => { /* manager.refresh 收到的 attempt 依次 1..5，nextAttemptAt 断言 +2m/+15m/+1h/+4h/null；第6次 skipped-exhausted */ });
test('check 同步进入 refreshing，不等待网络；whenIdle 可等待完成', async () => { /* 调用返回后立即 manager.isRefreshing()===true */ });
test('stop 清除 timeout 与 10 分钟 interval，不再触发', async () => { /* watchdogIntervalMs=600000 */ });
```

运行：`node --test server/__tests__/scheduler.test.js`；期望失败。

- [ ] **Step 4: 实现 `scheduler.js` 并通过**

`check(reason)` 绝不先 `await`：读 `manager.getCacheMeta()` 与 `getStatus()` 同步计算。needed = 无缓存 `meta` 或 `computeIsStale(meta, nowMs)` 或 `!isBoundarySatisfied(Date.parse(meta.generatedAt), nowMs)`；`targetKey=getTargetKey(meta,nowMs)`；`sameTargetFail = status.lastOk===false && status.targetKey===targetKey`。若 `manager.isRefreshing()` 返回 skipped-refreshing；sameTargetFail 时：`attempts=status.attempts??0`，`attempts>=5` → skipped-exhausted，`nextAttemptAt && Date.parse(nextAttemptAt)>nowMs` → skipped-backoff，否则 `attempt=attempts+1`；非 sameTargetFail `attempt=1`。触发 `manager.refresh({trigger:mapReason(reason),nowMs,attempt,targetKey})`，`trigger` 映射 `startup→startup,schedule→schedule,watchdog→watchdog,request→request`。保存返回 Promise 到 `current` 供 `whenIdle()`；失败仅记日志（`refresh.failure`）。`start()` 设置 `setTimeout` 到 `getNextRefreshAt(now())`（回调只调一次 `check('schedule')`，随后无条件 `scheduleNext()`）、`setInterval(…,600000)` 调 `check('watchdog')`，再 `check('startup')`。`stop()` 清两个计时器并把 `current` 置空。timer 回调异常用 logger 记录。运行测试，期望 PASS。

- [ ] **Step 5: 提交**

```bash
git add server/config.js server/logger.js server/scheduler.js server/__tests__
git commit -m "feat: add config, structured logging and refresh scheduler"
```

---

### Task 6: Express 应用、安全边界、运行时装配、CLI 刷新与 doctor

**Files:**
- Create: `server/runtime.js`, `server/app.js`, `server/index.js`, `server/lib/security.js`, `server/lib/auth.js`, `server/cli-refresh.js`, `server/cli-doctor.js`, `tests/live/live-smoke.mjs`
- Test: `server/__tests__/api.test.js`, `server/__tests__/security.test.js`, `server/__tests__/cli-doctor.test.js`

**Interfaces:**
- Consumes: T2 `buildBangumiIndex,transformSchedule,validateScheduleDoc`；T3 providers、`createProxyDispatcher`、`createFetchJson`、`readBangumiVersion`；T4 `createStorage,createRefreshManager`；T5 `loadConfig,createLogger,createScheduler`。
- Produces `server/lib/security.js`：`isAllowedHost(hostHeader, config): boolean`、`isAllowedPostRequest({origin,secFetchSite,host}, config): boolean`、`isCliTrigger({headers, origin, secFetchSite, remoteAddress}): boolean`（仅 `X-Hoso-Cli: 1` + 无 Origin + 无 Sec-Fetch-Site + remoteAddress 属于 loopback，用于把本机 CLI 的 POST 映射为 `trigger:'cli'`，不适用浏览器跨站请求）、`securityHeaders(): Record<string,string>`。
- Produces `server/lib/auth.js`：`verifyBearer(header, token): boolean`（双方 SHA-256 后 `timingSafeEqual`）。
- Produces `server/app.js`：`createApp({config,manager,scheduler,logger,version,distDir}): Express`。
- Produces `server/runtime.js`：`buildFetchSchedule({anilist,bangumi,version,now})` → T4 `fetchSchedule` 回调；`createRuntime(config,{fetchImpl,now,logger}={})` → `{app,manager,scheduler,logger,server?}`（尚未 `listen`；`init()` 挂 `manager.init()`，由入口调用）。
- Produces `server/cli-refresh.js`：`decideRefreshRoute(health,config): 'use-service'|'run-local'|'foreign-port'`、`main()`；CLI 以退出码 0/1 返回。
- Produces `server/cli-doctor.js`：`runDoctor(config, deps): Promise<{checks:{id,status:'OK'|'WARN'|'FAIL',message,advice?}[],exitCode:number}>`、`main()`。
- Produces `server/index.js`：唯一可执行入口；`main()` 可被测试导入但不自动执行（用 `if (import.meta.url === pathToFileURL(process.argv[1]).href) main()`）。

- [ ] **Step 1: 写失败的 API/安全测试并确认失败**

```js
// server/__tests__/api.test.js（真实 Express 监听 127.0.0.1:0，temp dist/manager 替身）
test('GET /api/schedule 透传 200/202/503 且触发轻量 scheduler.check("request")', async () => { /* fake manager 返回三态；check 调用一次且不阻塞响应 */ });
test('POST /api/refresh 成功 200、失败 502、手动冷却 429+Retry-After、CLI trigger 绕开手动冷却、锁冲突 423、未知错误 500 带 runId', async () => { /* 错误对象 shape 与无堆栈；manager.refresh 收到的 trigger 为 manual 或 cli */ });
test('未知 /api/* 为 404 JSON；非 /api GET 回退 index；dist 缺失 503 中文说明', async () => { /* 不把 /api/unknown 回退 HTML */ });
test('health 原样 200；静态 assets 长缓存、index/theme-init no-cache、gzip 生效、CSP 等头齐全', async () => { /* 构造 >1KB 文本断言 content-encoding；头逐项 */ });
```

```js
// server/__tests__/security.test.js
test('Host 白名单 403 文本；无 CORS/预检无允许头；devApi 额外 Host 生效', () => { /* Host evil.test:8787 → 403；OPTIONS 不应返回 ACAO */ });
test('POST：非 application/json 415；跨 Origin 403；Sec-Fetch-Site cross-site 403；无 Origin/Sec-Fetch-Site 的本机请求可进入', () => { /* devApi 允许 5173 Origin；isCliTrigger 仅 loopback + X-Hoso-Cli:1 + 无 Origin + 无 Sec-Fetch-Site 为 true；带 Origin 或非 loopback 为 false */ });
test('authRequired：缺/错 Bearer 401，正确 200；日志异常不泄露 token', () => { /* verifyBearer 常量时间；401 文案“管理口令不正确。” */ });
test('---dev-api 只允许 localhost:8788/127.0.0.1:8788 代理 Host 与 5173 Origin，生产配置不含例外', () => { /* loadConfig 真实产物喂给 guard */ });
```

运行：`node --test server/__tests__/api.test.js server/__tests__/security.test.js`；期望失败。

- [ ] **Step 2: 实现 `security/auth/app.js` 并通过**

安全头逐字：`Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.anilist.co; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`，以及 `X-Content-Type-Options:nosniff`、`Referrer-Policy:no-referrer`、`X-Frame-Options:DENY`、`Permissions-Policy:camera=(), microphone=(), geolocation=()`；`app.disable('x-powered-by'); app.set('trust proxy', false)`。中间件顺序：安全头 → Host 校验（所有请求）→ `/api` 路由（先 `express.json({limit:'10kb',type:'application/json',strict:true})`，body 解析错误转 400 JSON）→ 静态 → SPA。`POST /api/refresh` 顺序：Content-Type 媒体类型必须 `application/json`（否则 415）→ Origin 若在则 `new URL(origin).host === host` 或命中 `allowedOrigins`（否则 403）→ `Sec-Fetch-Site` 若在且非 `same-origin|none` 403 → `authRequired && !verifyBearer` 401 → body 必须为无额外键的空对象 `{}`，否则返 400 `{error:{code:'invalid_request',message:'请求体必须为空对象。',runId:null}}`（该请求校验码只用于此边界；测试至少覆盖 `{}` 与 415）→ `const trigger = isCliTrigger({headers:req.headers, origin:req.headers.origin, secFetchSite:req.headers['sec-fetch-site'], remoteAddress:req.socket.remoteAddress}) ? 'cli' : 'manual'; await manager.refresh({trigger})`（手动 10 秒冷却只由 manager 对 `trigger==='manual'` 生效；CLI 的 `trigger:'cli'` 不受手动冷却且不写手动冷却时间；`authRequired` 仍先验 Bearer；浏览器即使发 `X-Hoso-Cli` 也会因 Origin/Sec-Fetch-Site 不满足而回到 manual，跨站自定义头会触发无 CORS 的预检失败）；`RefreshError` 映射：`cooldown`→429 且 `Retry-After` 头、`lock_busy`→423、`auth_failed`→401，其余→502，错误体 `{error:{code,message,runId,attemptedAt?,retryAfterSec?}}`。静态：`/assets/*` `Cache-Control: public,max-age=31536000,immutable`，`/`、`/index.html`、`/theme-init.js` `no-cache`，其余文件短缓存/默认；`compression({threshold:1024})`；`dist/index.html` 缺失且非 devApi 请求 SPA 路径返回 503 文本“请先运行 npm run build 构建前端。”；devApi 下 SPA 路径返回 404。`GET /api/schedule` 先 `scheduler.check('request')` 再 `manager.getSnapshot()`。实现后跑测试通过。

- [ ] **Step 3: 写失败的 runtime/CLI/doctor 测试并确认失败**

```js
// server/__tests__/cli-doctor.test.js
test('buildFetchSchedule 组装顺序：周排期→seasons→bangumi 子预算→transform，任何 AniList 失败外抛', async () => { /* fake providers 记录顺序；bangumi 返回 null 仍生成 mode none 的 doc */ });
test('decideRefreshRoute：本服务旧/新 dataDir→use-service；连接拒绝→run-local；其他 app 占端口→foreign-port', () => { /* 不误杀/不覆盖其他 HTTP 服务 */ });
test('doctor 项与退出码：dist/数据目录空间/health/端口/AniList/jsDelivr/代理/时钟偏差；只读', async () => { /* 注入 probes；有 FAIL→exitCode 1，都 OK/WARN→0；不调用 POST */ });
test('CLI refresh 探测到本服务时带 X-Hoso-Cli:1 POST 而不是直接写缓存且不触手动冷却；端口被陌生服务占用时退出 1', async () => { /* 本地 http mock 记录方法/路径/header；mock 服务回 200 时 CLI 退出 0；manager 对 trigger=cli 不施加/不写入 manual 冷却 */ });
```

运行：`node --test server/__tests__/cli-doctor.test.js`；期望失败。

- [ ] **Step 4: 实现 `runtime.js`、`index.js`、两个 CLI 与 `live-smoke.mjs`**

`buildFetchSchedule`：`week=getWeekInfo(nowMs)` → `anilist.fetchWeekSchedule` → `anilist.fetchSeasonMediaIds` → bangumi 子预算 `createRefreshBudget(Math.min(20_000,budget.remainingMs()), nowMs)` 调 `bangumi.load` → `buildBangumiIndex(payload)` → `transformSchedule({rawSchedules,seasonMediaIds,week,bangumiIndex,bangumiSource:meta,nowMs,fetchedAt:new Date(now()).toISOString(),requests:budget.requests,endpoint})`；返回 `{doc,clockSkewMs}`。`createRuntime` 顺序：logger → storage → providers（`readBangumiVersion()` 与 `node_modules/bangumi-data/dist/data.json`）→ manager（`serviceInfo` 用真实 pid/port/host/dataDir/version/startedAtMs）→ scheduler → `createApp`。`index.js`：`loadConfig` 错误打印中文并 `process.exit(error.exitCode??1)`；非 devApi 且 `dist/index.html` 不存在退出 1 并打印“请先运行 npm run build”；`manager.init()` 后 `server.listen(port,host)`，配置 `requestTimeout=90000,headersTimeout=15000,keepAliveTimeout=5000`；启动日志 `server.start`；`scheduler.start()` 触发启动补刷；`SIGINT/SIGTERM` 停止调度、关服务器、退出 0；`uncaughtException/unhandledRejection` 记日志后退出 1。CLI refresh：读 config，`probe` 自己 `GET http://127.0.0.1:<port>/api/health`（3s 超时，身份 `app==='hoso-timetable'` 且 `dataDir` 相同）→ own 时 `POST /api/refresh`（有 token 带 `Authorization`，`Content-Type: application/json`，`X-Hoso-Cli: 1`，body `{}`，本机 CLI 与 `npm run refresh` 不触发/不受 10 秒手动冷却）；连接拒绝时创建 storage/manager/provider 不监听，`init` 后 `refresh({trigger:'cli'})`；foreign-port 时报告占用退出 1。doctor 检查项与 [OK]/[WARN]/[FAIL] 输出按 §6.3，Windows 任务/启动项检测用注入的 `serviceInspector`（默认 `powershell.exe -NoProfile -Command Get-ScheduledTask...`，平台非 win32 时 WARN），AniList 用 `probe`、jsDelivr 用 `GET https://cdn.jsdelivr.net/npm/bangumi-data@<version>/dist/data.json` 的 `HEAD` 或小范围 GET（不下载全文），数据目录检查写权限与可用空间 `>=250MB`，代理只输出“已启用/未启用”，时钟偏差读响应 `Date`。`tests/live/live-smoke.mjs` 顺序执行 AniList 探针与 jsDelivr HEAD，60s 总超时，成功打印延迟与模式，失败退出 1。

运行：`node --test server/__tests__/api.test.js server/__tests__/security.test.js server/__tests__/cli-doctor.test.js`；期望 PASS。

- [ ] **Step 5: 提交**

```bash
git add server tests/live server/__tests__
git commit -m "feat: add HTTP app, runtime wiring, CLI tools and doctor"
```

---

### Task 7: 前端基座、主题、endfield 资产、API 类型、单一 `useNow` 与搜索/日期状态

> **开始编码前必须执行：**用 Skill 加载 `frontend-design` 并完整读取 `references/zh-CN.md`；读取 `.workbuddy/skills/endfield-ui/SKILL.md` 及 `references/variation.md`、`references/platforms/web.md`、`references/motion.md`、`references/components.md`、`references/patterns.md`。不要把游戏素材、游戏字体、游戏标志、截图或文案带入项目；只复制 `endfield.css`、两张等高线、`tokens.json`（仅参考，不 import）、`LICENSE`；不要复制 `fx.js`、`variant.js`、`dial.js`。

**Files:**
- Create: `index.html`, `vite.config.ts`, `playwright.config.ts`, `src/vite-env.d.ts`, `src/main.tsx`, `src/App.tsx`, `src/types.ts`, `src/api.ts`, `src/hooks/useNow.ts`, `src/lib/search.ts`, `src/lib/airing.ts`, `src/styles/app.css`
- Modify: `tsconfig.json`（把 T1 占位替换为下方完整 compilerOptions）
- Create: `public/theme-init.js`, `public/favicon.svg`, `shared/ui-state.js`, `shared/ui-state.d.ts`
- Copy: `src/vendor/endfield/{endfield.css,LICENSE,tokens.json,contours/contour-a.svg,contours/contour-b.svg}`
- Create: `tests/e2e/fixture-server.mjs`
- Test: `server/__tests__/ui-state.test.js`

**Interfaces:**
- Consumes: T1 `shared/time.js,shared/search.js,shared/airing.js,shared/format.js`；T2 夹具形状；T6 的 API 合同。
- Produces `src/types.ts`：`Weekday=1|2|3|4|5|6|7`、`WeekDay`、`SeasonRef`、`Genre`（string）、`ScheduleItem`（§4.2 全部字段的精确联合类型）、`ScheduleMeta`（核心 meta + `isStale:boolean,lastAttemptAt:string|null,lastError:{code:string,message:string}|null,refreshing:boolean,manualCooldownSec:number,manualRefreshAvailableAt:string|null,authRequired:boolean`）、`ScheduleResponse={meta:ScheduleMeta,items:ScheduleItem[],serverNow:string}`、`ErrorBody={error:{code:string,message:string,runId:string|null,attemptedAt?:string|null,retryAfterSec?:number}}`、`HealthResponse`（§4.3 字段）、`UiError={code,message,runId,attemptedAt,retryAfterSec}`、`GlobalNotice={priority:3|4|5|6,flag:'注意'|'失败',text:string}`。
- Produces `src/api.ts`：`class ApiError extends Error {status:number|null;code:string;runId:string|null;attemptedAt:string|null;retryAfterSec:number|null;payload:unknown}`；`getSchedule(signal?): Promise<{kind:'ready',data:ScheduleResponse}|{kind:'preparing',message:string,runId:string|null,serverNow:string}>`（200/202；503/网络抛 `ApiError`）；`postRefresh(token?:string): Promise<ScheduleResponse>`（体固定 `{}`、`Content-Type: application/json`；429 先读 `Retry-After` 头再读 `error.retryAfterSec`；网络错 `code:'service_unreachable'`、中文“无法连接本机更新服务，请确认后台程序正在运行。”）。
- Produces `src/hooks/useNow.ts`：`useNow(offsetMs:number): number`——单个 `setTimeout` 对齐到下一整秒（`1000-(Date.now()+offset)%1000`），`visibilitychange` 回前台立即重算，卸载清理。
- Produces `shared/ui-state.js`：`createUiState(todayWeekday)`→`{day,query:'',submittedQuery:'',genre:'全部',expanded:false,followToday:true}`；`changeQueryInput(state,raw)`；`submitQuery(state,raw,items)`（`trim` 后空立即退出搜索、保留 `day`/`genre`，若该类型在当日计数 0 则 `genre='全部'`）；`clearSearch(state,items)`；`selectDay(state,day,todayWeekday)`（清 `query/submittedQuery/genre`，`followToday=day===todayWeekday`）；`selectGenre(state,label)`（重复点已选=选“全部”）；`toggleExpanded(state)`；`clearSearchAndGenre(state)`；`deriveScope(items,state)`→`{searchMode,baseScope,displayed}`；`applyNewData(state,{items,weekChanged,todayWeekday})`；`applyMidnight(state,todayWeekday)`。`src/lib/search.ts` 只做带类型的重导出并定义 `getGenreCandidates(items) = countGenres(items)`、`getThreeGenres(genres:string[]) = genres.slice(0,3)`；`src/lib/airing.ts` 重导出 `sortItems/getAiringStatus/pickNextUp/buildNextUpView/getBoardProgress` 类型的封装。
- Produces `public/theme-init.js`：普通外部脚本（无内联、无模块依赖），读 `localStorage['hoso-theme']` 仅接受 `light|dark`，否则 `matchMedia('(prefers-color-scheme: dark)')`，写 `document.documentElement.dataset.theme`；同步设置/创建 `meta[name=theme-color]` 为 `#f4f4f2` 或 `#191919`。`index.html` 在 `<head>` 最前引用 `/theme-init.js`，根元素精确设置六个 `data-ef-*` 与 `lang="zh-CN"`，`<body class="ef ef-contours">`，`#root` 后有 `<script type="module" src="/src/main.tsx">`，不得有内联脚本。

- [ ] **Step 1: 复制资产、建立基座并写失败状态测试**

复制命令：`cp .workbuddy/skills/endfield-ui/assets/endfield.css src/vendor/endfield/`、`cp .workbuddy/skills/endfield-ui/assets/tokens.json src/vendor/endfield/`、`cp .workbuddy/skills/endfield-ui/LICENSE src/vendor/endfield/`、`mkdir -p src/vendor/endfield/contours && cp .workbuddy/skills/endfield-ui/assets/contours/contour-{a,b}.svg src/vendor/endfield/contours/`。`tokens.json` 不得被任何源文件 import；`vendor` 不引入 `fx.js/variant.js/dial.js`。`src/styles/app.css` 顶部按序导入：

```css
@import '@fontsource-variable/saira/standard.css';
@import '@fontsource-variable/noto-sans-sc/wght.css';
@import '../vendor/endfield/endfield.css';
```

`tsconfig.json` 的 `compilerOptions` 必须是完整可编译配置：`{"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","lib":["ES2022","DOM","DOM.Iterable"],"jsx":"react-jsx","strict":true,"noEmit":true,"allowJs":true,"checkJs":false,"esModuleInterop":true,"skipLibCheck":true,"resolveJsonModule":true,"isolatedModules":true,"types":["node"]}`，include `src,shared/*.d.ts,tests/e2e,vite.config.ts,playwright.config.ts,test/fixtures/*.js`（`module:ESNext` 才能让 `moduleResolution:Bundler` 与 `import.meta` 合法，`lib` 提供 Promise/DOM 类型；缺 target/lib/module 时 `tsc --noEmit` 会报 TS5095/缺少全局类型，视为该任务失败）；同时创建 `src/vite-env.d.ts` 写入 `/// <reference types="vite/client" />`，让 `import './styles/app.css'`、字体 CSS 与 `import.meta.env` 在 `tsc --noEmit` 下有类型声明（不把 `vite/client` 塞进全局 types 影响 node 测试）。`vite.config.ts` 使用 `@vitejs/plugin-react`、`server.proxy['/api']={target:'http://127.0.0.1:8788',changeOrigin:true}`、`server.port=5173`、`server.strictPort=true`、`build.outDir='dist'`；`playwright.config.ts` 设 `testDir:'tests/e2e'`、`use:{channel:'msedge',viewport:{width:1440,height:900},trace:'retain-on-failure'}`、`webServer:{command:'node tests/e2e/fixture-server.mjs',url:'http://127.0.0.1:4173/api/health',reuseExistingServer:false}`（Playwright 直接以构建后的 `dist/` 启动静态服务，不经生产服务）。`fixture-server.mjs` 只静态服务 `dist/` 到 `127.0.0.1:4173`（`/` 回 `index.html`，`/assets/*` immutable，`/theme-init.js` no-cache），`/api/health` 返回固定 `{app:'hoso-timetable'}` 供 Playwright 探测；不实现产品 API。`App.tsx` 本任务只渲染 `<main><p role="status">正在载入本周放送</p></main>`，T8 接管。

```js
// server/__tests__/ui-state.test.js
test('点日期清空搜索/类型并退出 followToday；点今天恢复；点已选类型回到全部', () => {
  const base = createUiState(6);
  const s = selectDay(selectGenre(submitQuery(base,'药屋',items),'奇幻',items),3,6);
  assert.deepEqual([s.day,s.followToday,s.query,s.submittedQuery,s.genre], [3,false,'','','全部']);
  assert.equal(selectDay(s,6,6).followToday, true);
});
test('空提交退出搜索但保留合法类型；该类型在当日 0 条则重置全部', () => { /* 用 ready 夹具；type 存在/不存在两断言 */ });
test('搜索模式忽略 day 过滤且保持稳定排序；清空搜索保留 day 与有效 genre', () => { /* deriveScope.searchMode=true；baseScope.length===全周；清除后回按日 */ });
test('applyMidnight：followToday=true 跳到新今天并清搜索/类型；false 只保留 day', () => { /* followToday=false 时 query/genre 不清 */ });
test('applyNewData：同周保留 day/query/genre（类型不存在则全部）；跨周重置为今天且清空', () => { /* followToday=true 同周 day 跟新 today */ });
```

运行：`node --test server/__tests__/ui-state.test.js`；期望失败。此时先写最小 `shared/ui-state.js` 让 Node 可解析但断言失败，或直接留到下一步实现。

- [ ] **Step 2: 实现 `ui-state.js`、类型、API、`useNow` 与基座，跑过测试和构建**

`useNow` 以传入 `offsetMs` 计算并仅维护一个 timer；`src/api.ts` 不设置额外超时、不读 localStorage。主题：T8 起在 `App` 内实现切换（写 `dataset.theme`、`localStorage['hoso-theme']`、同步 meta，按钮只显示目标主题），系统 `matchMedia` 变化仅在无显式存储时跟随。`app.css` 设 `html{scrollbar-gutter:stable}`、`html{scroll-padding-top:76px}`、`@media(max-width:720px){html{scroll-padding-top:68px}}`、`body{margin:0}`、`:target,#schedule-title{scroll-margin-top:76px}`（≤720 为 68px）、全局 `border-radius:0` 纪律与 `box-sizing:border-box`。

运行：`node --test server/__tests__/ui-state.test.js`（期望 PASS）；`npm run typecheck`；`npm run build`（期望生成 `dist/index.html`）。检查 `dist/index.html` 不含内联 `<script>` 内容、含 `/theme-init.js` 外链。提交：

```bash
git add index.html tsconfig.json vite.config.ts playwright.config.ts src public shared tests/e2e/fixture-server.mjs server/__tests__
git commit -m "feat: add frontend foundation, shared UI state and theme bootstrap"
```

---

### Task 8: 命令栏、首屏大字、今日看板与七日轨（含入场编排）

> **开始编码前必须执行：**重新加载 `frontend-design` 并读 `references/zh-CN.md`；重读 `endfield-ui` 的 `SKILL.md`、`variation.md`、`platforms/web.md`、`motion.md`、`components.md`、`patterns.md`。不得改 `src/vendor/endfield/*` 的语义，不新增游戏素材，不引入 Motion。

**Files:**
- Create: `src/components/CommandBar.tsx`, `src/components/Hero.tsx`, `src/components/TodayBoard.tsx`, `src/components/WeekRail.tsx`
- Modify: `src/App.tsx`, `src/styles/app.css`, `src/types.ts`（仅在需要时补展示类型）
- Test: `tests/e2e/t08-shell.spec.ts`

**Interfaces:**
- Consumes: T7 的 `getSchedule`、`useNow`、`ScheduleResponse`、`getWeekInfo`、`getBeijingWeekday`、`getBeijingParts`；T1 `formatClock,formatWeekdayDate,formatShortDate,getBoardProgress,buildNextUpView,formatEpisode,secondsToBeijingSlot`。
- Produces `CommandBar(props:{nowMs:number;theme:'light'|'dark';onToggleTheme():void;refreshing:boolean;doneNonce:number;onOpenRefresh():void})`、`Hero(props:{weekNumber:number;seasonLabelEn:string;weekStartDate:string;weekEndDate:string;seasonTotal:number;weekTotal:number})`、`TodayBoard(props:{nowMs:number;weekDays:WeekDay[];today:WeekDay;items:ScheduleItem[];onOpenDetail(item:ScheduleItem,trigger:HTMLButtonElement):void})`、`WeekRail(props:{weekDays:WeekDay[];dayCounts:number[];selectedDay:Weekday;todayWeekday:Weekday;onSelectDay(day:Weekday):void})`。
- 本任务 `App` 用一次 `getSchedule()` 的 200（其他状态留到 T10）渲染四块；`App` 提供主题切换函数并维护 `liveMessage`，页面只有一个隐藏 `role="status" aria-live="polite"`；`CommandBar` 用 `doneNonce` 变化触发一次 `.ef-done`，600ms 后移除（reduce 下无动画但同样只加一次）。

- [ ] **Step 1: 写失败的 shell E2E**

```ts
// tests/e2e/t08-shell.spec.ts（用 test/fixtures/schedule-fixtures.js 的 ready doc 包成 API 响应并 page.route('**/api/schedule')）
test('[T08-SHELL] 1440 首屏四块、唯一 h1、七个日期按钮与下一部', async ({ page }) => {
  // page.clock.install({time:new Date('2026-12-19T19:00:00+08:00')})；响应 serverNow 同刻
  // 断言 h1 文本为“本周放送”，THIS WEEK aria-hidden，// WEEK 51 / FALL 2026
  // 断言 header 内 [aria-label="页面导航"] 有 2 个锚点；主题按钮 aria-label="切换为深色主题"；更新按钮唯一
  // 断言 看板含“北京时间”“19:00:00”“周六”“06”；下一部按钮 aria-label 以“下一部：”开头且含“距开播约”
  // 断言 七日轨 role=group aria-label="按星期筛选" 内恰 7 个 aria-pressed 按钮，周六 true，其余 false
  // 断言 “12.14—12.20 / 当季开播 122 部 / 本周 81 条更新 / 北京时间 UTC+8” 字段均可见
});
test('[T08-RAIL] 点周三后列选中态与 live 播报更新、今天标记仍在周六', async ({ page }) => { /* 断言“已切换到周三，12 条更新” */ });
test('[T08-BOARD-FALLBACK] 无未来有正在播出、全播完、空周三种看板句，不渲染下一部按钮', async ({ page }) => { /* 三组 route fixture */ });
```

运行：`npm run build && npx playwright test tests/e2e/t08-shell.spec.ts`；期望失败。

- [ ] **Step 2: 实现四块组件与 App 主题/简单取数，跑过 E2E**

硬约束：命令栏两主题都 `#161616` 底、`#ededed` 字，右侧顺序为 `北京时间` 时钟 → 主题按钮 → `更新数据`（`type="button"`，`aria-busy={refreshing}`，禁用时保留可读标签）；`≤900px` 隐藏导航/英文品牌，`≤420px` 时钟只 `HH:mm`、主题按钮显示“深/浅”短字但 `aria-label` 完整；整栏单行不换行。Hero 用真数据：`// WEEK {n} / {seasonLabelEn}`、h1 `本周放送` + 空心 `THIS WEEK`（`aria-hidden`）、导语两行内且 `04:00` 唯一 `.ef-marker`、`a.ef-btn.go` `查看本周放送` 指 `#schedule`、字段行 `aria-label` 说明周/当季/时间。看板：直角白板、顶边粗墨 `// TODAY / 今日`、日期 + 两位星期号（`aria-label="周六，本周第 6 天"`）、北京时间大钟、底部真实 `本周已播 N / M 条` + 24 格 `.ef-progress`（`role="progressbar"` 与真实 `aria-valuenow`/`max`，0 条隐藏进度）、右下 10px 45°斜线硬影 `aria-hidden`；下一部卡是 `button`，`aria-label="下一部：{title}，{周X} {MM.DD} {HH:mm} {第 N 话|集数未定}，距开播约 {ceil(ms/60000)} 分钟"`，倒计时块 `.countdown-block` 实心黄，秒数字 `aria-hidden`；回退句逐字见 §2.5，不渲染按钮。`aria-live` 文案切日与状态种类翻转由 `App` 更新（状态翻转最多一次，不每秒改）。七日轨：标题、7 个 `button[aria-pressed]` 在 `role="group"`，`aria-label="{周一} {MM.DD}，{N} 条更新{，今天}"`，内部 `aria-hidden`；柱高 `clip-path` 右下 10px 切角，`--bar` 用 `max(count/max*100%, count>0?8%:0)`，选中列墨底反白，今日未选中 `box-shadow: inset 0 3px 0 var(--ef-trace)`；≤720 仅中文单字/日期/柱/数字（3 位数字 11px），列宽 ≥44、高 ≥88，不换行；切换日不调用 `scrollIntoView`。

CSS 只扩展 `app.css` 并复用 `--ef-*`：`hoso-*` 关键帧仅用于首次入场（三色条扫 600ms、h1 两行 620ms 机械曲线、看板/字段/轨道 `ef-in-power`/自有类 520ms 错开 100ms 共 3 组、总结束 ≤1000ms），只在首次 ready 挂载时播放；所有过渡/动画包在 `@media (prefers-reduced-motion: no-preference)`，reduce 下无动画、无过渡、直接终态；`rounded`/柔和阴影/渐变一律 0。不得使用 `·`；英文标签 `lang="en"`，中文原名按实际日文 `lang="ja"`。`TodayBoard` 同一时刻调用 `buildNextUpView`，与 T9 侧栏共享同一结果来源。

运行：`npm run build && npx playwright test tests/e2e/t08-shell.spec.ts`；期望 PASS。提交：

```bash
git add src/App.tsx src/components src/styles/app.css tests/e2e/t08-shell.spec.ts
git commit -m "feat: add command bar, hero, today board and week rail"
```

---

### Task 9: 放送列表、搜索/IME、类型筛选、侧栏与页脚

> **开始编码前必须执行：**同 Task 7 的完整前置阅读（`frontend-design` + `zh-CN.md`；`endfield-ui` 的六个参考文件），不得凭记忆写样式。

**Files:**
- Create: `src/components/Cover.tsx`, `src/components/ScheduleRow.tsx`, `src/components/SearchBox.tsx`, `src/components/GenreFilter.tsx`, `src/components/ScheduleSection.tsx`, `src/components/NextUpPanel.tsx`, `src/components/DataPanel.tsx`, `src/components/Sidebar.tsx`, `src/components/Footer.tsx`, `src/hooks/useMediaQuery.ts`
- Modify: `src/App.tsx`, `src/styles/app.css`, `src/lib/search.ts`, `src/lib/airing.ts`, `src/types.ts`
- Test: `tests/e2e/t09-list.spec.ts`

**Interfaces:**
- Consumes: T7 `deriveScope/selectDay/selectGenre/clearSearch/toggleExpanded`、`useMediaQuery`、`countGenres`；T8 的 `liveMessage` 与布局；T1/T8 的 `getAiringStatus/buildNextUpView/formatGenreList/formatWeekdayDate/formatShortDate/formatScore`。
- Produces `Cover({cover:string|null,title:string,width:44|'detail',height:62|'detail',decorative:boolean})`（`<img width height loading="lazy" decoding="async" alt={decorative?'':`《${title}》封面`}>`；`onError` 或空值显示斜线纹占位，`role={decorative?undefined:'img'}`、`aria-label="暂无封面"`）。列表首条可见行 `fetchpriority="high"` 由 `ScheduleRow` 的 `priority` 属性控制。
- Produces `SearchBox({value,onInput(raw),onSubmit(raw),onClear()})`：原生 `input[type=search]`，`inputMode="search"`、`autoComplete="off"`、`spellCheck={false}`、`placeholder` 与 `aria-label` 均为“搜索番名、原名或别名”，字号 ≥16；`compositionstart` 置组合标志，组合期间只 `onInput` 不提交；`compositionend` 或普通输入清 150ms 去抖后 `onSubmit`；清空（`trim===''`）立即 `onSubmit('')` 并取消 timer；`清除` 44px 文字按钮仅在非空显示，点击内部清空并 `input.focus()`。
- Produces `GenreFilter({items,baseScope,selected,expanded,onSelect,onToggleExpanded})`：候选顺序来自 `countGenres(items)` 全周频次；`全部` 永远第一且计数 `baseScope.length`；其余 chip 计数是 `baseScope` 内该类型条数（不叠当前类型）；`useMediaQuery('(max-width: 720px)')` 决定直接档 `5`（否则 `7`）；收起时若选中项不在前 N，则在“全部”后保留该项并置顶，其余恢复前 N 项（排除已置顶项），`更多 +N` 的 N 是未显示候选数，展开后列出全部且按钮文字“收起”；未选中且计数 0 的 chip `disabled`、降不透明度但占位，选中 chip 始终 enabled，重复点击已选调用 `onSelect('全部')`；`aria-label="{label}，{count} 条"`，`aria-pressed`。
- Produces `ScheduleRow({item,nowMs,priority,onOpen(item,trigger)})`：`li>button.sched-row`，`aria-labelledby="{titleId} {metaId}"`、`aria-describedby="{coarseStatusId}"`；`coarseStatusId` 文本只能是“将于 HH:mm 播出/即将开始/正在播出/已播出”（不含秒），秒级倒计时节点 `aria-hidden`；`time.dateTime` 为真实 ISO；封面 `decorative=true`；显示北京时间 `HH:mm`、话数、中文标题（`title` 属性给全文）、原名（与 `title` 不同才显示，标 `lang`）、星期/短日期（搜索模式必显，按日模式也显）、最多 3 个类型、评分、右侧 §2.4 状态；搜索/筛选/切日后的新行加 `.ef-in-come` 与 `--i=min(index,8)`，无每秒重播；行内不嵌套任何按钮/链接。
- Produces `ScheduleSection(props:{items:ScheduleItem[];displayed:ScheduleItem[];baseScope:ScheduleItem[];weekDays:WeekDay[];day:Weekday;todayWeekday:Weekday;nowMs:number;query:string;submittedQuery:string;genre:string;expanded:boolean;searchMode:boolean;onQueryInput(raw:string):void;onQuerySubmit(raw:string):void;onClearSearch():void;onSelectGenre(label:string):void;onToggleExpanded():void;onOpenDetail(item:ScheduleItem,trigger:HTMLButtonElement):void})`；有结果时表头 `时间 / 话数 | 作品 | 状态` 与 `<ul class="sched-list">` 同时存在，`displayed.length===0` 时两者同时隐藏（空态由 T10 提供）。`NextUpPanel({items,nowMs,boardShowsNext,onOpenDetail})` 与 `DataPanel({lastSuccessAt,nextRefreshAt})` 由 `Sidebar` 组合并带 `aside aria-label="侧栏"`；`Footer` 三列来源/署名/运行说明与免责声明逐字按 §5.4，外链 `target="_blank" rel="noopener noreferrer"`。
- App 接入状态：`createUiState(todayWeekday)`，动作后更新 `liveMessage` 摘要（切日“已切换到{周X}，N 条更新”；搜索“搜索「词」，全周共 N 条结果”；清空/类型筛选/合并清除同义完整句），不把每秒变化写入。

- [ ] **Step 1: 写失败的列表/搜索/筛选/侧栏 E2E**

```ts
// tests/e2e/t09-list.spec.ts
test('[T09-LIST] 今日行完整字段、长标题、无封面/无评分与行 aria 名称不含秒', async ({ page }) => {
  // 断言至少 12 行；每行可访问名含 时间/话数/中文标题，不含 “距开播” 的秒数；aria-describedby 目标是粗状态句
  // 长标题 computed overflow-wrap 为 anywhere/break-word 且行高固定；无封面行有 [aria-label="暂无封面"] 或不裂图
});
test('[T09-IME] 组合输入期间不筛选，compositionend 150ms 后出全周结果且每行有星期', async ({ page }) => {
  // 用 page.evaluate 或 keyboard 触发 compositionstart/input/compositionend；期间列表计数不变，≤300ms 后标题“搜索结果”
});
test('[T09-GENRE] 固定全周候选、更多/收起、选中项置顶、0 计数禁用、再次点击取消', async ({ page }) => {
  // 选中“机甲”后展开再收起：selected 仍可见并紧随“全部”；“奇幻，0 条”disabled；“全部”aria-pressed 恢复
});
test('[T09-SIDEBAR] 接下来播出最多 5 项且只有一处实心黄倒计时，更新记录无刷新按钮', async ({ page }) => {
  // 侧栏含“待播 N 条”真实总数；主按钮在 header 唯一；DataPanel 显示上次/下次/04:00/时区/来源
});
```

运行：`npm run build && npx playwright test tests/e2e/t09-list.spec.ts`；期望失败。

- [ ] **Step 2: 实现列表区、搜索、类型、侧栏与页脚样式，跑过 E2E**

版式：`main` 下结果区两栏 `minmax(0,1fr) 21rem`，gap `clamp(2rem,4vw,4rem)`；`901–1100px` 侧栏 `18rem`；`≤900px` 单列、侧栏在所有列表之后，`721–900px` 侧栏两块并排两列；`#data` 不重复 KPI、不放刷新按钮。桌面行四列 `5.5rem 2.75rem minmax(0,1fr) auto`，`grid-template-areas:"time cover body side"`，最小高 84px，行按钮铺满；`≤720px` 两行网格 `3.4rem 2.35rem minmax(0,1fr)`，区域 `"time cover body" "time side side"`，封面 36×50。行 hover/focus-visible/active：左 4px `--ef-trace` 竖条 `scaleY(0→1)`，内层右移 6px，200/250ms `--ef-snap`；按下 `translateY(1px)`；外轮廓内缩不被裁切。搜索框 ≤720 移到副说明下方占满；类型 chip 桌面高 36、触控/≤720 高 44、gap 6/8px、可换行；chips 选中使用黄底墨字且不用于七日轨选中。侧栏 `#next` sticky top 84px 仅 >900px；下一部卡可点、白板右下切角，若 `boardShowsNext` 则 `.is-ink-countdown`：卡为墨底纸字、数字块墨底黄线，不出现第二个实心黄大块；后续行 1px 细线、hover 左 trace + 右移 4px；无未来时列正在播出（≤2）或回退句。页脚在 `footer`，顶部 1px 墨线，三列（≤720 单列），含 AniList 与 bangumi-data（CC BY 4.0）链接、字体 OFL、`每天 04:00（北京时间）自动刷新 / 数据保存在本机` 与免责声明。图注/频道/空态底只能用小面积斜线纹，不新增渐变/圆角/投影。实现后在 `App` 用 `deriveScope` 驱动区域，搜索/类型切换只重排同一行结构，不改变行高。

运行：`npm run build && npx playwright test tests/e2e/t09-list.spec.ts`；期望 PASS。提交：

```bash
git add src/App.tsx src/components src/hooks/useMediaQuery.ts src/lib src/styles/app.css tests/e2e/t09-list.spec.ts
git commit -m "feat: add schedule rows, search, genre filter, sidebar and footer"
```

---

### Task 10: 详情/更新弹窗、全量 UI 状态机、跨午夜/跨周轮询与无障碍闭环

> **开始编码前必须执行：**同 Task 7 的完整前置阅读（`frontend-design` + `zh-CN.md`；`endfield-ui` 的六个参考文件）；弹窗进出只按 `motion.md` 与 `components.md` 的组合规则，不引入 `fx.js`。

**Files:**
- Create: `src/hooks/useScheduleController.ts`, `src/components/Notice.tsx`, `src/components/EmptyState.tsx`, `src/components/Skeleton.tsx`, `src/components/DetailDialog.tsx`, `src/components/RefreshDialog.tsx`, `src/components/ErrorBoundary.tsx`
- Modify: `src/App.tsx`, `src/main.tsx`, `src/styles/app.css`, `shared/ui-state.js`, `shared/ui-state.d.ts`
- Test: `server/__tests__/ui-state.test.js`（追加），`tests/e2e/t10-dialogs.spec.ts`

**Interfaces:**
- Consumes: T7 `getSchedule/postRefresh/ApiError/useNow`；T8–T9 全部区块；T1 `getWeekStartDate/getBeijingWeekday/getBeijingParts(nowMs).date/formatBeijingDateTime/buildDetailLinks`；T2 数据字段；T6 响应合同。
- Produces `shared/ui-state.js` 追加：`getEmptyState({items,baseScope,displayed,day,todayWeekday,searchMode,submittedQuery,genre,next})`→`{key:'empty-week'|'today-empty-next'|'today-empty-airing'|'today-empty-all-aired'|'day-empty-today'|'day-empty-next'|'day-empty-filtered'|'search-empty'|'genre-empty'|'search-genre-empty',message:string,detail?:string,actions:{label:string,type:'goto-next-day'|'goto-today'|'clear-genre'|'clear-search'|'clear-search-and-genre'}[]}|null`；`getGlobalNotice({meta,refreshing,modalOpen,rollover})`→`GlobalNotice|null`（输入 `meta` 为含运行期 `lastError` 的有效 meta，`rollover={waiting,timedOut}`）。空态文案逐字按 §5.6：合法空周永远是最高优先（即使选中日不是今天），随后今日为空、其他日为空、搜索无结果、类型无结果、搜索+类型无结果；`today-empty-next.detail` 为 `下一部在{周X} {MM.DD} {HH:mm}：《{title}》。`，按钮 `查看{周X}放送`；类型空态用 `{周X}没有「{类型}」类型的更新。`；合并空态仅一个 `清除搜索与筛选` 按钮（一次清两层）。全局提示优先级：3=`isStale && lastError`（`缓存还属于上一周，且自动更新失败：{message}。你看到的是 {YYYY.MM.DD HH:mm} 的数据。`），4=`isStale && !lastError`（等待/刷新中“缓存还属于上一周，正在载入本周数据…”，超时“缓存还属于上一周，等待新数据超时，可点击更新数据。”，否则 `refreshing===false` 为“缓存还属于上一周，可点击更新数据。”），5=`!isStale && lastError`（`每天 04:00 的自动更新失败：{message}。正在使用 {YYYY.MM.DD HH:mm} 的数据。`），6=`refreshing && !modalOpen`（`正在更新数据，当前显示的是上次缓存。`）；只返回最高优先级一条。级别 3/5 `flag:'失败'`，4/6 `flag:'注意'`。
- Produces `src/hooks/useScheduleController.ts`：唯一数据/弹窗控制器 `useScheduleController()` 返回 `{phase:'loading'|'skeleton'|'preparing'|'failed'|'ready', loadError:UiError|null, data:ScheduleResponse|null, nowMs:number, ui:UiState, scope:{searchMode,baseScope,displayed}, empty:EmptyStateDescriptor|null, notice:GlobalNotice|null, effectiveMeta:ScheduleMeta|null, rollover:{waiting,timedOut,expectedWeekStartDate:string|null}, cooldownSec:number, toast:{id:number,text:string}|null, doneNonce:number, refreshOpen:boolean, refresh:{state:'idle'|'working'|'success'|'error',result:ScheduleResponse|null,error:UiError|null}, detail:{item:ScheduleItem,trigger:HTMLButtonElement|null}|null, actions:{selectDay,queryInput,submitQuery,clearSearch,selectGenre,toggleExpanded,clearSearchAndGenre,handleEmptyAction,openDetail,closeDetail,openRefresh,closeRefresh,startRefresh(token?),retryRefresh()}}`。
- 控制器规则：`phase==='ready'` 时 `App` 最外层根节点写 `data-ready="true"`（其他 phase 不写），供 E2E 等待；首屏 GET 发出后 >200ms 且未完成才置 `skeleton`；`202` 转 `preparing`，每 2s GET（仅页面可见；`visibilitychange` 隐藏暂停、回前台立即一次）；`503`/网络错转 `failed`（错误面板 + 上次 `attemptedAt`）；`200` 后 `offsetMs = Date.parse(serverNow) - Date.now()` 并置 `ready`、初始化 UI。每次 200 重算偏移。`nowMs=useNow(offsetMs)`。跨午夜且 `nowMs < Date.parse(data.meta.weekEnd)`：北京日期变化时调用 `applyMidnight`。进入/超过 `weekEnd`：若 `getWeekStartDate(nowMs) !== data.meta.weekStartDate` 进入 `rollover.waiting`，`expectedWeekStartDate=getWeekStartDate(nowMs)`，每 2s GET（可见性规则同上）；**仅当 200 且 `body.meta.weekStartDate===expected` 才替换 data/offset、按跨周 `applyNewData` 重置 `day=今天/followToday=true/清空 query/genre` 并退出等待**；200 旧周（即使 `isStale=true`）与 202 一律忽略并继续；503/网络错立即停止轮询并置 `timedOut=true`，旧响应满 15s 仍不匹配也停止并置 `timedOut=true`。等待期间不改标题、日期、列表，不把旧行套进新周；手动更新成功且新周匹配 `expected` 时退出等待。关闭弹窗不取消请求。`startRefresh`：置 working，调 `postRefresh`；成功替换 data、清 localLastError、更新 offset、按新周/同周规则 `applyNewData`、设置 `cooldownUntil=Date.now()+10000`、`doneNonce++`、toast `数据已更新：本周 {weekTotal} 条更新。`（2s 后清除，reduce 也一样显示 2s）、滚动/标题不强制滚动；若弹窗仍开则 `refresh.state='success'`。失败：保留旧 data，置本地 `lastError={code,message}` 与 `attemptedAt`，`refresh.state='error'`；429 以 `retryAfterSec` 重置冷却；弹窗关闭时失败只留在全局提示并清 session。`openRefresh`：若 working 仅重开；否则重置 session；读冷却，>0 且 `!authRequired` 显示冷却并设 `autoStart=true`，冷却到 0 自动 `startRefresh()` 一次；冷却 0 且 `!authRequired` 立即 `startRefresh()`；`authRequired` 只展示口令表单，不自动提交。`closeRefresh` 只清 `refreshOpen`/口令；`refresh` 完成时若已关闭且成功/失败则 session 归 idle（toast/notice 保留）。`detail` 持有触发按钮引用；弹窗退出动画后回焦该按钮，若已断开则聚焦 `#schedule-title`（`tabIndex=-1`）。
- `DetailDialog({item,weekDays,nowMs,onRequestClose})`、`RefreshDialog({open,authRequired,cooldownSec,state,result,error,lastSuccessAt,nextRefreshAt,onStart(token),onRetry,onClose})` 为原生 `<dialog>`；token 仅存 `RefreshDialog` 的 `useState`，关闭/卸载即丢，不写 storage、不进 URL/日志。

- [ ] **Step 1: 追加失败的空态/提示优先级/轮询规则单测**

```js
// server/__tests__/ui-state.test.js（追加）
test('六类空态优先顺序与合并动作', () => {
  // empty-week 即使 day!==today 也最高；today 0 条+周三有下一部 → today-empty-next 且按钮“查看周三放送”
  // 搜索无结果只有“清除搜索”；类型无结果只有“清除类型筛选”；搜索+类型只有“清除搜索与筛选”（一次调用 clearSearchAndGenre）
});
test('全局提示只显示最高优先级 3/4/5/6 且 stale 文案三分支', () => {
  // isStale+lastError → priority 3，不叠加 5；等待/非刷新/超时 三句优先级 4；同周失败 → 5；working+modalOpen=false → 6
});
```

运行：`node --test server/__tests__/ui-state.test.js`；期望新断言失败。

- [ ] **Step 2: 写失败的弹窗/状态/跨周 E2E**

```ts
// tests/e2e/t10-dialogs.spec.ts
test('[T10-DETAIL] 详情字段回退、外链安全属性、焦点锁在模态内且关闭回原行', async ({ page }) => { /* Enter 打开；检查“暂无简介。”“暂无评分”“暂无封面”“未标注/全话数未定”；Tab 循环；Esc 后焦点回触发行 */ });
test('[T10-REFRESH-OK] 更新成功替换数据、toast 真实条数、命令栏完成态一次、黄旗消失', async ({ page }) => { /* 延迟 300ms 返回新周/同周 doc；检查成功摘要与 cooldown 后“完成” */ });
test('[T10-REFRESH-FAIL] 502 显示黄旗/保留旧 81 条/可重试；关闭后后台继续并完成', async ({ page }) => { /* 工作态关闭后成功仍 toast + 主数据更新；工作态进度 aria-valuetext="进度未知" */ });
test('[T10-INIT] 无缓存 202→202→200；503 错误面板“数据暂时没有到达”+重试更新/重新载入', async ({ page }) => { /* 200ms 内不闪骨架；preparing 文案与 2s 轮询 */ });
test('[T10-ROLLOVER] 周一 00:00 后旧周 200 不改列表，匹配新周后重置今天；超时保留旧列表并出黄旗', async ({ page }) => { /* page.clock 推 2s 轮询；15s 定时器；不把旧 items 套新周 */ });
test('[T10-RM] prefers-reduced-motion 下未知进度静态 24 格（前 6 格黄）+“正在更新（进度未知）”，无循环动画', async ({ page }) => { /* emulateMedia reducedMotion:'reduce'；document.getAnimations() 无运行中的无限动画；role=progressbar aria-valuetext 仍有值 */ });
```

运行：`npm run build && npx playwright test tests/e2e/t10-dialogs.spec.ts`；期望失败。

- [ ] **Step 3: 实现 `getEmptyState/getGlobalNotice`、控制器与弹窗，跑过测试**

样式/语义：`DetailDialog` 外壳 `.ef-dialog.detail-dialog` 内 `.ef-panel.cut-br`，`max-height:90dvh`、外壳 `overflow:hidden`，头部关闭按钮固定不滚走、44×44、`aria-label="关闭详情"`；内部 `.detail-scroll` 滚动。断点：`≥720px` 宽 `min(46rem,100vw-2rem)`，列 `11rem minmax(0,1fr)`，gap 1.5rem；`641–719px` 宽 `100vw-2rem`、列 `8.5rem minmax(0,1fr)`、gap 1rem、标题 1.4rem；`≤640px` 宽 `100vw-1.5rem` 单列，顶部 `6.5rem + minmax(0,1fr)` 封面/标题/元信息/状态，随后字段/简介/动作；面板底部 `padding-bottom:calc(1.6rem*var(--ef-cut-k)+1rem)`，最后按钮右缩进等量切角留白。头部 `// ANIME FILE / #{mediaId}`、三色条仅在详情标题下、字段和空态逐字按 §5.4（`全 12 话`/`全话数未定`、`24 分钟`/`未标注`、`未标注`、`暂无简介。`）；外链 `target="_blank" rel="noopener noreferrer"`，`Bangumi 搜索` 用 `buildDetailLinks`；关闭/遮罩/Esc 关闭；点击遮罩仅 `event.target===dialog`；关闭动画 `hoso-dialog-power` 280ms `--ef-mech`、遮罩 200ms；关闭 `hoso-dialog-shut` 180ms `--ef-mech`、遮罩 160ms，动画结束再 `dialog.close()` 并回焦；reduce 立即关闭。打开弹窗锁 `document.body.style.overflow='hidden'`，关闭恢复。

`RefreshDialog` 宽 `min(34rem,100vw-2rem)`，`// DATA REFRESH / 数据更新`，工作态也允许关闭；内容含来源说明、上次成功、下次 04:00；工作态 `.ef-progress.is-unknown` 24 格（`role="progressbar" aria-valuetext="进度未知" aria-label="正在更新数据"`）+ `正在拉取当季排期与本周放送…` + 按钮“更新中”`aria-busy`+disabled；reduce 下 24 格静态前 6 格黄，额外可见文案“正在更新（进度未知）”；错误面板 `Notice data-flag="失败"` + 原因 + 上次成功时间 + `重试`/`关闭`，冷却中重试禁用并显示剩余秒；成功摘要为 `当季开播 {seasonTotal} 部 / 本周 {weekTotal} 条更新` + 来源模式 + `完成`；口令表单 `type=password autocomplete=current-password`、label“管理口令”，401 提示 `管理口令不正确。` 并允许改口令。`Notice` 统一 `.ef-notice`（`role="alert"` 仅级别 3/5 或首载失败出现时一次；不抖动、无红），空态 `.hoso-empty` 细线框 + 斜线纹底 + 纸色文字块 + 一个主按钮（合法空周无按钮、只说明可点右上角更新数据），出现时 `ef-in-wipe`。骨架 200ms 后才显示：命令栏正常，Hero/看板/轨/列表固定尺寸 `--ef-chip` 灰块、无扫光、`role="status"` 文案“正在载入本周放送”；reduce 下静态。页面级错误页文案“页面暂时无法显示。”+`重新载入`按钮，由 `ErrorBoundary` 包裹 `App`；`main.tsx` 不渲染堆栈。所有异步按钮 `aria-busy`，图标/装饰 `aria-hidden`；`Message` 不出现 `·`。App 全局锚点、跳过链接“跳到本周放送”链接至 `#schedule-title` 并在 focus 时可见，点击后聚焦带 `tabIndex=-1` 的 `#schedule-title`；标题层级与 Tab 顺序按 §5.8。`refresh.doneNonce` 传命令栏，完成后按钮加 `.ef-done` 600ms 仅一次。

运行：`node --test server/__tests__/ui-state.test.js`；`npm run build && npx playwright test tests/e2e/t10-dialogs.spec.ts`；期望 PASS。

- [ ] **Step 4: 提交**

```bash
git add src/App.tsx src/main.tsx src/hooks/useScheduleController.ts src/components src/styles/app.css shared/ui-state.js shared/ui-state.d.ts tests/e2e/t10-dialogs.spec.ts server/__tests__/ui-state.test.js
git commit -m "feat: add detail and refresh dialogs with full UI state machine"
```

---

### Task 11: E2E 验收套件 P1–P18、视觉/响应式/对比度/减少动效检查

**Files:**
- Modify: `test/fixtures/schedule-fixtures.js`, `tests/e2e/helpers.ts`, `playwright.config.ts`
- Create: `tests/e2e/core.spec.ts`, `tests/e2e/time.spec.ts`, `tests/e2e/refresh.spec.ts`, `tests/e2e/a11y.spec.ts`, `tests/e2e/visual.spec.ts`
- Test: 上述五个 spec（全部离线；`page.route` 拦截 `/api/*`；不访问真实网络）。

**Interfaces:**
- Consumes: T2/T10 的夹具与全部产品 UI；T7 `fixture-server.mjs` 与 Playwright 配置。
- Produces `test/fixtures/schedule-fixtures.js` 追加 `makeRuntimeBody(doc,{nowIso,isStale=false,lastError=null,refreshing=false,manualCooldownSec=0,manualRefreshAvailableAt=null,authRequired=false,lastAttemptAt=null,lastOk=true})`；`makeScheduleDoc({name})` 固定支持 `ready`（81 条、今日 12 条、含长标题/无封面/无评分/无简介/别名中文·原名·别名三类可命中）、`empty-today`（今天 0、下一部周三）、`multi-edge`（同作品两场、`duration:null`、`episode:null`、`episode:0`）、`empty-week`、`stale`（旧周 12.14）、`new-week`（12.21 起）。所有返回都经 `transformSchedule` 生成并通过 schema+不变量。
- Produces `tests/e2e/helpers.ts`：`mockSchedule(page, resolverOrBody)`、`mockRefresh(page, handler)`、`gotoReady(page, fixtureName, nowIso)`（安装 clock、等待 ready 标志 `[data-ready="true"]`、收集 LCP 与 console error）、`installLcpObserver(page)`、`expectNoHorizontalOverflow(page)`、`openDetailByKeyboard`。`fixture-server.mjs` 保持静态 only。

- [ ] **Step 1: 写完整 P1–P18（当前预期若干失败）并逐条跑**

按以下文件组织，测试名必须以 `[P#]` 开头，步骤与断言逐条如下（使用设备时钟 `page.clock.install` + 响应 `serverNow`；截图为 `test-results/screenshots/`）：

| 文件 / 测试名 | 操作 | 必断言 |
| --- | --- | --- |
| `core.spec.ts [P1] 首屏预算与完整首行` | 1440×900、周六 19:00、ready | `PerformanceObserver` 收到 LCP `≤1500ms`；不滚动时 h1、看板、七日轨、首条完整行（`box.y+box.height<=900` 且行顶 ≤840）可见；`scrollWidth===innerWidth`；CLS `<=0.05`；h1 只有 1 个 |
| `core.spec.ts [P2] 七日轨切周三` | 点周三 | 仅周三 `aria-pressed=true`；h2“周三更新”；可见每行元信息含“周三”；周六仍“今日”；隐藏 `role=status` 文本“已切换到周三，12 条更新”；页面滚动位置未跳 |
| `core.spec.ts [P3] 中文 IME 搜索` | 通过原生 setter + `compositionstart`/`input(isComposing)`/`compositionend` 输入“药屋” | 组合期间行数/标题不变；结束后 `≤300ms` 标题“搜索结果”，每行带星期标签，命中中文/原名/别名各至少 1 条，顺序与 `filterSearch` 一致 |
| `core.spec.ts [P4] 搜索+类型一次清除两层` | 搜索有结果后选“奇幻”，再点类型空态唯一按钮“清除搜索与筛选”（另用清除按钮路径测无类型空态） | 一次操作后回按日模式、`genre='全部'`、`day` 不变、`aria-pressed` 状态正确；live 摘要含“已清除搜索与筛选” |
| `time.spec.ts [P5] 今日 0 条与下一部跳转` | `empty-today` 打开 | “今天没有新一集播出。”+“下一部在周三 12.16 19:30：《…》。”+“查看周三放送”；点击后切周三并出现行；看板/侧栏仍显示同一部倒计时 |
| `time.spec.ts [P6] 多场次、无 duration、空话数` | `multi-edge` 切到对应日，推进时钟至 `start+30min-1` 与 `start+30min` | 同作品两条不同 `airingId` 均出现；`duration:null` 在 30 分钟整从“正在播出”变“已播出”；`episode:null` 行显示“集数未定”，`episode:0` 显示“第 0 话” |
| `time.spec.ts [P7] 跨午夜跟随今天` | clock 周六 `23:59:30`，先输入搜索并选类型，再 `runFor(40000)` | 今日标记与 `day` 到周日；`query/submittedQuery/genre` 清空；列表按周日更新；若周日 0 条显示对应空态；live 只报一次摘要 |
| `time.spec.ts [P8] 跨周旧 200 等待/新周/超时/失败` | 周日 `23:59:50` 打开，推进到周一 `00:00:05`；路由序列：(a) 旧周 200(isStale) ×2 → 新周 200；(b) 一直旧周 200；(c) 503 或网络 aborted | (a) 旧 200 不改标题/日期/行，黄旗“缓存还属于上一周，正在载入本周数据…”，约每 2s GET，新周后重置今天/退出；(b) 15s 后停轮询，黄旗“缓存还属于上一周，等待新数据超时，可点击更新数据。”，继续 `runFor(5000)` 无新 GET；(c) 旧列表保留、立即停轮询、按 `lastError` 有无显示优先级 3 合并句或优先级 4；“可见时”才轮询（隐藏时暂停、可见立即补一次） |
| `refresh.spec.ts [P9] 手动失败保留旧数据` | `POST /api/refresh` 延迟 2s 后 502；点唯一“更新数据” | 弹窗先工作态：按钮 `aria-busy=true` disabled、不确定进度条 `aria-valuetext="进度未知"`、无假百分比；2s 后弹窗黄旗 `data-flag="失败"`+原因+`重试/关闭`；主列表仍 81 条；关闭后顶部黄旗可见；全页无红色系元素（计算色不含红主导）；命令栏按钮恢复 |
| `refresh.spec.ts [P10] 手动成功与完成态` | POST 返回新数据（延迟 400ms） | 弹窗成功摘要含真实 `seasonTotal/weekTotal` 与来源模式；主数据替换、黄旗消失；toast 精确“数据已更新：本周 {weekTotal} 条更新。”2s 后消失；命令栏 `.ef-done` 只出现一次；成功后按钮进入 10s 冷却，期间再次打开显示剩余秒、到 0（无口令）自动发一次 |
| `refresh.spec.ts [P11] 首次准备/失败` | 无缓存：GET 202 ×2 后 200；另测 202 后 503 | 200ms 前无骨架，>200ms 才出现固定灰块且无扫光；准备面板含“正在准备第一份数据”、不确定进度条、2s 轮询；200 硬切内容；503 面板“数据暂时没有到达”+原因+上次尝试时间+`重试更新`/`重新载入`，不空白，重试冷却禁用倒计时 |
| `refresh.spec.ts [P12] 过期+错误只一条黄旗` | `isStale=true,lastError=非空` | 只出现优先级 3 合并句；不存在第二条优先级 5 或 4；旧列表可浏览；命令栏更新按钮可用；无红色 |
| `a11y.spec.ts [P13] 详情弹窗键盘与回退` | 键盘 Enter 打开长/空字段条目；Tab/Shift+Tab；Esc；再用点遮罩关一次 | `dialog[open]` 为模态；焦点先入弹窗并 Tab 循环不逃逸；无封面 `role=img aria-label="暂无封面"`；空字段逐字“暂无评分/全话数未定/未标注/暂无简介。”；外链 `href` 只 http/https 且 `target=_blank rel="noopener noreferrer"`；关闭动画后焦点回原触发按钮 |
| `a11y.spec.ts [P14] 双主题与对比度` | 新 context 系统深色首次访问；切浅色再切深色刷新；另测系统浅色 | 首屏 `data-theme` 在内容绘制前正确（读 theme-init 后初值），无闪白；切换写 `localStorage['hoso-theme']` 与 meta theme-color；浅/深分别取 computed 色对（ink/ink-2/panel/paper/chip/命令栏/黄底墨字/选中列反白）算 WCAG 比值全部 ≥ §5.9 表；主题按钮 `aria-label` 指向目标主题；切换后无扩散动画（≤150ms 颜色或瞬时） |
| `visual.spec.ts [P15] 三档响应式与弹窗边界` | 375×812、768×1024、1440×900 跑主要状态；详情/更新另测 640/641/719/720 | 每档 `scrollWidth===innerWidth`；命令栏单行不重叠；375 七日轨 7 列每列 ≥44×88、命令栏四项可见、触控 chips 高 ≥44、输入字号 ≥16、长标题不撑宽；721–900 行仍桌面四列、侧栏非 sticky（单列在列表后）、chips 可换行；≥901 侧栏 sticky；详情 641–719 两列不溢出、≤640 单列、720 标准双列，三档内部可滚且关闭按钮始终在面板内可见；保存 `{width}-{theme}.png` 截图供人工目检 |
| `a11y.spec.ts [P16] 减少动态效果` | context `reducedMotion:'reduce'`，依次打开、刷新、切日、切主题 | `document.getAnimations()` 无运行中循环/过渡；不确定进度 24 格静态且前 6 格黄、可见文案“正在更新（进度未知）”；无骨架扫光；toast 无过渡但显示 2s 后移除；弹窗立即开/关；内容、状态、倒计时仍更新 |
| `a11y.spec.ts [P17] 焦点/语义/键盘全程` | 全键盘 Tab 走完、跳过链接、开两弹窗 | 跳过链接首个可聚焦且 focus 可见；无不可见焦点；无 `button button`/`a button` 嵌套；`h1` 唯一、`main/section/aside/footer` 地标与 `aria-labelledby` 有效；可访问名不含每秒变化秒数；`role=status` 不每秒改；无 `·` 文本；切换日/搜索后 live 摘要；两弹窗关闭回原位；跳过链接后 `#schedule-title` 获焦；所有 `<time>` 有 `dateTime` |
| `a11y.spec.ts [P18] 类型筛选稳定态` | 选“机甲”后输入关键词使其计数 0；点“更多”展开再“收起” | 选中 chip 不消失且 `aria-pressed=true`、仍可点击取消；其他高亮不漂移；选中项来自展开区时收起仍置顶紧随“全部”；可见结果与 chip `aria-label` 计数一致；“更多 +N”数字随可见候选变化 |

视觉审计 `visual.spec.ts [VISUAL] 颜色/形状预算`：从 computed style 断言全站 `border-radius:0px`、无 `text-shadow`；正文/看板/列表容器/空态框不得有装饰性投影——仅允许无模糊的 `inset` 硬边条（如 `inset 0 3px 0`、`inset 4px 0 0`、宽度 ≤4px 的 trace/选中线）与独立元素上的斜线纹硬影（该元素背景为 `repeating-linear-gradient`，自身无 `box-shadow`）；禁止 blur>0 或非 inset 的 `box-shadow`。背景图只允许 `none`、等高线遮罩、`repeating-linear-gradient` 斜线纹，以及 kit 规定的切角 `linear-gradient(-45deg|45deg|135deg|-135deg, transparent …, var(--ef-panel)/var(--ef-ink)/var(--ef-signal) …)`（仅用于 `.ef-btn/.ef-chip/.ef-tag/.ef-state/.ef-panel.cut-*/.ef-seal/.ef-tri` 等切角/选中/徽章类，不得成为大面积装饰渐变）；明确禁止 `radial-gradient` 与 2 色以上装饰性渐变背景。1440 首屏实心黄大块（面积 `≥3000px²` 且背景 `rgb(255,250,0)`）恰 1 个（下一部倒计时块），其余黄只用于 §5.2 白名单的小元素；`body.innerText` 不含 `·`；字体 computed `font-family` 含 Saira 与 Noto Sans SC。对比度辅助函数 `contrast(fg,bg)` 与取有效背景色工具放 `helpers.ts`，不引入 axe。

运行（先确认新加的 P 项失败或暴露缺口）：`npm run build && npx playwright test`；期望已实现部分 PASS、未覆盖缺口暴露为 FAIL；逐条修复时不得改弱断言或放宽预算。

- [ ] **Step 2: 修到 P1–P18 全绿并保存截图**

只允许修产品实现/夹具/测试选择器；预算、文案、状态优先级不得为过测而改。运行 `npm run build && npx playwright test`，期望全部 PASS。人工查看 `test-results/screenshots/` 的 6 张主截图与弹窗边界截图，记录偏差并修复。提交：

```bash
git add test/fixtures tests/e2e
git commit -m "test: add offline acceptance suite p1-p18 and visual checks"
```

---

### Task 12: Windows 安装/升级回滚/状态/控制/看门狗脚本（免管理员、隐藏启动）

**Files:**
- Create: `scripts/lib/common.ps1`, `scripts/install-windows.ps1`, `scripts/uninstall-windows.ps1`, `scripts/service-status.ps1`, `scripts/service-control.ps1`, `scripts/health-repair.ps1`
- Test: `server/__tests__/windows-scripts.test.js`

**Interfaces:**
- Consumes: T1 scripts 名称、T4 health/status、T6 CLI/`npm run build:next`、T5 退避/挂死阈值。
- Produces（`common.ps1`，全部可 dot-source 测试）：
  - `ConvertTo-VbsStringLiteral([string]$Value): string`（`"` 双写）；`ConvertTo-PsSingleQuotedLiteral([string]$Value): string`（`'` 双写）；`Write-Utf8BomFile($Path,$Text)`；`Write-Utf16LeBomFile($Path,$Text)`；`Get-NodeHash8($NodeExe)`（SHA256 前 8 位小写）。
  - `Get-HealthProbe([string]$Url,[int]$TimeoutSec=3)`→`{Status:'ok'|'down'|'foreign'|'hang';Health;ElapsedMs}`；`Invoke-DistSwap([string]$ProjectRoot)`/`Restore-DistSwap([string]$ProjectRoot)`（仅操作 `<root>/dist,dist.next,dist.prev`，先校验 `dist.next/index.html` 与 `dist.next/assets` 非空）；`Copy-RuntimeNode([string]$DataDir,[string]$NodeExe,[string]$Version)`→目标路径（临时文件+rename，不覆盖运行中的旧 exe，文件名为 `node-<version>-<hash8>.exe`）；`Remove-VerifiedDataDir([string]$DataDir,[string]$DefaultDataDir,[string]$ConfiguredDataDir=$DefaultDataDir)`（仅当解析后的 `$DataDir` 等于 Default 或配置目录、目录内有 `install-state.json` 且其中的 `dataDir` 与之一致、路径不是盘根/用户目录时才递归删除，否则抛错且不删）。
  - `Invoke-HosoUpgradeSwap([string]$ProjectRoot,[string]$DataDir,[string]$NewLauncherDir,[hashtable]$NewState,[scriptblock]$StopService,[scriptblock]$StartService,[scriptblock]$ProbeHealth,[int]$HealthTimeoutSec=30)`→`{Status:'upgraded'|'aborted'|'rolled-back'|'rollback-failed'|'first-install-failed';FinalHealth}`：校验 `dist.next` 与 `$NewLauncherDir` → `& $StopService`（失败即 `aborted`，不动文件）→ 旧 `install-state.json` 与 `launcher/` 存为 `launcher.prev/`、写入新 `launcher/` 与 `install-state`、`Invoke-DistSwap` → `& $StartService` 并轮询 `& $ProbeHealth` 至新 `version` 健康（成功 `upgraded`）→ 失败时停新服务、`Restore-DistSwap`、恢复旧 `launcher/` 与旧/无 `install-state.json`、再 `& $StartService` 并等待旧版本健康；恢复成功 `rolled-back`，否则 `rollback-failed`；无旧安装时回退为移除本次新 `dist`/状态并标 `first-install-failed`。全流程只操作传入的临时/真实目录，便于测试注入 scriptblock。`Get-WatchdogAction([string]$ProbeStatus,[hashtable]$State,[datetime]$Now,[datetime]$LastMainTaskRunAt)`→`{Action:'none'|'grace'|'log-foreign'|'start'|'restart-hang'|'throttle';State}`；状态含 `failures,hangs,lastActionAt`；`down` 连续 2 次才 `start`，`hang` 连续 2 次才 `restart-hang`，`foreign` 只记日志并清计数，`ok` 清计数；任何 `start/restart-hang` 与上次动作间隔 <2 分钟返回 `throttle`；`LastMainTaskRunAt` 距今 <30 秒返回 `grace`。
  - `Start-OwnedService([string]$ProjectRoot,[string]$DataDir,[bool]$UseTask)`、`Stop-OwnedService([string]$ProjectRoot,[string]$DataDir)`：只停 health `pid` 可执行路径位于 `<DataDir>/runtime/` 且命令行含该项目 `server/index.js` 的进程；health 不可用但端口属于本服务时用 CIM 按同样路径+命令行兜底；`Stop-Process -Force` 后等端口释放 ≤10 秒；禁止泛杀 `node.exe`。
- Produces 脚本参数：`install-windows.ps1 [-DryRun] [-ProjectRoot <path>] [-DataDir <path>]`；`uninstall-windows.ps1 [-DryRun] [-PurgeData] [-ProjectRoot <path>] [-DataDir <path>]`；`service-status.ps1 [-DataDir <path>]`；`service-control.ps1 -Action start|stop|restart [-ProjectRoot <path>] [-DataDir <path>]`；`health-repair.ps1 [-DataDir <path>] [-HealthUrl <url>] [-Now <datetime>] [-StatePath <path>]`。所有 `.ps1` 自身 UTF-8 **带 BOM**；生成的 `.vbs` 用 UTF-16 LE 带 BOM；生成的 JSON/PS1 一律显式 UTF-8；路径全部经引号转义并用 `$PSScriptRoot`/`-ProjectRoot`，支持空格与中文路径；ES 输出用 `[Console]::OutputEncoding=[Text.UTF8Encoding]::new()`。

- [ ] **Step 1: 写失败的脚本契约/DryRun/临时目录测试**

```js
// server/__tests__/windows-scripts.test.js（process.platform!=='win32' 时 skip；调用 powershell.exe -NoProfile -ExecutionPolicy Bypass）
test('VBS/PS 字符串转义与 UTF-16LE BOM 生成可通过含空格/中文/引号路径', async () => { /* dot-source common.ps1；ConvertTo-VbsStringLiteral('C:\\A "B"\\中文')；读取生成文件前两字节 FF FE；解析内容引号不破 */ });
test('dist.next 校验、交换与回滚在临时目录完整恢复旧 dist', async () => { /* 建 dist old + dist.next new；Invoke-DistSwap → dist=new, dist.prev=old；再调 Restore-DistSwap → dist=old；缺 index/assets 时抛错且不动旧 dist */ });
test('Invoke-HosoUpgradeSwap 事务：新版本 health 失败时恢复旧 dist/launcher/install-state 并重启旧版本；成功路径提交新版本', async () => { /* temp ProjectRoot/DataDir：写旧 dist、launcher、install-state(version=1.0.0) 与新 dist.next/launcher.next/state(version=1.1.0)；用 scriptblock 模拟 StopService/StartService/ProbeHealth：成功路径返回 1.1.0 断言 Status=upgraded 且新文件就位；失败路径新版本健康超时/错版本，断言 Status=rolled-back、dist/launcher/install-state 字节级回到旧版、旧 ProbeHealth 通过；另测 StopService 抛错→aborted 且旧文件未动 */ });
test('install -DryRun 不创建数据目录/不注册任务/不调用构建，并输出任务名、参数与启动方式', async () => { /* temp ProjectRoot/DataDir；stdout 含 HosoTimetable、HosoTimetable-Watchdog、//B //Nologo、workdir、runtime node 路径；目录仍不存在；任务列表未变 */ });
test('计划任务动作参数含 RestartCount=3/RestartInterval=1min、登录触发、Limited、AllowStartIfOnBatteries、ExecutionTimeLimit=Zero，以及看门狗 2 分钟重复', async () => { /* -DryRun 输出结构化 Plan JSON 行或固定键值供解析断言 */ });
test('端口 health 判定：本服务 ok、连接拒绝 down、其他 app/坏 JSON foreign、refreshing + refreshStartedAt>90s 为 hang', async () => { /* 本机起三个 http mock；health 字段 app/version/dataDir 身份校验；不用 lastAttemptAt 判挂死 */ });
test('看门狗决策矩阵：宽限、连续 2 次 down 才拉起、foreign 不杀、hang 连续 2 次重启、2 分钟节流', async () => { /* Get-WatchdogAction 返回 Action 与 State 计数逐项断言 */ });
test('卸载默认保留数据；-DryRun 列出将删项；Remove-VerifiedDataDir 只删带 install-state 标记的指定临时目录', async () => { /* 无标记/盘根/默认目录外未知路径抛错且保留文件 */ });
test('脚本无管理员自提升；stop 只按 pid+路径+命令行匹配，不包含通配杀 node 的语句', async () => { /* 读取脚本断言无 Start-Process -Verb RunAs；包含 runtime 与 server/index.js 校验；无 Get-Process node | Stop-Process */ });
```

运行：`node --test server/__tests__/windows-scripts.test.js`；期望失败。

- [ ] **Step 2: 实现 `common.ps1`、安装/卸载/状态/控制脚本，跑过单测**

安装器流程严格按 §6.2：预检（Windows、PowerShell、`Get-Command node` 绝对路径且实际版本 ≥20.19、`dist` 可构建、数据目录可写且剩余 ≥250MB、端口占用先请求 `/api/health` 2s；`app==='hoso-timetable'` 且 `dataDir` 匹配 → 旧实例升级，端口监听但非本服务 → 输出 PID/进程名并非 0 退出）。实际安装先确保配置中的 `port` 可用（`<DataDir>/config.json`）。隐藏启动器探测：临时目录生成最小 VBS，用 `wscript.exe //B //Nologo` 运行并检查标记文件；成功写 `launcher/start-hidden.vbs`，否则写 PowerShell 启动器模板并记录风险。启动器包含 `HOSO_DATA_DIR`、工作目录=项目根、`<DataDir>/runtime/node-<version>-<hash8>.exe`、`server/index.js`。注册主任务 `HosoTimetable`：当前用户 `LogonTrigger -AtLogOn`、`RunLevel Limited`、交互式、`-AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)`；动作 `wscript.exe` `//B //Nologo "<DataDir>\launcher\start-hidden.vbs"`（或 PowerShell 隐藏启动器）；再注册 `HosoTimetable-Watchdog`：登录触发 + 每 2 分钟无限重复，动作调用 `wscript.exe //B //Nologo "<DataDir>\launcher\health-repair.vbs"`，`ExecutionTimeLimit 1min`、`MultipleInstances IgnoreNew`；`health-repair.vbs` 隐藏执行 `health-repair.ps1`。主任务注册失败则快捷方式到启动文件夹（`install-state.mode='startup-folder'`，不注册看门狗并在输出明确“已回退到启动文件夹，自动巡检未启用；任务计划可用后重新安装启用”）；快捷方式也失败则清理已写项并非 0。

实际安装升级事务：① 门禁 `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build:next`（绝不 `npm run build`），校验 `dist.next`；② 复制 Node 运行时到 `runtime/` 并算哈希；③ 准备 `<DataDir>/launcher.next/` 的新启动器与新的 `install-state.json` 对象（字段 `version,dist,runtime,nodeExe,launcher,mode,taskNames,port,projectRoot,installedAt`）；④ 调 `Invoke-HosoUpgradeSwap -ProjectRoot … -DataDir … -NewLauncherDir <DataDir>/launcher.next -NewState $newState -StopService {…停看门狗并 Stop-OwnedService、确认端口释放…} -StartService {…注册/更新任务或启动器并 Start-ScheduledTask…} -ProbeHealth {…30s 轮询要求 app/version/port/cache 非 corrupt…}`；函数内部完成旧 `dist→dist.prev`、`dist.next→dist`、`launcher.prev/launcher` 与 `install-state.json` 原子切换、健康失败完整回滚并重启旧服务（实现上面自动化测试的同一函数，不复制逻辑）；⑤ 返回 `upgraded` 后确认 `GET /` 返回 HTML、恢复启用看门狗、写 `logs/install.log`，打印访问地址/任务名/数据与日志路径/启动方式；返回 `rolled-back` 或 `rollback-failed` 时按返回的 FinalHealth 与当前任务输出恢复结果并非 0（`rollback-failed` 额外打印 `service:status`/runbook 指引）；⑥ 首次安装时（无旧 state）若健康失败按 `first-install-failed` 清理并退出非 0。首次安装（或升级）后尝试一次 `node server/cli-refresh.js`（同一 `HOSO_DATA_DIR`）；失败只警告“首份数据尚未就绪，服务启动后会继续尝试”。`-DryRun` 只读执行解析与计划，并打印 `PLAN:` 前缀 JSON 行（含 `buildCommands,distSwap,taskNames,taskArgs,runtimePath,launcherMode,startupFallback,portOwnership`）且不写盘、不构建、不注册。

状态脚本：打印模式（任务/启动文件夹）、主/看门狗任务状态与 `Get-ScheduledTaskInfo`、health 摘要（cache/state/generatedAt/nextRefreshAt/version/pid）、端口监听与 `doctor` 关键项；任务不存在时给中文修复提示并非 0（不抛堆栈）。控制脚本：`start` 先禁用冲突检查后再 `Start-ScheduledTask HosoTimetable`（或运行启动器）并等 health；`stop` 停看门狗后 `Stop-OwnedService`，输出确认；`restart` 顺序执行；永不提权。

运行：`node --test server/__tests__/windows-scripts.test.js`；期望 PASS。

- [ ] **Step 3: 实现看门狗 `health-repair.ps1` 与卸载，跑过全部脚本测试**

`health-repair.ps1`：读 `install-state.json`、`watchdog.state.json`、`watchdog.last`；3s 超时请求 health（`127.0.0.1:<port>`），分类 `ok/down/foreign/hang`（`hang` 仅在 `app` 身份正确且 `refreshing===true` 且 `now-refreshStartedAt>90s`）；调用与 `Get-WatchdogAction` 相同规则；30 秒宽限比较主任务 `LastRunTime`（无任务时用安装时间，仅登录后首次）；`start` 经主任务启动器隐藏拉起，`restart-hang` 先 `Stop-OwnedService` 再启动；动作前写 `watchdog.last` 节流 2 分钟；日志写 `logs/watchdog.log` 一行（时间、ok/fail/foreign/hang、action），5MB 轮转保留 `.1`；任何异常只记日志不弹窗。`health-repair.vbs` 由安装器生成并同规则隐藏执行 PowerShell。`uninstall-windows.ps1`：停两个任务并注销（不存在则忽略）、停本服务并确认端口释放、删启动文件夹 `HosoTimetable.lnk`、删 `<DataDir>/launcher` 与当前 `install-state.json`；默认保留 `data/cache/logs/runtime` 并逐项打印保留/删除；`-PurgeData` 仅调用 `Remove-VerifiedDataDir`（要求标记 `install-state.json` 且目录等于默认 `%LOCALAPPDATA%\HosoTimetable` 或配置目录；拒绝盘根/未知目录）；`-DryRun` 只打印。注意 `Get-HealthProbe` 的 `down` 只在“连接被拒且无监听”时成立，避免把拒绝访问误判成无监听。

运行：`node --test server/__tests__/windows-scripts.test.js`；期望 PASS。提交：

```bash
git add scripts server/__tests__/windows-scripts.test.js
git commit -m "feat: add Windows background service scripts and watchdog"
```

---

### Task 13: 运维文档、许可署名、真实 live 冒烟与交付验收

**Files:**
- Create: `README.md`, `docs/runbook.md`, `THIRD-PARTY-NOTICES.md`
- Test: `server/__tests__/docs-contract.test.js`

**Interfaces:**
- Consumes: 全计划最终状态、T6 `tests/live/live-smoke.mjs`、T12 实际安装命令。
- Produces 文档合同：README 必含快速开始（`npm install`、`npm run dev`、`npm run build`、`npm start`、`npm run refresh`、`npm run test:e2e`、`npm run test:live`、`npm run service:install/status/uninstall`）、`http://127.0.0.1:8787`、数据目录与重置方法（停服务后备份/删除 `data/schedule.json` 会自动重建）、配置优先级与 `config.json` 仅 `host/port`、代理/令牌说明（不写明文凭据）、许可与目录结构、runbook 链接。`docs/runbook.md` 覆盖 §8.3 全表的现象/排查/处置/验证与日志事件、doctor 解释、回滚恢复步骤、重置缓存、卸载残留处理。`THIRD-PARTY-NOTICES.md` 列出版本/许可/链接：React MIT、Vite MIT、TypeScript Apache-2.0、Express MIT、compression MIT、Ajv MIT、undici MIT、concurrently MIT（只有 dev）、bangumi-data **CC-BY-4.0**（数据来源 Bangumi 社区）、两字体 **OFL-1.1**、Playwright Apache-2.0、`endfield-ui` 资产 **PolyForm Noncommercial 1.0.0**（个人非商业使用，附 `src/vendor/endfield/LICENSE`）、Node.js MIT、AniList 非官方隶属声明与封面版权归属。

- [ ] **Step 1: 写失败的文档合同测试**

```js
// server/__tests__/docs-contract.test.js
test('README/runbook/THIRD-PARTY-NOTICES 覆盖必需章节与精确命令', () => { /* 文件存在；README 含所有脚本与地址/数据目录；runbook 含 14 行现象中的关键词；NOTICES 含 CC-BY-4.0、OFL-1.1、PolyForm Noncommercial 1.0.0、MIT、Apache-2.0、AniList、bangumi-data、Saira、Noto Sans SC、endfield-ui、Node.js */ });
test('许可资产存在且页脚/文档无禁用占位文案', () => { /* src/vendor/endfield/LICENSE 存在；README/runbook 无 TBD、TODO、示例数据当真实数据；字体 OFL 声明可见 */ });
```

运行：`node --test server/__tests__/docs-contract.test.js`；期望失败。

- [ ] **Step 2: 写三份文档并跑过测试**

文档用中文，命令与路径与实现一致；不把 `^` 版本范围写进 README；AniList 限流、本地时钟偏差、代理只写“已启用代理”不写 URL；服务默认只本机访问。运行 `node --test server/__tests__/docs-contract.test.js`；期望 PASS。提交：

```bash
git add README.md docs/runbook.md THIRD-PARTY-NOTICES.md server/__tests__/docs-contract.test.js
git commit -m "docs: add README, runbook and third-party notices"
```

- [ ] **Step 3: 完整自动化门禁**

依次运行并记录结果：`npm run verify`（typecheck + 离线测试 + build）、`npm run test:e2e`（P1–P18 全部）、`npm run test:live`（真实 AniList 极简查询 + jsDelivr HEAD，超时 60s）。任何失败先修再重跑；不得跳过或用在线测试替代离线套件。

- [ ] **Step 4: 真实刷新核对与人工视觉验收**

运行 `npm run refresh` 生成真实缓存；读取 `data/schedule.json` 独立重算 `items.length===weekTotal===sum(dayCounts)`、不同 `mediaId` 数、所有 `airingAt` 落在周内、中文标题命中数与 `sources.bangumiData` 一致、`seasonTotal` 与当季分页去重核对；记录结果。按 §7.5 截 1440/768/375 × 浅/深并逐项目检：首屏预算、黄色面积、切角留白、无 `·`、无重复 KPI、长标题/无封面、字体与等高线正常、唯一更新入口。

- [ ] **Step 5: 真实 Windows 安装/升级/回滚/卸载验收**

在普通（非管理员）PowerShell 执行 `npm run service:install`；确认 `Get-ScheduledTask HosoTimetable,HosoTimetable-Watchdog`、`install-state.json.mode`、进程无窗口且 `Get-Process` 显示使用 `<DATA_DIR>/runtime/node-*.exe`；`npm run service:status` 与 `npm run doctor` 正常；`Stop-Process` 结束主进程后计时，确认 ≤5 分钟内被看门狗拉起（目标 2–4 分钟）；执行 `npm run service:uninstall` 不带 `-PurgeData`，确认任务/启动项/launcher/端口消失而 `data/cache/logs/runtime` 保留；再仅在临时数据目录副本上验证 `-PurgeData` 删除边界；随后**必须重新执行 `npm run service:install` 并保持后台服务运行**（用户最初要求“装成后台常驻程序”），确认任务/看门狗存在、`/api/health` 返回 `app:'hoso-timetable'` 且新周缓存就绪、`npm run service:status` 与 `npm run doctor` 正常，并记录每步实际输出与耗时；若任何一步偏离，修脚本并回到 Step 3。最后确认工作树干净，验收产生的临时文件不入库。

```bash
git status --short
git add -A  # 仅在确认只包含有意变更时；不要把 .dev-data、dist、test-results、runtime 加入
git commit -m "chore: finalize acceptance notes"  # 仅当有文档/修复变更
```

---

## Requirement Traceability（R1–R20）

| 需求 | 实现任务 | 主要证明 |
| --- | --- | --- |
| R1 本周完整、跨季/长期连载、过滤、多场次、episode 可空 | T2、T3、T13 live | `transform.test.js` 多场/过滤/半开窗；`providers.test.js` 分页；live 核对 |
| R2 北京时间周/季/ISO 周/04:00 边界 | T1、T2 | `time.test.js` 双时区 + `schema.test.js` 不变量 |
| R3 倒计时/状态/duration 回退/跨午夜 | T1、T7、T10 | `shared-pure.test.js`；`[P6]`、`[P7]` |
| R4 下一部/正在播出/全播完/空周回退 | T1、T8、T9 | `shared-pure.test.js`；`[T08-BOARD-FALLBACK]`、`[P5]` |
| R5 七日轨切日、今天标记、真实柱高、触控与跨午夜 | T7、T8、T10 | `ui-state.test.js`；`[T08-RAIL]`、`[P2]`、`[P5]`、`[P7]`、`[P15]` |
| R6 全周搜索、IME、归一化、清空、稳定顺序 | T1、T7、T9 | `shared-pure.test.js`；`[T09-IME]`、`[P3]`、`[P4]` |
| R7 类型固定候选、更多、选中保留、0 禁用、合并清除 | T1、T7、T9、T10 | `shared-pure.test.js`；`[T09-GENRE]`、`[P4]`、`[P18]` |
| R8 详情字段回退、外链白名单、焦点/遮罩/Esc | T2、T10 | `transform.test.js`；`[P13]` |
| R9 手动单入口、冷却、成功/失败保留旧数据 | T4、T6、T10 | `refresh.test.js`、`api.test.js`；`[P9]`、`[P10]`、`[P12]` |
| R10 04:00 自动、周切换、补刷、退避、外部看门狗 | T1、T4、T5、T12 | `time/scheduler/refresh` 测试；`[P8]`；`windows-scripts.test.js` |
| R11 原子缓存、锁、损坏自愈、状态分离 | T3、T4 | `atomic-file.test.js`、`storage.test.js`、`refresh.test.js` |
| R12 外部源健壮性（超时/429/5xx/GraphQL/JSON/大小/预算/降级/匹配唯一） | T2、T3、T4、T6 | `fetch-json.test.js`、`providers.test.js`、`transform.test.js`；`[P12]` |
| R13 全 UI 状态 0–7 与六种空态 | T7、T10、T11 | `ui-state.test.js`；`[P5]`、`[P8]`–`[P12]`、`[T10-*]` |
| R14 视觉规范、单强调色、双主题、对比度、无溢出 | T7、T8、T9、T10 | `[P14]`、`[VISUAL]`、截图目检 |
| R15 375/768/1440 响应式 | T8、T9、T10 | `[P15]`、`[P1]`、截图目检 |
| R16 键盘/读屏/焦点/减少动效 | T8、T9、T10 | `[P13]`、`[P16]`、`[P17]`、`[T10-RM]` |
| R17 安全（Host/Origin/Sec-Fetch-Site/CT/token/头/URL/日志） | T2、T3、T6 | `security.test.js`、`api.test.js`、`logger.test.js`、`transform.test.js` |
| R18 Windows 后台常驻（安装/状态/控制/挂死/升级回滚/卸载） | T12、T13 | `windows-scripts.test.js`（`-DryRun`、临时目录回滚、看门狗矩阵）+ Step 5 实际验收 |
| R19 可诊断与运维（health 身份、日志事件、doctor、runbook） | T4、T5、T6、T13 | `refresh.test.js`、`logger.test.js`、`cli-doctor.test.js`、`docs-contract.test.js` |
| R20 许可与署名 | T7、T9、T13 | `docs-contract.test.js`；页脚；`THIRD-PARTY-NOTICES.md`；vendor `LICENSE` |

## 验收脚本覆盖（P1–P18）

| 脚本 | 所在文件 | 主要覆盖需求 |
| --- | --- | --- |
| P1 | `tests/e2e/core.spec.ts` | R1/R2/R14/R15；LCP、首屏完整行、无横向滚动 |
| P2 | 同上 | R5；七日轨切日、今日标记、live 摘要 |
| P3 | 同上 | R6；IME 组合不筛选、150ms 提交、三类命中、星期标签 |
| P4 | 同上 | R6/R7；合并空态一次清两层 |
| P5 | `tests/e2e/time.spec.ts` | R4/R5/R13；今日 0 条与下一部跳转 |
| P6 | 同上 | R1/R3；多场次、无 duration 30 分钟回退、空话数 |
| P7 | 同上 | R2/R3/R5/R13；跨午夜跟随与筛选清空 |
| P8 | 同上 | R2/R10/R13；旧周 200 不替换、2s 轮询、15s 超时、失败分支 |
| P9 | `tests/e2e/refresh.spec.ts` | R9/R13/R14；工作态未知进度、502 保留旧数据、黄旗/重试 |
| P10 | 同上 | R9；成功摘要、真实条数 toast、完成态一次、冷却 |
| P11 | 同上 | R9/R13；200ms 骨架阈值、202 准备轮询、503 错误面板 |
| P12 | 同上 | R9/R12/R13；stale+lastError 仅一条最高优先级黄旗 |
| P13 | `tests/e2e/a11y.spec.ts` | R8/R16；详情空态、外链、模态焦点与回焦 |
| P14 | 同上 | R14；首屏主题、持久化、目标 aria-label、计算对比度 |
| P15 | `tests/e2e/visual.spec.ts` | R14/R15/R16；三档、375 触控/长标题、721–900 断点、弹窗 640/641/719/720 |
| P16 | `tests/e2e/a11y.spec.ts` | R16；reduce 下无动画、静态 24 格与文案 |
| P17 | 同上 | R16；跳过链接、Tab 顺序、唯一 h1、无嵌套按钮、可访问名不含秒、无 `·` |
| P18 | 同上 | R7；选中 chip 不消失、置顶、更多数量、结果与 aria 计数一致 |

## 计划执行顺序与停止条件

- 严格按 T1→T13 顺序；每个任务先让新测试失败，再实现到 PASS，再提交；不得把 TDD 步骤合并成“先写完再补测”。
- T1 的 `git init` 必须是本仓库第一个动作；之后每个任务只提交本任务文件，`dist/`、`.dev-data/`、`test-results/`、`node_modules/`、运行时数据不入库。
- 前端 T7–T10 每个任务开工前都要重新加载 `frontend-design` 并读取 `zh-CN.md` 与 `endfield-ui` 的六个参考文件；不得只凭本计划里的摘要写 CSS。
- 任何预算/不变量/文案断言失败都修实现；若发现规格本身冲突，停止该任务并在计划中记录问题给负责人，不自行改规格。
