# 当季作品目录纳入搜索 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把当季作品目录的元数据纳入可搜索范围，让本季已完结、本周无排期的作品也能被中文名/原名/别名搜到、查看完整中文详情并追番，同时保持本周放送列表、看板与统计口径不变。

**Architecture:** 扩展 AniList 当季目录查询从「只取 ID」到与周查询同字段；复用 `buildItem` 的作品级字段构造顶层可选 `catalog` 数组；前端搜索在 `deriveScope` 中额外派生命中目录并按独立分组渲染，详情弹窗与追番面板支持目录条目；离线单文件内联同一份文档，双击同样可搜。

**Tech Stack:** Node ESM、Express 5、React 19、Vite 8、TypeScript、Ajv 2020-12、node:test、Playwright(msedge)。

**Spec:** `docs/superpowers/specs/2026-12-24-season-catalog-search-design.md`

## Global Constraints

- 时间一律北京时间（UTC+8），`meta.refreshTimezone === 'Asia/Shanghai'`、`autoRefreshTime === '04:00'`；目录条目不产生排期字段，不参与 `dayCounts`/`weekTotal`/`weekMediaTotal`。
- `schemaVersion` 保持 `1`；顶层 `catalog` 为可选数组，旧缓存无此字段仍合法；前端一律 `data.catalog ?? []` 兜底。
- 目录查询失败沿用现有 AniList 致命策略：整轮刷新失败、保留旧缓存，不静默发布空目录。
- `meta.sources.bangumiData` 命中统计只统计本周 `items`，不因目录匹配改变。
- 中文文案逐字：分组眉标「// SEASON CATALOG」、分组标题「本季其他作品 · 本周无排期（M 部）」、详情首行「本周无排期」、搜索眉标「// SEARCH / 当季」、搜索副文案「搜索范围为当季作品目录；点击任意日期退出搜索」、`localStorage` 键 `hoso-follows` 不变。
- 视觉遵循 endfield-ui：纸底/墨色/酸黄 `#FFFA00`、细线分区、`//` 眉标、切角＝可点击、无圆角/阴影/渐变/发光、触控目标 ≥44px、`prefers-reduced-motion` 静止；`.sched-row` 内禁止嵌套按钮，追番按钮与详情主按钮并列。
- 可访问性：`aria-pressed` + `aria-label`（`追番：<标题>` / `取消追番：<标题>`）；390/720/1440 无横向溢出。
- ASCII straight quotes in code；回复一律简体中文，不夹英文段落。

## Review Focus

1. **目录中本周无排期的作品与本周作品同 mediaId 时不得重复分组**：目录分组只收 `mediaId` 不在本周 `items` 中的条目 → Task 3 单测断言去重。
2. **旧缓存（无 `catalog` 字段）与离线 HTML 兼容**：schema 合法、前端零报错、搜索退化为仅本周 → Task 1 schema 单测 + Task 5 E2E 断言。
3. **本季目录中文名/中文简介覆盖**：目录中的日文标题、英文简介不得漏译，补译脚本与每季任务须覆盖目录 → Task 2 覆盖率脚本检查 + Task 5 离线 HTML 全量断言。
4. **无排期详情弹窗不调用 `getAiringStatus`、不显示伪造时间**：`CatalogItem` 首行「本周无排期」，状态按 AniList 原值映射 → Task 4 E2E 断言。
5. **类型筛选与空态联动**：目录命中也要按 `genre` 过滤；本周 0 命中但目录有命中时不得显示空态 → Task 3 单测 + Task 5 E2E 断言。

---

### Task 1: 后端目录抓取、数据契约与不变量

**Files:**
- Modify: `server/providers/anilist.js`
- Modify: `server/runtime.js`
- Modify: `server/lib/transform.js`
- Modify: `shared/schedule.schema.json`、`server/lib/schema.js`
- Test: `server/__tests__/providers.test.js`、`server/__tests__/transform.test.js`、`server/__tests__/schema.test.js`

**Interfaces:**
- Consumes: 现有 `WEEK_QUERY`、`fetchWeekSchedule({week,budget})`、`transformSchedule({rawSchedules,seasonMediaIds,week,bangumiIndex,bangumiSource,nowMs,fetchedAt,requests,endpoint,descriptionLibrary,titleLibrary})`。
- Produces:
  - `anilist.fetchSeasonCatalog({seasons, budget}) -> Promise<{media: object[], requests: number}>`；保留 `fetchSeasonMediaIds` 兼容既有测试。
  - `transformSchedule({..., seasonMedia}) -> {doc, stats}`，`doc.catalog` 为作品级字段数组（无 `airingId/airingAt/episode/weekday/date/time`）。
  - `shared/schedule.schema.json` `$defs/catalogItem`；顶层 `catalog` 可选。

- [ ] **Step 1: 写失败测试**
  - `providers.test.js`：`SEASON_QUERY` 请求体包含 `title { romaji native english }`、`averageScore`、`description(asHtml: false)`；`fetchSeasonCatalog` 逐季分页、`type !== 'ANIME'` 与 `isAdult !== false` 被过滤、按 ID 去重、返回 `requests` 累加；`hasNextPage` 非布尔或 `media` 非数组抛 `bad_payload`。
  - `transform.test.js`：`transformSchedule` 传入 `seasonMedia` 后 `doc.catalog` 与 `items` 同 mediaId 的作品级字段一致（含中文标题库覆盖、中文简介库合并、Bangumi 别名/官方站）；`catalog` 保持输入热度顺序、ID 去重；`seasonMedia` 缺省时 `catalog: []`；`meta.sources.bangumiData` 统计不因 catalog 变化。
  - `schema.test.js`：带 `catalog` 的文档通过 `validateScheduleDoc` 与 `assertScheduleInvariants`；重复 `mediaId` 被不变量拒绝；无 `catalog` 的旧文档仍通过；`catalog` 中含排期字段被 schema 拒绝。
- [ ] **Step 2: 运行上述测试确认 RED**
  Run: `node --test server/__tests__/providers.test.js server/__tests__/transform.test.js server/__tests__/schema.test.js`
  Expected: FAIL（新用例找不到函数/字段）
- [ ] **Step 3: 实现后端**
  - `anilist.js`：`SEASON_QUERY` 的 `media` 扩为与 `WEEK_QUERY.media` 同字段集、保留 `sort: [POPULARITY_DESC]`；新增 `fetchSeasonCatalog`（复用 `extractPage`、`readHasNextPage`、`postGraphql`、`MAX_PAGES`），`fetchSeasonMediaIds` 保留原实现。
  - `runtime.js`：`buildFetchSchedule` 改调 `fetchSeasonCatalog`；`seasonMediaIds = media.map(m => m.id)`；`transformSchedule` 增加 `seasonMedia: media`；`requests = weekRequests + catalogRequests`。
  - `transform.js`：抽 `buildMediaFields(media, mediaId, match, descriptionLibrary, titleLibrary)`；`buildItem` 复用它并追加排期字段；`transformSchedule` 用 `seasonMedia` 构造 `doc.catalog`（先按 ID 去重，逐个 `findBangumiMatch` + `buildMediaFields`）。
  - `schedule.schema.json`：顶层 `properties.catalog` 可选数组，`$defs/catalogItem` 含 `item` 的全部作品级字段（同约束，`additionalProperties: false`）。
  - `schema.js`：不变量新增 `catalog` 中 `mediaId` 唯一；`meta.seasonTotal >= catalog.length` 一致性检查（仅当 `catalog` 存在时）。
- [ ] **Step 4: 运行测试确认 GREEN**
  Run: `npm test`
  Expected: PASS（原有单测不回归）
- [ ] **Step 5: 提交**
  `git add` 上述 8 个文件，commit：`feat: 当季目录抓取完整元数据并纳入数据契约`

### Task 2: 中文标题/简介补译覆盖目录与补齐本季目录

**Files:**
- Modify: `server/lib/titles.js`、`server/lib/descriptions.js`
- Modify: `scripts/check-titles.mjs`、`scripts/check-descriptions.mjs`
- Modify: `server/data/titles-zh.json`、`server/data/descriptions-zh.json`（按实际缺口补齐）
- Test: `server/__tests__/titles.test.js`、`server/__tests__/descriptions.test.js`
- 同步：每季自动补译任务 `24fa8076-ccc4-47e4-9d8b-ec73cf878bb2` 的 prompt（保留原有 id、rrule、cwds、status）

**Interfaces:**
- Consumes: Task 1 产出的 `doc.catalog`。
- Produces: `collectNonChineseTitles(doc)` / `collectMissingDescriptions(doc)` 同时扫描 `doc.items` 与 `doc.catalog`（按 mediaId 去重）；覆盖率脚本输出分母涵盖当季目录。

- [ ] **Step 1: 写失败测试**
  - `titles.test.js`：仅存在于 `catalog` 的非中文标题（含汉字＋假名混排）被 `collectNonChineseTitles` 收集；与 `items` 同 mediaId 只收集一次。
  - `descriptions.test.js`：仅存在于 `catalog` 的缺失中文简介被 `collectMissingDescriptions` 收集；与 `items` 同 mediaId 只收集一次。
- [ ] **Step 2: 运行确认 RED**
  Run: `node --test server/__tests__/titles.test.js server/__tests__/descriptions.test.js`
  Expected: FAIL
- [ ] **Step 3: 实现扫描扩展**
  - `titles.js` / `descriptions.js`：把输入文档的 `items` 与 `catalog ?? []` 合并按 `mediaId` 去重后扫描（保持原有判定规则与来源校验不变）。
  - `scripts/check-titles.mjs` / `scripts/check-descriptions.mjs`：调用上述函数并更新头部说明注释中的分母语义。
- [ ] **Step 4: 刷新真实缓存并补齐本季目录译库**
  - 运行一次刷新拿到含 `catalog` 的真实缓存（`unset HOSO_DATA_DIR && npm run refresh` 或按 runbook 触发），运行 `npm run titles:check` 与 `npm run descriptions:check` 列出缺口。
  - 按与既有 83 部相同的「来源核验优先、self 自译兜底」规则补齐 `server/data/titles-zh.json` 与 `server/data/descriptions-zh.json`，直到两份检查脚本退出码为 0。
  - 用 `automation_update`（mode=`update`，id=`24fa8076-ccc4-47e4-9d8b-ec73cf878bb2`）在第 3 步补译范围中明确「当季目录（items + catalog，按 mediaId 去重）」，不改其他字段。
- [ ] **Step 5: 运行测试确认 GREEN**
  Run: `npm test && npm run titles:check && npm run descriptions:check`
  Expected: PASS，两份检查退出码 0
- [ ] **Step 6: 提交**
  commit：`feat: 中文标题与简介补译覆盖当季目录并补齐本季缺口`

### Task 3: 前端搜索派生、目录类型与追番标题补全

**Files:**
- Modify: `shared/ui-state.js`、`shared/follows.js`
- Modify: `src/types.ts`、`src/hooks/useScheduleController.ts`
- Test: `server/__tests__/ui-state.test.js`、`server/__tests__/follows.test.js`

**Interfaces:**
- Consumes: Task 1 的 `CatalogItem` 数据形状。
- Produces:
  - `deriveScope(items, state, catalog = []) -> {searchMode, baseScope, displayed, catalogBaseScope, catalogDisplayed}`
  - `getEmptyState({..., catalogDisplayed})`：目录命中非空时返回 `null`
  - `buildFollowView(items, followedIds, nowMs, catalog = []) -> {mediaId, title, nextItem, catalogItem?}[]`
  - TS：`CatalogItem = Omit<ScheduleItem, 'airingId' | 'airingAt' | 'episode' | 'weekday' | 'date' | 'time'>`；`ScheduleResponse.catalog?: CatalogItem[]`；`DetailState.item: ScheduleItem | CatalogItem`；`openDetail(item: ScheduleItem | CatalogItem, ...)`。

- [ ] **Step 1: 写失败测试**
  - `ui-state.test.js`：搜索模式下目录中不在本周 `items` 的命中进入 `catalogDisplayed` 且保持目录热度顺序；与本周同 mediaId 的不重复；`genre` 同时过滤目录命中；本周 0 命中但目录有命中时 `getEmptyState` 返回 `null`；非搜索模式 `catalogDisplayed` 为 `[]`；省略 `catalog` 参数行为不变。
  - `follows.test.js`：已追但本周无排期的 mediaId 能从 `catalog` 补标题并带出 `catalogItem`；两者都无时仍回退 `作品 #<id>` 由面板兜底。
- [ ] **Step 2: 运行确认 RED**
  Run: `node --test server/__tests__/ui-state.test.js server/__tests__/follows.test.js`
  Expected: FAIL
- [ ] **Step 3: 实现**
  - `ui-state.js`：`deriveScope` 增加第 3 参 `catalog`；搜索模式按 `filterSearch` + mediaId 差集 + `genre` 派生 `catalogBaseScope`/`catalogDisplayed`；`getEmptyState` 在 `displayed.length > 0 || catalogDisplayed.length > 0` 时提前返回 `null`。
  - `follows.js`：`buildFollowView` 增加第 4 参 `catalog`，扫描 `items` 后补扫 `catalog` 填充 `title` 与 `catalogItem`，`nextItem` 仍只来自 `items`。
  - `types.ts`：新增 `CatalogItem` 与可选 `catalog`，放宽 `DetailState.item` / `openDetail`。
  - `useScheduleController.ts`：`deriveScope(items, ui, catalog)`、`getEmptyState({..., catalogDisplayed})` 透传。
- [ ] **Step 4: 运行确认 GREEN**
  Run: `node --test server/__tests__/ui-state.test.js server/__tests__/follows.test.js && npm run typecheck`
  Expected: PASS
- [ ] **Step 5: 提交**
  commit：`feat: 搜索派生与追番视图支持当季目录`

### Task 4: 搜索分组行、详情弹窗与追番面板（前端设计）

**Files:**
- Create: `src/components/CatalogRow.tsx`
- Modify: `src/components/ScheduleSection.tsx`、`src/components/DetailDialog.tsx`、`src/components/FollowPanel.tsx`、`src/components/Sidebar.tsx`、`src/App.tsx`、`src/styles/app.css`
- Test: `npm run typecheck && npm run build`

**MANDATORY:** 写任何 UI 代码前显式加载 `frontend-design` 与 `endfield-ui` skill，并在报告中说明。

**Interfaces:**
- Consumes: Task 3 的 `catalogDisplayed`、`CatalogItem`、`DetailState.item`；现有 `FollowButton`。
- Produces: `CatalogRow` 组件（props: `item: CatalogItem`, `following: boolean`, `onToggleFollow(mediaId: number): void`, `onOpen(item: CatalogItem, trigger: HTMLButtonElement): void`）；`DetailDialog` 支持 `ScheduleItem | CatalogItem`；`FollowPanel` 无待播行可点开目录详情。

- [ ] **Step 1: 加载设计 skill**
  Invoke Skill: `frontend-design`、`endfield-ui`。
- [ ] **Step 2: 实现目录分组行与列表接线**
  `CatalogRow.tsx`：与 `ScheduleRow` 同一 `.sched-list` 网格与切角语义，时间列显示「本周无排期」，状态列显示 AniList 状态中文映射（FINISHED→已完结、RELEASING→连载中、NOT_YET_RELEASED→未开播、CANCELLED→已取消、HIATUS→暂停、其他→状态原值或「未标注」）；整行主 `<button>` 打开详情，右侧并列 `FollowButton`（不嵌套）。
  `ScheduleSection.tsx`：新增 `catalogDisplayed: CatalogItem[]`；搜索模式眉标/副文案改用定稿文案；当 `catalogDisplayed.length > 0` 时在主列表下方渲染独立分组「// SEASON CATALOG / 本季其他作品 · 本周无排期（M 部）」与 `<ul class="sched-list">`。
- [ ] **Step 3: 详情弹窗兼容目录条目**
  `DetailDialog.tsx`：用 `typeof item.airingAt === 'number'` 分流；目录条目第一行「本周播出时间」/「本周无排期」，「状态」用 AniList 状态中文映射，不调用 `getAiringStatus`，不构造 `broadcastIso`；其余字段、简介、外链、追番按钮照常。
- [ ] **Step 4: 追番面板补全与点开详情**
  `FollowPanel.tsx` / `Sidebar.tsx` / `App.tsx`：传入 `catalog` 到 `buildFollowView` 与 `FollowPanel`；无待播条目有 `catalogItem` 时整行可点开详情，取消追番按钮并列不嵌套；标题为空时兜底 `作品 #<id>`。
- [ ] **Step 5: 样式**
  `src/styles/app.css`：目录分组眉标、分组标题与 `.sched-cols` 间距沿用现有变量；无圆角/阴影/渐变/发光，触控目标 ≥44px，reduced-motion 静止，390/720/1440 无横向溢出。
- [ ] **Step 6: 验证与提交**
  Run: `npm run typecheck && npm run build`
  Expected: PASS
  commit：`feat: 搜索结果展示当季目录分组并支持详情与追番`

### Task 5: E2E、文档与离线快照交付

**Files:**
- Create: `tests/e2e/t12-catalog.spec.ts`
- Modify: `README.md`、`docs/runbook.md`
- Rebuild: `番剧时间表.html`（gitignore，不提交）

**Interfaces:**
- Consumes: Task 4 的 UI 与 Task 2 的译库。

- [ ] **Step 1: 写 E2E**
  参照 `tests/e2e/t10-dialogs.spec.ts` 的离线夹具与 `page.route('**/api/schedule')` 模式，覆盖：
  - `[T12-CATALOG-SEARCH]` 搜索本季已完结无排期作品的中文名/原名/别名，命中且仅出现在下方分组，本周结果顺序不变、无重复 mediaId；
  - `[T12-CATALOG-DETAIL]` 点开目录行，详情首行「本周无排期」、状态「已完结」、中文简介可见、无伪造播出时间；
  - `[T12-CATALOG-FOLLOW]` 目录行追番后「我的追番」显示中文名 +「本周无待播」，点开可看详情，取消后从栏中消失；
  - `[T12-CATALOG-GENRE]` 类型筛选同时作用于目录命中，本周 0 命中但目录有命中时不显示空态；
  - `[T12-CATALOG-LEGACY]` 响应无 `catalog` 字段时页面零报错、按日列表正常、搜索退化为仅本周；
  - `[T12-CATALOG-A11Y]` 390/720/1440 无横向溢出、目录行按钮 ≥44px、`.sched-row` 与目录行内不嵌套 button、控制台 0 错误。
- [ ] **Step 2: 全量测试**
  Run: `npm run verify && npm run test:e2e -- --output=/tmp/hoso-catalog-e2e`
  Expected: PASS（单测与 E2E 全绿）
- [ ] **Step 3: 文档**
  `README.md` 与 `docs/runbook.md` 补充：搜索范围为当季作品目录（含本周无排期）、分组展示规则、目录元数据与中文译库维护、无 `catalog` 的旧缓存兼容说明。
- [ ] **Step 4: 提交并重建离线 HTML**
  commit 测试与文档；随后 `unset HOSO_DATA_DIR && npm run build:standalone`，用脚本核验离线 HTML 内联 `catalog` 条目数、主标题零假名、中文简介覆盖率与搜索分组代码；再跑 `npx playwright test --output=/tmp/hoso-catalog-final` 确认 `[VISUAL-STANDALONE]` 等全通过。
