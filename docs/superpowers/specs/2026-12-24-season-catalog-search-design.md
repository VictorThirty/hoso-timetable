# 当季作品目录纳入搜索 — 设计文档

日期：2026-12-24
状态：待确认（确认后进入实现计划）

## 1. 意图与背景

用户反馈「搜索按钮搜索不到本季已经完结的番」。排查结论：搜索只覆盖本周排期 `items`（`shared/ui-state.js:162-177` + `shared/search.js`），而 `server/providers/anilist.js:19-50` 的周查询只取本周有放送时刻的条目。当前快照 92 条排期 / 84 部作品，其中约 37 部本季更早完结、本周无排期的作品根本没进入数据，因此搜不到。

本季目录查询（`SEASON_QUERY`）已经存在，能拿到当季全部 121 部作品 ID（用于看板「当季 121 部」），只是没有拉标题等元数据。

**目标**：把当季作品目录的元数据纳入搜索，让本季已完结、本周无排期的作品也能被中文名/原名/别名搜到、查看详情、追番；不破坏按日放送列表、七日轨、看板与侧栏的现有语义。

**非目标**：不扩大到历史季度；不新增排期条目（无排期作品不出现在按日列表、不参与 `dayCounts`/`weekTotal`/`weekMediaTotal`）；不新增数据源或后端用户状态。

## 2. 已确认的决策

1. **结果呈现**：单独分组附在搜索结果下方。上方仍是本周有放送的命中结果（保持原有时间顺序），下方另起一组「本季其他作品 · 本周无排期」，按目录热度顺序排列。
2. **详情弹窗**：无排期作品复用完整详情弹窗（中文简介与来源、评分、总话数、单集时长、类型、制作公司、开播季/日、别名、外链、追番按钮），首行标「本周无排期」，状态按 AniList 原值映射为中文。
3. **追番联动**：无排期作品同样可一键追番；「我的追番」用目录标题补全景内无排期的已追记录，显示中文名 +「本周无待播」，换周出现新排期后自动显示时间。

## 3. 方案对比（Approaches）

| 方案 | 做法 | 代价 | 结论 |
|---|---|---|---|
| A. 扩展当季目录查询 + 新增顶层 `catalog` | `SEASON_QUERY` 补齐与周查询相同的 `media` 字段；复用 `buildItem` 的作品级字段构造 `catalog`；搜索时合并命中 | 每季多 3～6 次请求（与现有 `fetchSeasonMediaIds` 页数相同，响应约 75KB/页 < 2MB）；多一份数据体积 | **采用**。离线 HTML 内联同一份文档，双击可搜；不污染周排期语义 |
| B. 把周查询窗口扩到整季 | 只改 `airingAt_greater/lesser` | 单季上千条排期，超过 10 页上限与 55s 预算；按日视图与统计全乱 | 放弃 |
| C. 搜索时实时向 AniList 查目录 | 前端按 ID 联网补查 | 离线单文件不可用；每次搜索有网络延迟与失败态 | 放弃 |

**兼容策略**：`schemaVersion` 保持 `1`，顶层 `catalog` 声明为可选数组（旧缓存无此字段仍合法）；前端一律 `data.catalog ?? []` 兜底；首次新刷新即带完整目录。

## 4. 数据与抓取设计

### 4.1 `server/providers/anilist.js`
- `SEASON_QUERY` 的 `media` 从 `{ id }` 扩为与 `WEEK_QUERY.media` 一致的字段集（`id`、`idMal`、`type`、`isAdult`、`title`、`coverImage`、`siteUrl`、`description`、`genres`、`episodes`、`duration`、`format`、`status`、`averageScore`、`popularity`、`season`、`seasonYear`、`startDate`、`studios`）。`sort: [POPULARITY_DESC]` 不变，目录顺序即热度降序。
- `fetchSeasonMediaIds` 保留函数签名与返回值 `{ mediaIds, requests }`（兼容现有测试与调用方），新增 `fetchSeasonCatalog({ seasons, budget })` 返回 `{ media, requests }`（`media` 为原始 `media` 对象数组，按 ID 去重，过滤 `type === 'ANIME' && isAdult === false`）。
- `server/runtime.js` 的 `buildFetchSchedule` 改调 `fetchSeasonCatalog`，`seasonMediaIds` 由目录的 `id` 派生，`requests` 计入 AniList 请求总数；`meta.seasonTotal` 仍等于目录去重 ID 数。

### 4.2 `server/lib/transform.js`
- 抽出 `buildMediaFields(media, mediaId, match, descriptionLibrary, titleLibrary)`，产出作品级字段（`mediaId`、`idMal`、`title`、`titleNative`、`titleRomaji`、`titleEnglish`、`aliases`、`titleFromBangumi`、`cover`、`siteUrl`、`bangumiId`、`bangumiUrl`、`officialSite`、`genres`、`averageScore`、`episodes`、`duration`、`format`、`status`、`premiereSeason`、`premiereYear`、`startDate`、`studios`、`description`、`descriptionZh`、`descriptionSource`、`descriptionSourceUrl`）。
- `buildItem` = `buildMediaFields` + 排期字段（`airingId`、`airingAt`、`episode`、`weekday`、`date`、`time`），保证 `items` 与 `catalog` 的作品字段完全同源。
- `transformSchedule` 新增入参 `seasonMedia`（原始目录数组），产出 `doc.catalog`：按 `seasonMedia` 顺序、ID 去重，对每个作品走 `findBangumiMatch` 与 `buildMediaFields`。缺省/空数组时 `catalog: []`（向后兼容现有单测夹具）。
- `shared/schedule.schema.json` 顶层 `properties` 增加可选 `catalog`（`$defs/catalogItem`：作品级字段，`required` 与 `item` 的作品级字段一致，`additionalProperties: false`）。
- `server/lib/schema.js` 增加不变量：`catalog` 中 `mediaId` 唯一；`meta.seasonTotal` 若不小于 `catalog.length` 则一致（旧缓存无 catalog 时跳过该条）。

### 4.4 失败与统计口径（设计者拍板）
- **失败降级**：与现有 `fetchSeasonMediaIds` 一致，目录查询失败即整轮刷新失败、保留旧缓存并走现有错误提示；不静默发布 `catalog: []`，避免用户误以为本季作品消失。全字段查询与原 ID 查询页数相同，单页约 75KB，远低于 2MB 上限。
- **Bangumi 命中统计**：`meta.sources.bangumiData` 的 `idHits` / `titleHits` / `unmatched` 仍只统计本周排期作品，目录匹配不写入这些计数，保持既有 meta 语义与 `docs/runbook.md` 核对口径不变。

### 4.3 中文化一致性（关键）
目录作品同样走本地中文标题库与中文简介库，因此结果里的中文名与中文简介覆盖与本周作品一致。
- `server/lib/titles.js` 的 `collectNonChineseTitles` 与 `server/lib/descriptions.js` 的 `collectMissingDescriptions` 扩展为同时扫描 `doc.items` 与 `doc.catalog`（按 mediaId 去重）。
- `scripts/check-titles.mjs` / `scripts/check-descriptions.mjs` 与每季自动补译任务（id `24fa8076-ccc4-47e4-9d8b-ec73cf878bb2`）的扫描范围随之覆盖当季目录，避免新纳入的作品出现日文标题/英文简介。
- 当前目录 121 部 vs 本周 84 部，补译覆盖率分母会扩大，需按同一规则补齐本季目录中的非中文标题与缺失中文简介。

## 5. 前端设计

### 5.1 类型与状态
- `src/types.ts` 新增 `CatalogItem`（作品级字段），`ScheduleResponse` 增加可选 `catalog?: CatalogItem[]`。
- `shared/ui-state.js` 的 `deriveScope(items, state, catalog = [])` 在搜索模式下额外返回：
  - `catalogBaseScope`：目录中 `mediaId` 不在本周 `items` 中、且命中 `submittedQuery` 的条目（保持目录热度顺序）；
  - `catalogDisplayed`：`catalogBaseScope` 再按 `genre` 交集过滤。
  - 非搜索模式两者均为 `[]`。
- `getEmptyState` 接收可选 `catalogDisplayed`；若本周命中为空但目录命中非空，不显示空态。
- `useScheduleController.ts` 把 `data.catalog` 传入 `deriveScope`，把 `catalogDisplayed` 与当前 `submittedQuery` 透传给 `ScheduleSection` 与 `EmptyState`。

### 5.2 列表与分组
- `ScheduleSection`：搜索模式眉标改「// SEARCH / 当季」，副文案改「搜索范围为当季作品目录；点击任意日期退出搜索」；主列表计数仍为「N 条」（本周命中数）。
- 当 `searchMode && catalogDisplayed.length > 0` 时，在本周列表下方渲染独立分组：
  - 眉标「// SEASON CATALOG / 本季其他作品 · 本周无排期（M 部）」；
  - 复用 `.sched-list` 同一套网格、细线分区与切角按钮语义，新增 `CatalogRow` 组件；
  - 时间列显示「本周无排期」，状态列显示 AniList 状态中文映射（已完结 / 连载中 / 未开播 / 已取消 / 暂停），右侧并列 ≥44px 的 `FollowButton`（「追番」/「已追」），整行主按钮点开详情，不嵌套按钮。
- 类型筛选仍以本周 `items` 为候选（不变），对目录命中结果按 `genre` 交集过滤。

### 5.3 详情弹窗
- `DetailDialog` 的 `item` 类型扩为 `ScheduleItem | CatalogItem`，用 `typeof item.airingAt === 'number'` 区分。
- 排期条目维持现状；目录条目第一行 label「本周播出时间」、value「本周无排期」，第二行「状态」显示中文状态标签（不再按 `getAiringStatus` 计算），其余字段与外链、简介、追番按钮照常。

### 5.4 追番联动
- `shared/follows.js` 的 `buildFollowView(items, followedIds, nowMs, catalog = [])`：标题优先取本周 `items`，缺失时取 `catalog`（并携带该目录条目用于打开详情），再回退 `作品 #<id>`；保留 `nextItem` 与「本周无待播」排序逻辑不变。
- `src/App.tsx` 把 `data.catalog` 传给 `Sidebar` → `FollowPanel`；`FollowPanel` 中本周无排期的已追作品行可点开目录详情（复用 `DetailDialog` 的 `CatalogItem` 模式），取消追番按钮仍并列不嵌套。

## 6. 视觉与可访问性约束

遵循 endfield-ui：纸底/墨色/酸黄 `#FFFA00`、细线分区、`//` 眉标、切角＝可点击、无圆角/阴影/渐变/发光、触控目标 ≥44px、`prefers-reduced-motion` 静止。分组行与本周行保持同一列宽与切角语义；无横向溢出（390/720/1440 三档）；`aria-pressed` 与 `aria-label` 沿用现有 `FollowButton` 契约。

## 7. 验收要点

- 后端：`anilist` 目录查询与 `transformSchedule` 单测（含降级、去重、中文化、schema 校验与不变量）。
- 前端：`shared/ui-state.js` / `shared/follows.js` 单测；E2E 覆盖「搜索本季已完结无排期作品命中」「单独分组与本周结果顺序」「点开详情首行本周无排期 + 中文简介」「追番后在我的追番显示中文名 + 本周无待播」「类型筛选联动」「空态判定」「离线 HTML 同样可搜」。
- 交付：重建 `番剧时间表.html` 并核验内联目录、主标题零假名、中文简介覆盖率；全量 `npm run verify` 与 `npm run test:e2e` 通过。
- 文档与自动化：更新 `README.md`、`docs/runbook.md`；同步每季补译任务的扫描范围说明。
