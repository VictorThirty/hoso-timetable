# 放送表：个人当季新番时间表设计

文档版本：1.1（评审补全版）
日期：2026-12-19
状态：待确认。本文件只描述要建什么、边界与验收口径；不是实现计划，也不授权开始编码、测试或安装。

修订记录：

- v1.0：初稿（本机常驻小站、AniList + bangumi-data、endfield-ui 界面方向）。
- v1.1：按两份独立评审（工程完整性 5/10、产品与界面 6.5/10）补全数据口径、状态机、可靠性、Windows 常驻、无障碍、移动端、动效、测试与运维边界。

---

## 1. 意图、成功标准与范围

### 1.1 意图

给自己一个人用的当季新番每周放送表，运行在这台 Windows 电脑上，登录后自动在后台常驻。打开 `http://127.0.0.1:8787` 就能看到本周一至周日每天更新什么、下一部几点播；页面内可以手动更新数据，服务端每天北京时间 04:00 自动更新，错过时间在开机或唤醒后补刷。

**我理解它成功的样子**：不用维护数据文件，打开就能看到准确的北京时间排期；中文名可读，状态、倒计时和出处真实；电脑重启后服务仍在后台；视觉有终末地式的工业编排感，但不是游戏素材拼贴，也不是 AI 味卡片网格。

### 1.2 用户任务脚本（验收锚点）

| 编号 | 用户脚本 | 通过条件 |
| --- | --- | --- |
| T1 | 打开页面看“今天更新什么、下一部几点播” | 缓存就绪时，1440×900 首屏不滚动能看到完整标题、今日看板、七日轨，以及至少 1 条完整放送行；LCP ≤ 1.5 秒（本机）；看板显示北京时间、今日星期与“下一部”或“正在播出”/“本周更新已全部播出。”句。 |
| T2 | 搜一部作品，打开详情，再回到原处 | 输入关键词后结果来自全周、每行带星期；点任一行打开详情，显示中文名、原名、封面或占位、评分/集数/本周播出、简介或“暂无简介。”；按 Esc 或点关闭后焦点回到原触发行的按钮；筛选状态不变。 |
| T3 | 切到另一天继续看 | 点七日轨任意一天，选中列变为当前态、列表标题和行更新为该日、计数更新；今天标记仍留在真正的今天列；当天无更新时有完整空态与下一步动作。 |
| T4 | 确认数据新鲜度并手动更新 | 看板/侧栏可确认上次更新与下次 04:00 自动更新；点命令栏唯一“更新数据”按钮，弹窗显示进度；成功后主界面刷新、给出更新后的真实条数反馈；失败时旧数据保留并出现黄旗提示与可重试入口。 |

### 1.3 目标、非目标与反向目标

**目标**

- 按北京时间展示本周有放送的非成人动画，包含当季新番、跨季续播/分割下半与长期连载；今天高亮并默认选中今天。
- 每行显示北京时间、话数、中文名、原名、封面、类型、评分、状态/倒计时；支持全周搜索、类型筛选与详情弹窗。
- 站内手动刷新（单入口流程）；服务端每天 04:00（`Asia/Shanghai`）自动刷新，休眠/关机错过后补刷；失败保留旧缓存并提示。
- 浅色/深色两套主题；375 / 768 / 1440 可用；键盘、读屏与“减少动态效果”可用。
- 当前 Windows 用户登录后自动在后台运行；支持安装、状态、停止/启动、升级回滚、卸载，不需要管理员权限。

**非目标**

- 不做账号、登录、多人协作、评论、收藏、追番进度、提醒推送、播放源/下载链接。
- 不做手动编辑番剧数据、历史季度浏览、移动 App、小程序、浏览器扩展、远程访问后台。
- 不做多标签同步（另一个标签页只会在自己的下一次操作/刷新时更新，不要求实时广播）。

**反向目标（出现即失败）**

- 展示假数据、编造编号/计数、保留“示例/占位”文案。
- 第三方失败时页面空白、覆盖旧缓存，或浏览器直接请求 AniList/bangumi-data。
- 非单一强调色、圆角卡片堆叠、霓虹/紫渐变、发光、弹跳、持续装饰动画、假百分比进度。
- 04:00 按 UTC 写死、用本地时区 getter 计算“今天/本周”；`localStorage` 或界面显示与真实数据不符。
- 后台程序只在终端可见时工作；每次开机都要手动启动；安装需要管理员权限或改系统级配置。
- 自动更新失败后静默、无限重试刷爆第三方或被恶意网页反复触发。

---

## 2. 业务规则与范围口径

### 2.1 收录范围

- **放送行（item）** = 本周时间窗 `[周一 00:00, 下周一 00:00)`（北京时间）内的一条 AniList `airingSchedule` 记录，且其 `media.type === 'ANIME'`、`media.isAdult === false`。
- **不限开播季度**：包含当季新番、上一季跨到本周的续播/分割下半、长期连载。AniList 的 `season` 是“开播季”，若只按当季过滤会在 1 月、4 月、7 月、10 月漏掉仍在播的作品，因此筛选依据是“本周有放送记录”，而不是 `media.season`。
- **不限 `format`**：TV、TV_SHORT、ONA、OVA、SPECIAL、MOVIE、MUSIC 只要出现在本周 `airingSchedules` 都保留；界面显示对应中文格式，未知值原样显示。
- **不限 `status`**：有本周放送就显示；详情显示真实状态。
- 先过滤（`type`、`isAdult`）再计数；前端不提供成人内容开关。
- 同一作品本周有多条放送（连播多集、特别篇等）时**每条各占一行**，不合并、不吞掉；详情按 `mediaId` 打开同一作品。
- `episode` 可以为 `null` 或 `0`，不能因此丢弃记录：`null` 显示“集数未定”，`0` 显示“第 0 话”，正数显示“第 N 话”。

### 2.2 计数口径（所有数字必须可回算）

| 字段 | 定义 | 界面叫法 |
| --- | --- | --- |
| `items.length` / `weekTotal` | 本周符合条件的放送记录条数（含同一作品多条） | “本周 N 条更新”；列表结果数也用“条” |
| `weekMediaTotal` | `items` 中不同 `mediaId` 的数量 | 仅用于健康检查/契约不变量，界面不重复展示 |
| `dayCounts[7]` | 周一至周日每天的 `items` 条数；`sum === weekTotal` | 七日轨每格“N 条” |
| `seasonTotal` | `seasons[]` 中各季 `Page.media(season, seasonYear, type: ANIME, isAdult: false)` 按 ID 去重后的总数 | “当季开播 N 部”（只指在这些季度开播的作品，不含更早的长期连载） |
| 当前选中日结果数 | 当前模式（按日或搜索）、当前类型筛选后的 `items` 数 | 列表标题旁“N 条” |
| `pastCount` / `upcomingCount` | 按 `now` 与 `airingAt` 比较的已开播/未开播记录数；仅用于看板真实进度与空态判断 | “本周已播 N / M 条” |

不变量：`dayCounts` 之和 = `weekTotal` = `items.length`；`weekMediaTotal` = 不同 `mediaId` 数；所有 `airingAt` 落在 `[weekStartEpoch, weekEndEpoch)`；每条 `weekday/date/time` 与 `airingAt` 的北京时间换算一致。

### 2.3 时区、周、季度与边界

- 全部计算以 `Asia/Shanghai`（UTC+8，无夏令时）为准。`server/lib/time.js` 是唯一的北京时间换算模块；禁止在业务代码使用本机时区的 `getHours()`、`getDay()`、`toLocaleDateString()`（不传时区）等。单测必须在 `TZ=UTC` 与 `TZ=America/New_York` 下通过。
- 周：周一 00:00 到下周周一 00:00，半开区间 `[start, end)`。`weekStartEpoch` 是北京时间周一 00:00 对应的 Unix 秒；`weekEndEpoch = weekStartEpoch + 7×86400`。
- **AniList 取数边界**：`airingAt_greater` 是严格大于，传给 AniList 的值用 `weekStartEpoch - 1`，`airingAt_lesser` 用 `weekEndEpoch`；转换阶段再严格按 `weekStartEpoch <= airingAt < weekEndEpoch` 过滤。
- 当季：`seasons[]` 取 `weekStartDate` 与 `weekEndDate` 所在季度的并集（按时间顺序去重）。非跨季周一项；跨季周两项，例如 `2026-12-28` 所在周为 `[FALL 2026, WINTER 2027]`。`seasonLabel = "2026 秋"` 或 `"2026 秋 → 2027 冬"`；`seasonLabelEn = "FALL 2026"` 或 `"FALL 2026 → WINTER 2027"`。
- `isoWeekYear` 与 `weekNumber` 用 `weekStartDate` 的 ISO 周（周一开始、含该周周四的周年）；例如 `2026-12-28` 所在周是 2026-W53，不是 2027-W01。
- `weekDays[7]` 从 `weekStartDate` 起依次生成；`label` 用 `MM.DD`，`date` 用 `YYYY-MM-DD`。
- 下一个自动刷新点 `nextRefreshAt` = 严格晚于当前时刻的下一个北京时间 04:00（当天 04:00 之前是当天，04:00 及以后是次日；恰为 04:00:00.000 时取次日 04:00）。
- 边界时刻矩阵（缓存默认指上一次成功生成的北京时间 04:00 快照）：

| 输入（北京时间） | 当前周 | 最近 04:00 边界 | 判定与动作 |
| --- | --- | --- | --- |
| 周日 12.20 23:59 | 12.14–12.20 | 12.20 04:00 | 缓存满足边界且周一致 → 正常展示；`nextRefreshAt` = 12.21 04:00 |
| 周一 12.21 00:00 | 12.21–12.27 | 12.20 04:00 | 边界满足但 `cache.weekStartDate !== 当前周一` → `isStale=true`，立即补刷（周切换） |
| 周一 12.21 03:59 | 12.21–12.27 | 12.20 04:00 | 00:00 已触发刷新；`nextRefreshAt` = 12.21 04:00；若 00:00 已成功，04:00 仍再刷一次（周一两次刷新为预期） |
| 周一 12.21 04:00 | 12.21–12.27 | 12.21 04:00 | 定时刷新触发；成功后 `nextRefreshAt` = 12.22 04:00 |
| 周四 12.31 23:59 至周五 01.01 00:00 | 12.28–01.03（同一周） | 12.31 04:00 → 01.01 04:00 未到 | 不触发周切换；客户端把“今天”更新为 01.01 周五；`seasons` 仍为两季，W53 |
| 周一 2027.01.04 00:00 | 01.04–01.10 | 01.03 04:00 | 周切换，立即补刷；`seasons=[WINTER 2027]`，W01 |

### 2.4 播出状态与倒计时

以 `now`（已校正服务器偏移的毫秒时间戳）和 `start = airingAt × 1000` 计算；`end = start + (duration > 0 ? duration : 30) × 60 000`（`duration` 单位分钟，缺失/非正数回退 30 分钟，并在文档与类型注释中注明）。

| 条件 | 状态 | 行右侧显示 | 辅助技术描述（不含秒） |
| --- | --- | --- | --- |
| `now < start - 3600s` | 未播 | 小字“距开播” + `HH:mm:ss`；超过 24 小时显示 `N天 HH:mm:ss` | “将于 HH:mm 播出” |
| `start - 3600s <= now < start` | 即将开始 | 黄底 `.ef-state.is-alert`“即将开始” + 倒计时 | “即将开始” |
| `start <= now < end` | 正在播出 | 黄底 `.ef-state.is-alert`“正在播出” + “剩余 mm:ss”（随 `now` 更新，可 `aria-hidden`） | “正在播出” |
| `now >= end` | 已播出 | 虚线框 `.ef-state.is-draft`“已播出”（文字与虚线用 `--ef-ink-2`，不用低对比 `--ef-rule`） | “已播出” |

- 边界精确：`now === start` 进入“正在播出”；`now === end` 进入“已播出”；`now === start - 3600s` 进入“即将开始”。
- 客户端使用单一 `useNow`（对齐到整秒的 `setTimeout`；`visibilitychange` 回前台立刻重算）并通过 `offset = Date.parse(serverNow) - 收到响应时的本地时间` 校正本机时钟偏差；显示标签统一写“北京时间”，不用有歧义的 `CST`。
- 倒计时秒数不进 `aria-live`、不进行按钮可访问名；状态种类翻转时由全局隐藏 `role="status"` 报一次（如“19:30 的作品已开始播出”）。行高与列宽固定（等宽数字 `tabular-nums`），状态变化不引起跳动。

### 2.5 “下一部 / 正在播出”与看板回退

- **下一部**：所有 `start > now` 的 item 按 `airingAt` 升序、再按 `mediaId`、`airingId` 排序取第一条（全周范围，不限今天）；标注星期与日期（今天/明天或 `周六 12.19`）。正在播出的不进入“下一部”。
- 若没有未来场次但有 `start <= now < end` 的 item：“下一部”位置显示“正在播出”及最早结束的一条，附加“剩余 mm:ss”。
- 若既无未来也无正在播出：显示完整句“本周更新已全部播出。”；若本周从一开始就没有记录：显示“本周没有记录到放送。”
- 侧栏“接下来播出”取前 5 条未来场次（含卡片中的下一部时为卡片 + 后续 4 条）；没有未来时若有正在播出则列出正在播出（最多 2 条），否则空态句。看板与侧栏共用同一选择函数，测试同一组边界。

### 2.6 去重、排序与文案回退

- 每条 item 以 `airingId`（AniList `AiringSchedule.id`）为唯一键；同 `airingId` 重复只保留一条。不同 `airingId` 即使同作品同一时刻也各自保留。
- 稳定排序：`airingAt` 升序 → `mediaId` 升序 → `episode`（`null` 排后）→ `airingId` 升序。切日/搜索不改变该相对顺序；搜索模式下每行带星期标签。
- 中文名：`title = bangumi.zh-Hans[0] || media.title.native || media.title.romaji || media.title.english || "未命名作品 #<mediaId>"`。`titleFromBangumi` 标记是否来自 bangumi-data。
- `aliases`：bangumi-data 中其余的 `zh-Hans`、`zh-Hant` 翻译（去空、去重、去掉与 `title` 相同的项，上限 20 个）；搜索字段 = `title + titleNative + titleRomaji + titleEnglish + aliases`。
- 副标题去重：详情/行内原名若与 `title` 相同则不再重复显示。
- 简介：去 HTML 标签、解码常见命名与数字实体、压缩空白、去首尾空白；截断至 2000 个 Unicode 码点并加“…”；为空时详情写“暂无简介。”。
- 评分：`averageScore` 为 0–100，界面写“84 / 100”；为空写“暂无评分”。不换算成十分制，避免刻度混淆。
- URL 白名单：只接受 `http:`/`https:`；`cover` 还必须主机属于 `*.anilist.co`（否则置空）；`siteUrl` 固定由 `https://anilist.co/anime/<id>` 生成；`bangumiUrl` 只在真实 ID 为纯数字时生成 `https://bgm.tv/subject/<id>`；`officialSite` 不合格置空。前端不再拼接未知来源 URL。

---

## 3. 已选方案与边界

### 3.1 方案对比

| 方案 | 做法 | 取舍 | 结论 |
| --- | --- | --- | --- |
| A. 本机常驻小站 | 一个 Node 程序在本机提供页面、接口、缓存和定时任务；登录后后台启动；看门狗巡检 | 零部署成本、手动更新不需口令、数据留本机；电脑关机/未登录时打不开 | **已选** |
| B. 常在线小主机 | 同程序部署到云服务器或常开小主机 | 手机/外部可访问、04:00 不依赖本机；需部署并可能付费 | 未选 |
| C. 静态站 + GitHub Actions | 云端 04:00 生成 JSON，静态托管，Worker 触发手更 | 电脑关机也能更新；需仓库、令牌、额外中转 | 未选 |

### 3.2 选定方案的边界与前提

- 只服务当前 Windows 用户的交互式登录会话；电脑关机、未登录或用户注销时网站不可访问、定时不执行，下次登录由启动检查补刷。
- 默认只监听 `127.0.0.1:8787`，不暴露局域网/公网；因此默认手动更新不需要管理口令。
- 前提：本机可直连 `https://graphql.anilist.co` 与 `https://cdn.jsdelivr.net`（后者失败有本地快照）；Node ≥ 20.19；磁盘至少 250 MB 可用。`npm run doctor` 在安装前/故障时验证这些前提。
- 不唤醒睡眠中的电脑：看门狗在唤醒后 10 分钟内补刷；关机则开机补刷。
- 代码目录后续移动或重命名后需重新执行安装脚本；数据与运行文件默认已移出桌面目录，放在 `%LOCALAPPDATA%\HosoTimetable`。

---

## 4. 数据、刷新与接口设计

### 4.1 数据源与抓取策略

**A. AniList GraphQL（主数据，唯一致命依赖）**

1. **本周放送（一次查询带完整 media）**：分页 `perPage: 50`，按 `TIME` 排序取 `airingSchedules(airingAt_greater: $fromInclusive, airingAt_lesser: $toExclusive)`，每条直接带 `id mediaId episode airingAt` 与 `media { id idMal type isAdult title{romaji native english} coverImage{extraLarge large} siteUrl description(asHtml:false) genres episodes duration format status averageScore popularity season seasonYear startDate{year month day} studios(isMain:true){nodes{name}} }`。转换时过滤 `media` 为空、非 `ANIME`、`isAdult === true` 的记录。
2. **当季开播数**：对 `seasons[]` 每项分页取 `Page.media(season, seasonYear, type: ANIME, isAdult: false, sort: [POPULARITY_DESC]) { id }`，按 ID 去重计数；它只产出 `seasonTotal` 与 ID 集合，不参与列表过滤。
3. 分页到 `hasNextPage === false` 或达到 10 页上限；达到上限仍未结束视为 `payload_too_large` 失败，防止无限翻页。
4. 失败处理：任何致命页面失败 → 本次刷新失败，保留旧缓存。若 `airingSchedules` 原始记录数为 0（跨页合计），视为 `empty_schedule_payload` 异常（全年每周都有放送，0 条说明上游/查询异常），不覆盖缓存；若原始记录 > 0 但过滤后为 0，才视为合法空周。

**B. bangumi-data（中文名与链接，可降级依赖）**

- 版本由 lockfile 钉住（当前查得 `0.3.241`，实际以安装时 lockfile 为准）；远端 URL 使用同一版本：`https://cdn.jsdelivr.net/npm/bangumi-data@<version>/dist/data.json`，不用 `@latest`。
- 本地快照：`node_modules/bangumi-data/dist/data.json`，随安装包存在。
- 远端缓存：`<DATA_DIR>/cache/bangumi-data-<version>.json` 和 `bangumi-data.meta.json`（含 `etag`、`fetchedAt`）。缓存未满 24 小时且有效则直接用；过期时带 `If-None-Match` 条件请求，200 校验后替换、304 续期；任何失败依次回退远端旧缓存 → 本地快照 → 不补充中文名。整个 bangumi 失败不使刷新失败，只记 `sources.bangumiData.mode = cache|bundled|none` 与耗时。
- 匹配顺序：① `sites[]` 中 `site` 忽略大小写为 `anilist` 的 ID（实际键为 `aniList`）与 `media.id` 精确匹配；② 否则用规范化标题（NFKC、小写、去空白与标点符号）在原名、`titleTranslate.en`、`titleTranslate.zh-Hans/zh-Hant` 的索引中查找，**仅当候选唯一属于同一作品时命中**；多候选或零候选视为未命中，保留原名回退。记录 `idHits`、`titleHits`、`unmatched`，不猜测、不模糊匹配。
- 安全与体积：响应体上限 12 MB、只接受 JSON；校验顶层 `items` 为数组且元素有 `title`/`sites` 基本形状；不执行其中任何内容。许可证 CC-BY-4.0，署名写入页脚、README 与 `THIRD-PARTY-NOTICES.md`。

### 4.2 数据契约（`schemaVersion: 1`）

- `shared/schedule.schema.json` 是人读的契约文件（JSON Schema 2020-12）；运行期用 Ajv 8 校验缓存文件、刷新结果与测试夹具。校验失败按损坏缓存处理。
- 存储文件 `schedule.json`：`{ schemaVersion: 1, meta, items }`。API 响应在此之上附加运行期字段 `nextRefreshAt`，以及 `meta` 内的 `isStale / lastAttemptAt / lastError / refreshing / authRequired` 和顶层 `serverNow`。

**`meta` 必填与可空**

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `generatedAt` | ISO 8601 UTC 字符串 | 是 | 上次成功写入缓存的时刻 |
| `nextRefreshAt` | ISO 8601 UTC 字符串 | 是（API 重算） | 严格晚于当前时刻的下一个北京时间 04:00；API 响应时重算，不信任缓存中的旧值 |
| `seasonLabel` / `seasonLabelEn` | string | 是 | 如“2026 秋”“FALL 2026”；跨季周用 `→` 连接 |
| `seasons` | `[{season: WINTER\|SPRING\|SUMMER\|FALL, seasonYear:int}]` | 是 | 1 或 2 项，按时间顺序 |
| `weekStartDate` / `weekEndDate` | `YYYY-MM-DD` | 是 | 周一与周日（北京时间） |
| `weekStart` / `weekEnd` | ISO 8601 UTC 字符串 | 是 | 对应北京时间周一 00:00 与下周一 00:00 |
| `isoWeekYear` / `weekNumber` | int / int | 是 | 例：2026 / 53 |
| `weekDays` | 7 项 `{weekday:1..7, en, zh, short, date, label}` | 是 | `weekday` 1=周一；`label` 为 `MM.DD` |
| `dayCounts` | 7 个非负整数 | 是 | 周一至周日；和 = `weekTotal` |
| `seasonTotal` / `weekTotal` / `weekMediaTotal` | 非负整数 | 是 | 见 §2.2 |
| `refreshTimezone` / `autoRefreshTime` | `"Asia/Shanghai"` / `"04:00"` | 是 | 固定值，供界面与检查 |
| `sources.anilist` | `{ endpoint, fetchedAt, requests }` | 是 | `requests` 为本次实际请求数（含重试） |
| `sources.bangumiData` | `{ mode, version, fetchedAt\|null, matchedBy:"id"\|"title"\|"mixed"\|"none", idHits, titleHits, unmatched, fallbacks:{remote, cache, bundled} }` | 是 | 降级信息 |
| `isStale` | boolean | API 附加 | `cache.weekStartDate !== 当前北京时间周一日期`；无缓存时不存在 |
| `lastAttemptAt` | ISO 字符串 \| null | API 附加 | 最近一次刷新尝试时刻（来自 `status.json`） |
| `lastError` | `{code, message}` \| null | API 附加 | 仅当最近一次尝试失败且其 `attemptedAt >= generatedAt` 时提供；成功后清空 |
| `refreshing` | boolean | API 附加 | 当前是否有刷新单飞在执行 |
| `manualCooldownSec` | int（0–10） | API 附加 | 当前仍不可手动刷新的剩余秒数；0 表示可点；由服务端按上次手动 `POST` 时间算出，供弹窗打开前判断（429 时仍以 `retryAfterSec` 为准） |
| `manualRefreshAvailableAt` | ISO 字符串 \| null | API 附加 | `manualCooldownSec > 0` 时的手动可更新时间；否则 null |
| `authRequired` | boolean | API 附加 | 仅当 `HOST` 非回环或设置了 token 时为 true |

**`items[]` 字段**

| 字段 | 类型/可空 | 说明 |
| --- | --- | --- |
| `airingId` | int，必填 | AniList AiringSchedule.id；列表 key |
| `mediaId` | int，必填 | AniList media.id |
| `idMal` | int \| null | 保留备用，不直接展示 |
| `title` / `titleNative` / `titleRomaji` | string（后两者可空字符串） | 展示名与原名；`title` 必有非空回退 |
| `titleEnglish` | string \| null | 可空 |
| `aliases` | string[] | 搜索用别名，最多 20 |
| `titleFromBangumi` | boolean | 是否命中 bangumi-data 中文名 |
| `cover` | https URL \| null | 仅 `*.anilist.co`；缺失/失败用占位 |
| `siteUrl` | https URL | `https://anilist.co/anime/<mediaId>` |
| `bangumiId` / `bangumiUrl` | string \| null / https URL \| null | 只在真实匹配到数字 ID 时存在 |
| `officialSite` | http/https URL \| null | 来自 bangumi-data，白名单过滤后 |
| `genres` | string[] | 类型中文名；未收录的保留英文原文；去重、保序 |
| `averageScore` | 0–100 整数 \| null | 原值 |
| `episodes` / `duration` | 正整数 \| null | 总话数 / 单集分钟 |
| `format` / `status` | string \| null | AniList 枚举或原值 |
| `premiereSeason` / `premiereYear` / `startDate` | enum \| null / int \| null / `YYYY-MM-DD` \| null | 开播季与开播日，详情用 |
| `studios` | string[] | 主要制作公司；空数组表示未标注 |
| `description` | string | 清洗后纯文本，≤ 2000 码点，可空串 |
| `airingAt` | int（Unix 秒） | 本周场次开播时刻 |
| `episode` | int \| null | 本周话数；`null`/`0` 合法 |
| `weekday` / `date` / `time` | 1..7 / `YYYY-MM-DD` / `HH:mm` | 服务端按北京时间从 `airingAt` 算出 |

不做 `coverColor` 字段：避免被拿去铺底或做光晕，破坏单一强调色。

### 4.3 刷新状态机与接口契约

**服务端状态**（由“是否有有效缓存 + 当前刷新/失败状态”推导，不单独持久化枚举）

| 状态 | 条件 | GET `/api/schedule` | POST `/api/refresh` | 说明 |
| --- | --- | --- | --- | --- |
| 空：首次载入 | 无有效缓存，刷新进行中（含启动/周切换触发） | `202 {status:"preparing", message, runId, serverNow}` | 加入同一单飞，完成后 200/502 | 页面进入“正在准备第一份数据”并轮询 |
| 空：失败 | 无有效缓存，最近尝试失败且无刷新进行中 | `503 {error:{code,message,runId,attemptedAt}}`（`attemptedAt` 来自 `status.json.lastAttemptAt`） | 可重新发起刷新，成功 200/失败 502 | 页面显示错误面板与重试，并显示上次尝试时间 |
| 就绪 | 有有效缓存（周一致、04:00 边界满足或未到） | `200 {meta, items, serverNow}`；`refreshing` 可能为 true | 冷却允许则刷新；进行中则加入单飞 | 正常展示 |
| 过期 | 有有效缓存但 `isStale` 或边界未满足 | `200`；`meta.isStale` / `refreshing` / `lastError` 如实返回 | 同上 | 页面按优先级显示黄旗提示，旧数据仍可浏览 |
| 损坏自愈 | 缓存校验失败 | `202`（已转入首次载入）并异步刷新 | 同左 | 旧文件改名隔离，记录日志 |

- **单飞与锁**：进程内 `refreshInFlight` Promise 保证同一时刻只跑一个刷新；任何触发者（启动、定时、看门狗、手动、CLI 通过 HTTP）共享。跨进程用 `<DATA_DIR>/refresh.lock`（`wx` 创建，写 pid/时间/runId；超过 120 秒或 pid 不存活视为陈旧锁可抢占）。CLI 先探测健康接口，若发现本服务在跑则改为调用其 `POST /api/refresh`，不直接写缓存。
- **手动冷却**：仅针对成功或失败的手动 `POST`，同一服务进程内 10 秒冷却；冷却中返回 `429` + `retryAfterSec` + `Retry-After` 头。定时/看门狗/CLI 不受手动冷却限制，但仍受单飞与退避上限约束。
- **请求超时**：服务端 `requestTimeout = 90s`、`headersTimeout = 15s`、`keepAliveTimeout = 5s`，保证最长 55 秒的刷新能在一次 POST 内返回；前端刷新请求不额外截断（依赖服务端 90 秒）。
- **错误对象**统一 `{ error: { code, message, runId, attemptedAt?, retryAfterSec? } }`；`message` 为中文可读句，`code` 见 §4.5；`attemptedAt` 用于无缓存失败（503）或在首次刷新期间点的重试（502），给错误面板显示上次尝试时间；`retryAfterSec` 仅 429；不返回堆栈或原始响应体。

**接口清单**

| 方法与路径 | 成功 | 失败/边界 |
| --- | --- | --- |
| `GET /api/schedule` | 200 `{meta, items, serverNow}` | 202 preparing；503 no cache & failed；500 内部错误 |
| `POST /api/refresh` | 200 同 GET | 429 cooldown（`retryAfterSec`）；401 token 缺失/错误（仅 `authRequired`）；403 跨站/坏 Host；415 非 `application/json`；502 刷新失败（保留旧缓存）；409/423 锁冲突超过 2 秒 |
| `GET /api/health` | 200（应用存活即返回） | 无 |
| 其他 `/api/*` | — | 404 JSON `{error:{code:"not_found",...}}`，不回退 `index.html` |
| 其他 GET（非 `/api`） | 200 `index.html`（SPA） | `dist/index.html` 不存在时 503 文本说明需先构建；开发 API 模式除外 |

`/api/health` 响应字段：`app: "hoso-timetable"`、`version`（来自 `package.json`）、`pid`、`port`、`host`、`startedAt`、`uptimeSec`、`dataDir`、`cache:{state:"ok"|"missing"|"corrupt", generatedAt, weekStartDate, isStale}`、`boundarySatisfied`、`refreshing`、`refreshStartedAt`（正在刷新时的开始时刻 ISO；否则 null）、`refreshRunId`（正在刷新时的 runId；否则 null）、`nextRefreshAt`、`lastAttempt:{at, ok, error}|null`、`sourceMode:{anilist, bangumiData}`。看门狗、安装脚本和 doctor 都以 `app` 身份字段确认“这是我们自己的服务”，不能只看端口有 200；挂死判断只读 `refreshStartedAt`，不读完成时间 `lastAttempt.at`。

- `POST /api/refresh` 请求体固定为 `{}` 且 `Content-Type: application/json`；`authRequired` 时额外要求 `Authorization: Bearer <token>`。
- `GET /api/schedule` 的 `meta.nextRefreshAt` 每次按当前时刻重算，`isStale`/`lastError`/`manualCooldownSec`/`manualRefreshAvailableAt` 也按当前时刻与缓存、内存冷却状态组合；`POST /api/refresh` 成功后返回的 payload 也带同组运行期字段（手动冷却即为 10）。

### 4.4 缓存、状态文件、锁与自愈

- 目录（默认 `%LOCALAPPDATA%\HosoTimetable`，可用 `HOSO_DATA_DIR` 覆盖）：
  - `data/schedule.json`（有效缓存）
  - `data/status.json`（最近尝试状态与退避）
  - `data/refresh.lock`、`data/*.tmp-*`
  - `cache/bangumi-data-*.json`、`cache/bangumi-data.meta.json`
  - `logs/server.log`（+`server.log.1`）、`logs/watchdog.log`、`logs/install.log`
  - `runtime/node-<version>-<hash8>.exe`（复制来的 Node）
  - `launcher/`（生成的隐藏启动脚本）、`config.json`、`install-state.json`
- **原子写**：同目录写临时文件 → `fsync` → 关闭 → `rename` 覆盖目标；Windows 上 `rename` 遇 `EPERM/EACCES/EBUSY` 按 50/150/400 ms 重试 3 次；失败保留旧文件并记录错误。启动/刷新前清理超过 10 分钟的残留 `*.tmp-*`。
- **`status.json`**：`{schemaVersion, lastAttemptAt, lastOk, lastError:{code,message}|null, lastSuccessAt, trigger, runId, durationMs, attempts, targetKey, nextAttemptAt}`；其中 `targetKey = "<weekStartDate>|<最近待满足的04:00边界或周切换>"`，看门狗/退避据此判断当前目标是否已成功。与缓存分别原子写；接口只在 `lastOk === false && lastAttemptAt >= generatedAt` 时暴露 `lastError`。任何成功刷新写 `lastOk:true,lastError:null`，并清空 attempts。
- **加载校验**：读取 `schedule.json` → JSON 解析 → Ajv 校验 → 额外不变量（§2.2）→ 通过才进内存。失败时记录 `cache_corrupt`，将文件改名为 `schedule.corrupt-<yyyyMMdd-HHmmss>.json`（改名失败则保留并记录，不删除），视为无缓存并触发刷新；不可把部分数据交给前端。
- **缓存不覆盖原则**：只有抓取、转换、校验、写盘全部成功才更新 `schedule.json`；任何致命失败只更新 `status.json`。

### 4.5 外部请求可靠性与错误分类

- **统一 `fetchJson`**：Node 内置 `fetch`（配置了代理时用 `undici.ProxyAgent` 作为 dispatcher）：
  - 每请求超时取 `min(15000ms, 剩余整轮预算)`；整轮刷新预算 `55 000ms`（`AbortController` 总截止），到点中止并记 `budget_exceeded`。
  - 请求头带 `Accept: application/json`、`User-Agent: HosoTimetable/<version>`；GraphQL 用 `POST` + `Content-Type: application/json`。
  - 响应体按上限读取（AniList 单页 2 MB、bangumi-data 12 MB），超限 `payload_too_large`；校验 `Content-Type` 含 `json`；`JSON.parse` 失败 `bad_payload`。
  - GraphQL 返回 200 但 `errors` 非空 → `graphql_errors`（不重试）；缺少 `data.Page` → `bad_payload`。
  - 重试仅适用于网络错误、超时、HTTP 429、HTTP 5xx：最多 3 次尝试，基础延迟 1.5s、3s，各加 0–250ms 抖动；429 存在 `Retry-After`（秒数或 HTTP 日期）时取 `min(Retry-After, 10s, 剩余预算)`；所有重试受整轮 55s 预算约束，预算不足则不重试直接失败。
  - 页数上限 10 页/查询；`airingSchedules` 每页 50、`media` 每页 50，与 AniList 的 30 次/分钟限流（当前降级值）留有余量：一次普通刷新约 6–9 个请求，最坏重试仍不超过 18 个。
- **代理**：`HOSO_HTTPS_PROXY` 或标准 `HTTPS_PROXY`/`https_proxy` 存在且非空时启用 `undici.ProxyAgent`；日志与错误只写“已启用代理”，不写带凭据的 URL。未配置代理时直连；`npm run doctor` 输出是否启用。
- **时钟**：刷新请求读取响应 `Date` 头与本地时钟比较；偏差 > 5 分钟仅告警并写入 health/日志（不擅自改系统时间）；客户端偏移校正见 §2.4。`doctor` 会显式提示本机时钟偏差风险。
- **错误码分类**（服务端内部 `RefreshError.code`，API/UI 映射为中文）：

| code | 触发 | 是否重试 | 默认中文提示 |
| --- | --- | --- | --- |
| `network_unreachable` / `dns_error` / `tls_error` | 连接失败/解析失败 | 是（受预算） | “无法连接数据源，请检查网络或代理。” |
| `timeout` / `budget_exceeded` | 单请求/整轮超时 | 单请求超时重试；整轮不重试 | “数据源响应超时，已保留上次缓存。” |
| `rate_limited` | HTTP 429 或限流错误 | 是（按 Retry-After） | “数据源限流，请稍后再试。” |
| `upstream_5xx` | 500–599 | 是 | “数据源暂时不可用，请稍后再试。” |
| `graphql_errors` | 200 且 `errors` 非空 | 否 | “数据源返回错误，已保留上次缓存。” |
| `bad_payload` / `payload_too_large` | 非 JSON/字段缺失/超限 | 否 | “数据源返回了无法识别的数据，已保留上次缓存。” |
| `empty_schedule_payload` | `airingSchedules` 原始 0 条 | 否 | “数据源返回了空的排期，已保留上次缓存。” |
| `cache_io` | 写缓存/状态失败 | 否 | “无法写入本机数据目录，请运行诊断。” |
| `lock_busy` | 跨进程锁 2 秒内未获得 | 否 | “已有另一个更新正在进行。” |
| `auth_failed` | 非本机模式口令错误 | 否 | “管理口令不正确。” |

- `doctor` 的连通性检查分别请求 AniList 极简查询（`Page(perPage:1){media(id:1){id}}`）与 jsDelivr 的 `bangumi-data` 元数据/HEAD，测延迟并输出“直连/代理”。不输出令牌。

### 4.6 定时刷新、补刷与看门狗

- **04:00 定时**：不引 `node-cron`，用纯函数 `getNextRefreshAt(now)` 计算毫秒差，`setTimeout` 自续链；每次触发后重算下一次。`setTimeout` 回调晚于目标时刻（睡眠唤醒等）时，按当前时刻检查是否应刷（目标边界已过且缓存未满足 → 刷），不会补跑多次。
- **看门狗检查**：每 10 分钟（`setInterval`）与每次 `GET /api/schedule` 时做轻量检查：若周不一致，或最近 04:00 边界未满足，且当前未在刷新、当前目标的退避允许，则触发刷新。检查不写盘、不请求外部接口。
- **单目标退避上限**：同一 `targetKey` 的自动触发（定时/看门狗/启动）最多 5 次尝试：`T+0`、`+2min`、`+15min`、`+1h`、`+4h`（之后停止自动尝试，直到下一个 04:00 边界或周切换；手动 `POST` 可随时重试，仍受 10 秒手动冷却）。`targetKey` 变化即重置尝试计数。`status.json` 保存 `attempts`、`nextAttemptAt`、`targetKey`。
- 退避表：第 1 次失败 → `nextAttemptAt = now+2min`；第 2 次 → +15min；第 3 次 → +1h；第 4 次 → +4h；第 5 次 → `null`（本目标停手）。成功 → 清空并更新缓存。
- **进程外监督（Windows）**：主计划任务设 `RestartCount=3`、`RestartInterval=1min`（进程致命错误退出时）；另注册 `HosoTimetable-Watchdog` 计划任务，每 2 分钟运行隐藏健康脚本：HTTP 超时 3s，要求 `app==="hoso-timetable"`；端口无监听且连续 2 次检查失败时调用主启动器拉起服务（登录/刚启动 30 秒宽限期不动作）；拉起动作最多每 2 分钟一次，写 `logs/watchdog.log`。端口被其他应用占用（health 身份不符或不可解析）时只记日志，不杀进程。如果服务进程还在但刷新挂死（`refreshing===true` 且 `now - health.refreshStartedAt > 90 秒`，连续 2 次确认），健康脚本记录告警并请求服务重启，避免单飞永久卡住。
- 进程内 `uncaughtException`/`unhandledRejection` 记录后以非 0 退出，让任务监督接管；`SIGINT`/`SIGTERM` 优雅关闭服务器并释放锁。

### 4.7 配置、路径与优先级

- 优先级（高 → 低）：CLI 参数（`--port`、`--host`、`--data-dir`、`--dev-api`）→ 环境变量（`HOSO_PORT`、`HOSO_HOST`、`HOSO_DATA_DIR`、`HOSO_ADMIN_TOKEN`、`HOSO_HTTPS_PROXY`/`HTTPS_PROXY`）→ `<DATA_DIR>/config.json` → 默认值。
- 默认：`host=127.0.0.1`、`port=8787`；`HOSO_DATA_DIR` 默认 Windows `%LOCALAPPDATA%\HosoTimetable`，其他系统 `$XDG_STATE_HOME/hoso-timetable` 或 `~/.local/state/hoso-timetable`。
- `config.json` 只允许非敏感项：`{ "host": "127.0.0.1", "port": 8787 }`；不保存 token/代理凭据。端口必须是 1024–65535 的整数；非法配置启动失败并给出中文说明与非 0 退出码。
- `HOSO_HOST` 非回环（非 `127.0.0.0/8`、`::1`、`localhost`）且 `HOSO_ADMIN_TOKEN` 为空 → 启动直接失败（退出码 2），不会裸露刷新接口。设置了 token 时，界面 `authRequired=true`，刷新弹窗显示口令输入，仅保存在组件内存，不放 localStorage。
- 开发模式：`npm run dev` 固定 `--port 8788 --data-dir .dev-data --dev-api`，Vite 5173 代理 `/api` 到 `http://127.0.0.1:8788` 且必须写 `changeOrigin: true`（否则 Host 校验 403）；`--dev-api` 模式下 API 的 Host 允许集合额外包含 `localhost:8788` 与 `127.0.0.1:8788`，POST 的 Origin 允许集合额外包含 `http://localhost:5173` 与 `http://127.0.0.1:5173`（仅该 flag 生效，生产模式不存在这些例外）。不触碰生产数据与 8787 端口。
- 生产启动若 `dist/index.html` 不存在：`npm start` 立即以退出码 1 报错“请先运行 npm run build”；开发 API 模式（`--dev-api`）允许没有 `dist`。

---

## 5. 前端与界面规范

### 5.1 视觉方向与变体卡

**Design Direction Note**

- **目的**：单人每天扫一眼的当季放送表。信息密度要高但安静，主轴是“今天看什么、接下来几点播”。
- **调性**：工业 / 广播控制台（Industrial / Broadcast Console）。浅色纸面 + 墨色 + 唯一酸性黄；只用 1px 细线、硬边切角、真实编号/日期/计数与宽体英文标签；不要圆角卡片墙、柔和投影、渐变装饰、霓虹发光。
- **字体**：`Saira Variable`（宽体、几何、拉丁标签与等宽数字，`font-stretch` 112%/125%）+ `Noto Sans SC Variable`（重字重中文标题 + 常规正文），通过 `@fontsource-variable` 自托管；`font-display: swap`。不用 Inter / Roboto / Arial / system-ui 作展示字。
- **记忆点**：首屏超大实心“本周放送”右下压着一行空心 `THIS WEEK`；右侧“今日看板”用巨大两位星期编号（`06`）、北京时间实时钟、黄色倒计时数字块与真实“本周已播 N / M 条”进度；下方七列“七天放送”用真实柱高呈现每日条数，并直接充当切日导航。
- **页面类型**：控制台（单页仪表盘）。首屏大字与看板是控制台的主视觉，不另立展示页；详情弹窗与更新弹窗是辅助层，不构成第三种页面。

**变体卡（三行，三处落点）**

```text
变体：标准（accent yellow #FFFA00 / paper neutral / cut standard / ground contours / density standard / motion full）
主视觉：实心“本周放送”+ 空心 THIS WEEK、今日看板（大星期编号/北京时间/黄色倒计时/已播进度）、七日放送密度轨
页面类型：控制台（单页）；黄色只在下一部倒计时块、选中类型、今日标签、紧急状态/黄旗/提示条上小面积出现
```

- 落点：`<html lang="zh-CN" data-ef-accent="yellow" data-ef-paper="neutral" data-ef-cut="standard" data-ef-ground="contours" data-ef-density="standard" data-ef-motion="full">`；`<body class="ef ef-contours">`；变体不在任何组件内重复定义。
- 选 `full` 的理由：入场只在首次加载播放一次（SPA 之后不重播），主体仍是高频工具，保留编排趣味；减少动态效果下全部关闭。
- **复用的 endfield-ui 资产**：`src/vendor/endfield/endfield.css`、`contours/contour-a.svg`、`contours/contour-b.svg`、`tokens.json`（仅作 token 依据，不打包进页面）、`LICENSE`。`fx.js` / `variant.js` / `dial.js` 不引入：弹窗进出、主题切换、状态反馈用本设计 §5.10 的 React 实现，曲线与时长与 kit 一致；不自行发明新的视觉语法。

### 5.2 颜色、切角、纹理与排版纪律

- **颜色用量**：主色（纸/板）约 60%，墨与文字 30%，酸性黄 < 10%。同屏大面积黄底最多 1 处（看板或下一部的倒计时数字块，小矩形；看板与侧栏同时出现下一部时，只有看板那块用实心黄，侧栏卡片用墨底/纸字或黄线引导）；其余黄仅限：选中类型筛选块（小 chip）、今日小标签、品牌印章（36×36 黄底）、Hero 的 `04:00` 马克笔高亮、不确定进度条（加载/刷新时 24 格中的黄段/黄块）、`.ef-state.is-alert`（仅即将开始/正在播出）、黄旗提示条左侧小旗、toast 左侧 6px 竖条、按钮悬停擦入。选中日期列**不用黄色铺底**，用墨色实底反白（与 kit 的分段选择一致）；七日轨因此不会和下一部卡片争“当前/注意”的含义。三色条只出现两处：页面顶（命令栏下）、详情标题下。
- **红色**只给删除。本产品没有删除操作，界面不出现红色（`--ef-danger` 不使用）。错误、限流、过期一律黄旗 + 墨线。
- **切角 = 可点**：可点的按钮、chips、七日轨列、下一部卡片、关闭按钮都有右下或左下切角，切角用掩码/背景裁切并给文字留 `calc(固定内边距 + var(--ef-cut))` 的空白；不可点的今日看板、列表容器、空态框是直角。`dialog` 面板沿用 kit 的 `ef-panel cut-br` 约定并给底部/右侧操作区同样留出切角空白。圆角一律 0，投影一律不用；唯一“影子”是今日看板右下偏移 10px 的 45° 斜线纹硬块。
- **纹理预算**：等高线只出现在 body 固定背景的右上/左下两片（`ef-contours`）；斜线纹只用于看板硬阴影、空态底、刷新忙碌按钮、kit 弹窗顶带；不额外加噪点、扫描线、网格或渐变光。
- **文案标点**：界面英文标签全大写、宽体、`//` 眉标；英文眉标是中文标题的直译，不用风格词。界面文案不使用中间点 `·`：用 `/`、`│` 或 `—`；日期用 `2026.12.19`，时间用 `19:30`。
- **黄色不是字**：浅色主题中黄只能做填充，上面的字一律 `--ef-on-signal`（深墨色）；深色主题中黄可做填充或“当前位置”细线（`--ef-trace`），不做大段正文颜色。

### 5.3 信息架构与首屏预算

```
┌─────────────────────────────────────────────────────────────────────┐
│ 命令栏（深色，两主题均深）：■放送表 / ANIME TIMETABLE   本周放送  [北京时间 19:00:00] [深色] [更新数据] │
├─────────────────────────────────────────────────────────────────────┤
│ 三色条                                                                 │
│                                                                       │
│  // WEEK 51 / FALL 2026                        ┌─// TODAY / 今日────┐  │
│  本周放送  (实心超大，Saira + Noto 900)          │ 周六   2026.12.19   06 │  │
│                    THIS WEEK (空心描边)          │ 北京时间  19:00:00      │  │
│  当季新番与仍在连载的跨季作品，按北京时间排进这一周。  │ 下一部 周六 12.19 19:30 │  │
│  每天 04:00 自动刷新。                            │ 《作品名》               │  │
│  [查看本周放送 ↓]                                 │ 距开播 [00:42:10] 详情 › │  │
│  12.14—12.20 │ 当季开播 122 部 │ 本周 81 条更新 │ 本周已播 ▓▓░░ 30 / 81 条 │  │
│                                                       └───────────────────┘  │
├─────────────────────────────────────────────────────────────────────┤
│ // WEEK 51  七天放送            柱高 = 当日更新条数 / 点击切换日期（北京时间）      │
│ [一 12.14 12条] [二 12.15 9条] [三 12.16 13条] [四 12.17 11条] [五 12.18 15条] [六 12.19 12条 ●] [日 12.20 9条] │
├───────────────────────────────────────────────┬─────────────────────┤
│ // SATURDAY / 2026.12.19        [搜索 番名、原名或别名] │ // NEXT UP  接下来播出 │
│ 周六更新  12 条                                 │ [倒计时数字块 + 下一部卡片] │
│ [全部 12] [奇幻 4] [冒险 4] […] [更多 +6]        │ 后续最多 4 条              │
│ 时间/话数  封面  作品（中文名 / 原名 / 类型 / 评分）  状态 │                         │
│ 19:00       ▣    作品名                         距开播 02:31:09 │ // DATA  更新记录        │
│ 第 8 话          原名 / 类型 / 评分               黄徽章/虚线框   │ 上次更新 / 下次 04:00 / 时区 / 来源 │
│ …                                               │                         │
└───────────────────────────────────────────────┴─────────────────────┘
```

- 标题层级：唯一 `h1` = 本周放送（`THIS WEEK` 装饰性 `aria-hidden`）；区块 `h2` = 七天放送 / 周六更新（或搜索结果）/ 接下来播出 / 更新记录 / 详情标题 / 更新数据；不再出现 h3 级页面标题，弹窗内分段用加粗标签 + 正文。
- **首屏折叠预算**（1440×900，缓存就绪）：命令栏约 60px；Hero 总高 ≤ 380px（上内边距 ≤ 24px，h1 `clamp(3.3rem, 8vw, 8.25rem)`、行高 0.84，最多两行视觉重叠；文案 2 行；按钮 44px；字段行 20px）；七日轨区 ≤ 200px；放送区标题 + 搜索 ≤ 92px；因此首条放送行顶部 ≤ 840px、完整可见。1440 宽度下首屏只出现 1 个黄底数字块（下一部倒计时）与必要的黄徽章。
- 768×1024：首屏显示命令栏、h1、导语、主按钮、今日看板、七日轨；列表在下方自然滚动。375×812：首屏显示命令栏、h1 + 空心 THIS WEEK（缩小不换行）、导语、主按钮与看板头部；不要求首屏出现列表。
- 每个数字的主展示位置唯一：当季开播数与本周条数在 Hero 字段行；当日条数只在七日轨（以及选中日列表标题）；当前结果数在列表标题；已播进度只在看板；更新记录只在侧栏。空态可以引用相关数字一次作为解释，但不在多处重复同一 KPI 墙。

### 5.4 区块规格

**命令栏**

- 桌面（>900px）：左侧品牌（36×36 黄底切角印章“放” + 粗体“放送表” + 10px 宽体 `ANIME TIMETABLE`）；中左单个锚点 `本周放送 / THIS WEEK` → `#rail`（七日轨头部眉标 `// WEEK n` 处，纯锚点，不用当前项高亮，避免假路由）；侧栏「接下来播出」区块保留但不在命令栏重复设锚点（两个锚点在桌面布局下目标位置相同，第二个属冗余入口）；右侧：`北京时间 19:00:00`（等宽数字）、主题切换按钮（显示目标：当前浅色时写“深色”，当前深色时写“浅色”，`aria-label="切换为深色主题"` / `"切换为浅色主题"`）、`更新数据` 按钮（切角，透明底浅字，hover/press 黄色擦入；`refreshing` 时铺斜线纹 + `aria-busy="true"` + 文本“更新中”，不可重复触发）。
- 浅/深两套主题下命令栏都保持 `#161616` 底、`#ededed` 字；按钮焦点轮廓用黄色/纸色高对比（2px solid `--ef-signal`，offset 2px）。
- ≤900px：隐藏锚点与品牌英文小字；≤420px：时钟只显示 `HH:mm`（秒隐藏），主题按钮显示“深/浅”短字但保留完整 `aria-label`，`更新数据` 保持文字（可缩为“更新”并 `aria-label="更新数据"`）。整条命令栏单行不换行、高 ≥ 56px。
- 唯一“更新数据”入口在全页只有命令栏这一处（看板/侧栏不重复放同名按钮）。

**首屏文案区**

- 眉标：`// WEEK {weekNumber} / {seasonLabelEn}`（跨季时如 `// WEEK 53 / FALL 2026 → WINTER 2027`，允许 2 行，11px/1.45）。
- h1：实心 `本周放送`（Noto Sans SC 900，`font-size: clamp(3.3rem, 8vw, 8.25rem)`，字距 -0.03em，行高 0.84，`white-space: nowrap`）；空心 `THIS WEEK`（Saira 900、宽 125%、`-webkit-text-stroke: 2px var(--ef-ink)`、透明填充，`aria-hidden="true"`，绝对定位右下，桌面 `clamp(2rem, 4.2vw, 4.25rem)`，≤720 收到 `clamp(1.5rem, 6vw, 2.2rem)`；不得溢出容器，必要时降到下一行内）。
- 导语：2 行内，`Noto Sans SC` 400 17px/1.8，内容说明范围与刷新；`04:00` 用 `.ef-marker` 黄底高亮（页面仅此一处马克笔）。
- 主按钮：`查看本周放送`（`a.ef-btn.go` 指向 `#rail`，与命令栏导航落点一致；点击不改变日期/搜索状态）。按钮组只有一个主操作。
- 字段行：`12.14—12.20 │ 当季开播 122 部 │ 本周 81 条更新 │ 北京时间 UTC+8`，`.ef-facts`/`.ef-field`；`aria-label` 说明这是本周、当季与时间信息。窄屏自动换行，分隔线仍由 hairlines 承担。

**今日看板（静态、直角、白板）**

- 结构：顶边粗墨标签 `// TODAY / 今日`（宽体小字 + 粗体中文）；主体左“周六 + 2026.12.19”，右侧大号 `06`（`weekday` 两位补零，Saira 900，宽 112%，`font-variant-numeric: tabular-nums`，`aria-label="周六，本周第 6 天"`）；北京时间行（`北京时间` 小标签 + `19:00:00` 大数字，Saira 700，单一 `useNow`）；下一部按钮（下述）；底部真实进度：`本周已播 30 / 81 条` + 24 格 `.ef-progress`（`--p` 为 `pastCount/weekTotal`，0 条时隐藏整行；`role="progressbar"` 带 `aria-valuemin/max/now` 与 `aria-label`）。
- 下一部按钮：可点 → 打开该作品详情；纸/板底、右下切角（`button`，`aria-label="下一部：{title}，{day} {time} 第 {episode} 话，距开播约 {分钟} 分钟"`）；内部：眉标 `// NEXT / 下一部`；元信息 `周六 12.19 / 19:30 / 第 8 话`；标题单行省略；右侧/下方倒计时块 `.countdown-block`（黄底墨字，Saira 800 等宽 `00:42:10`，小字“距开播”；`aria-hidden` 秒级数字；`episode===null` 写“集数未定”）；尾部 `详情 ›`。没有下一部时的三种句见 §2.5，不渲染按钮。
- 看板不是按钮，不整体加切角；其后方偏移 10px 的斜线纹块 `aria-hidden="true"`。≤900px 看板移到文案下方、`max-width: 34rem`；≤420px 内边距收紧、大数字降到 3.5rem。

**七日轨（七天放送）**

- 标题行：`// WEEK {weekNumber}` + `h2 七天放送`；右侧说明 `柱高 = 当日更新条数 / 点击切换日期（北京时间）`，≤720 缩成“点击切换日期”。
- 7 个 `<button type="button" aria-pressed>`，包在 `role="group" aria-label="按星期筛选"` 中；不是 tablist，无方向键切换要求，7 个 Tab 停靠点都可达。每个 `aria-label="{周一} {12.14}，{12} 条更新{，今天}"`；内容 `aria-hidden="true"` 避免重复播报。
- 列内视觉：桌面顶部 `MON` +（今天时）黄底小标签“今日”，第二行 `12.14`，中部 48px 高柱区（柱宽 16px，底边 1px 墨线；高度 = `max(count/maxCount*100%, 8% if count>0)`，0 时为 0），底部 `12 条`；最小高度 104px。选中列 `background: var(--ef-ink); color: var(--ef-panel)`（暗色主题自动反相），柱色 `currentColor`；hover 未选中列 `background: var(--ef-chip)`；今天未选中列额外 `box-shadow: inset 0 3px 0 var(--ef-trace)`；选中列有焦点/悬停反馈即可，无额外颜色堆叠。右下切角 10px；切角同色背景由 clip-path 切出，不压字。
- ≤720px：列宽自适应到 7 等分（375px 下每列约 46px ≥ 44px）；列内容只保留：中文星期单字 `六`（13px 700）、日期 `12.19`（10px Saira）、柱区 26px、数字 `12`（12px Saira，不带“条”字）、今天时顶部 2px trace 线 + 极小“今”标签；最小高度 88px；`aria-label` 保留完整信息；隐藏 `MON`。计数 3 位数时字号降到 11px，不换行。
- 点击日期行为见 §5.5；切换日不滚动页面（保持列表位置），若列表不在视口内也不强行滚动。

**放送列表区与搜索**

- 区块标题：左列眉标 `// {EN} / {YYYY.MM.DD}`（搜索模式为 `// SEARCH / 全周`）、`h2`（`周六更新` 或 `搜索结果`）、结果计数（例如 `12 条`，不挂 `aria-live`；状态句挂隐藏 `role="status"`）、副说明（`均为北京时间 / 点击任意一行查看详情`）；右列搜索框（桌面宽 18–22rem）。
- 搜索框：`.ef-search` 结构（`//` 前缀 + input + 可选的 `清除` 按钮）；`type="search"`、`inputMode="search"`、`autoComplete="off"`、`spellCheck={false}`、`aria-label="搜索番名、原名或别名"`、`placeholder="搜索番名、原名或别名"`、字号 ≥16px；`清除` 是 44px 高的切角文字按钮，仅在 `query` 非空时出现。焦点下划线用 `--ef-trace`。窄屏下搜索框移到副说明下方占满宽度。
- 类型筛选行：`.genre-row` 固定候选集来自**全周** genre 频次排序（不是当前日或关键词动态重排）；默认显示前 7 个 + `全部`；还有剩余时显示切角按钮 `更多 +N`（`aria-expanded`，展开后列出全部，再点收起；若当前选中项来自展开区，收起时仍保留该项并置顶显示，其他项恢复前 7 个）。每个 chip 是 `<button aria-pressed>`，label 为 `{类型}，{当前范围计数} 条`；选中黄底（`.ef-chip.is-active` 或 `aria-pressed=true`）；当前范围计数为 0 的未选中 chip 设 `disabled` 且降低不透明度但保持占位，不隐藏；有选中项时其计数按“未叠类型筛选前”的当前范围计数，若为 0 仍保持可点击以取消。桌面 chip 高 36px（gap 6px），触控/≤720px 高 44px（gap 8px）、最多直接展示 5 个 + 更多，防止 375px 占 4 行。
- 列表表头（桌面可见，窄屏 sr-only）：`时间 / 话数`、`作品`、`状态`，10px 宽体，1px 墨线上下。
- **放送行**：`<ul class="sched-list">` 内每项 `<li><button type="button" class="sched-row" aria-labelledby="…title …meta" aria-describedby="…status">`；整行可点，打开详情。
  - 桌面网格：`grid-template-columns: 5.5rem 2.75rem minmax(0,1fr) auto; grid-template-areas: "time cover body side"; gap: .9rem 1rem; padding: .9rem .65rem .9rem .5rem; min-height: 84px`。
  - `time`：`<time dateTime={ISO}>19:00</time>`（Saira 700 22px 等宽）+ `第 8 话`（11px 宽体，墨-2；`episode===null` 为“集数未定”）。
  - `cover`：44×62（`width`/`height` 属性写明）`<img loading="lazy" decoding="async" alt="">`（相邻已有标题，列表封面当装饰）；`onError` 或 `cover===null` 显示斜线纹底 + 居中“//”占位，不撑高。
  - `body`：中文标题（Noto 700 1.125rem/1.4，最多 2 行 `-webkit-line-clamp: 2`，`overflow-wrap:anywhere`）；原名（若与 title 不同；13px 墨-2 单行省略，`lang="ja"` 或实际语言）；元信息行（星期 `周六 12.19`（搜索模式必须有；按日模式可显示同一信息以便核对）+ 最多 3 个类型 + `84 / 100` 或 `暂无评分`；13px 宽体墨-2；以 `/` 或竖线分隔，不用 `·`）。
  - `side`：按 §2.4 渲染；倒计时用 Saira 700 15px 等宽；黄徽章与虚线框按表中样式；`aria-hidden` 包裹秒级数字；状态描述节点（`aria-describedby`）只放粗粒度文字（如“将于 19:30 播出”“即将开始”“正在播出”“已播出”），在状态种类变化时才改文本。
  - 交互：hover/focus-visible 时行左侧 4px `--ef-trace` 竖条从顶部落下（scaleY 0→1，200ms snap），内容整体 `translateX(6px)`（250ms snap）；按下 1px 位移；触屏 `:active` 同样反馈（200ms）；focus-visible 2px 轮廓内缩不被行裁切。切换日期/搜索/类型后新结果逐行 `.ef-in-come`（320ms + `--i`×38ms，`--i` 封顶 8），不会每秒重播。
  - 行内不嵌套按钮/链接；标题完整内容通过 `title` 属性或打开详情获得。`aria-labelledby` 指向中文标题 + 时间/话数节点，避免读屏每次念秒数。
- 列表为空时表头与列表一起隐藏，只显示 §5.6 的完整空态；有结果时表头与列表同时出现（不出现“空表头 + 空态”或“隐藏表头 + 有行”的混搭）。

**侧栏**

- 桌面布局：`main` 下方两栏 `minmax(0,1fr) 21rem`，`gap: clamp(2rem, 4vw, 4rem)`，侧栏 `position: sticky; top: 84px`；`>1100px` 宽 21rem，`901–1100px` 缩为 18rem；`≤900px` 改为文档流并放在列表之后；`721–900px` 侧栏两块并排两列；`≤720px` 单列。
- **#next 接下来播出**：眉标 `// NEXT UP` + `h2 接下来播出` + 右侧计数 `待播 N 条`（真实 count；只在这里显示待播总数）。第一张“下一部卡片”是 `<button>`：白板直角改右下切角（可点），顶部宽体标签 `下一部`，时间/星期/话数，标题 2 行截断，倒计时数字块（同看板；但当看板同时渲染下一部时，侧栏卡片改为墨底纸字数字块 + 黄线引导，避免同屏两个大黄块）。后续最多 4 条为 `<button class="next-row">`（时间/星期、标题 1 行、倒计时小字），1px 细线分隔，hover 左 trace 条 + 右移 4px。无未来时按 §2.5 显示正在播出或“本周更新已全部播出。”/“本周没有记录到放送。”
- **#data 更新记录**：眉标 `// DATA` + `h2 更新记录`；`dl` 行：上次成功更新（`YYYY.MM.DD HH:mm` 北京时间，缺失写“尚未成功”）、下次自动更新（`YYYY.MM.DD HH:mm`）、自动更新时间（`每日 04:00`）、时区（`北京时间 UTC+8`）、数据来源（`AniList / bangumi-data`）。行间 1px 细线，标签墨-2，值 Saira 等宽/Noto。该区不重复统计 KPI，不放“更新数据”按钮（唯一入口在命令栏）。
- 桌面侧栏与首屏：1440×900 下侧栏顶部与列表标题对齐，页面首屏可见下一部卡片的头部。

**详情弹窗（原生 `<dialog>`）**

- `dialog.ef-dialog.app-dialog.detail-dialog`，`showModal()`；`max-height: 90dvh`，内部滚动、`overflow: hidden` 外壳 + `.detail-scroll`；关闭按钮固定在滚动区外/吸顶，44×44，不随内容滚走。断点明确为：
  - `≥720px`：宽 `min(46rem, calc(100vw - 2rem))`，两列 `11rem + minmax(0,1fr)`，gap 1.5rem。
  - `641–719px`：宽 `calc(100vw - 2rem)`，仍两列但收紧为 `8.5rem + minmax(0,1fr)`，gap 1rem，标题 1.4rem，字段自动换行。
  - `≤640px`：宽 `calc(100vw - 1.5rem)`，单列；头部块为 `6.5rem + minmax(0,1fr)` 的封面 + 标题/元信息/状态，随后字段、简介、动作依次纵向排列。
  面板 `ef-panel cut-br`：右上粗墨页签在 hover 时展开（与 kit 面板一致），顶部三色条在标题下方；`padding-bottom` 留出 `calc(1.6rem * var(--ef-cut-k) + 1rem)`，最后一行按钮右缩进同样留切角空白。
- 头部：`// ANIME FILE / #{mediaId}` + `关闭` 切角按钮（`aria-label="关闭详情"`，初始焦点落在此按钮或标题；Esc 与遮罩点击关闭；关闭后焦点回原触发元素，若已被移除则聚焦 `#schedule-title` 并设 `tabindex="-1"`）。
- 内容：左列封面（`width/height` 固定 2:3，`object-fit: cover`，`alt="《{title}》封面"`；无图/破图时显示斜线纹占位块 + “暂无封面”）；右列标题（`h2`，`lang` 按实际语言，中文标题大 28–30px 700，`overflow-wrap:anywhere`）、原名/罗马字（`lang` 标注，若与 title 不同）、三色条（仅此处与页顶）、字段：本周播出时间（`2026.12.19 周六 19:30` + 第 N 话/集数未定）、状态徽章（按当前时间）、评分 `84 / 100` 或“暂无评分”、总话数 `全 12 话` 或 `全话数未定`、单集时长 `24 分钟` 或未标注、类型、制作公司（`/` 连接，空则“未标注”）、开播季/开播日（空则“未标注”）；`aliases` 非空时显示“别名”小字串。
- 简介区：用加粗标签“简介” + `<p>`，不新增标题级；无简介写“暂无简介。”；正文最大 2000 码点，行高 1.8。
- 底部动作（`ef-actions`，换行）：主按钮 `在 AniList 查看`（`a.ef-btn.go`，`target=_blank`、`rel="noopener noreferrer"`）；次按钮 `Bangumi 条目`（有真实 `bangumiUrl` 时）或 `Bangumi 搜索`（构造 `https://bgm.tv/subject_search/<encodeURIComponent(title)>?cat=2`，同样新窗口）；`官方网站`（`officialSite` 非空时）；`关闭` 次按钮。所有外链只允许 http/https。
- 若 `averageScore`、`episodes`、`duration`、`studios`、`description` 为空都有明确空态，不留空白网格或占位数字。

**更新弹窗（原生 `<dialog>`）**

- 唯一入口：命令栏 `更新数据`。初始（`authRequired=false`）先读当前 `meta.manualCooldownSec`：大于 0 时直接显示“操作太频繁，请 N 秒后再试。”，按钮禁用并每秒倒计时，到 0 后（`authRequired=false`）自动发起更新；`authRequired=true` 时只启用“开始更新”按钮等口令提交。为 0 且无需口令时打开即发起 `POST /api/refresh` 并在弹窗显示工作态。若服务端因竞态仍回 429，以响应 `retryAfterSec` 覆盖本地倒计时（`Retry-After` 或 `error.retryAfterSec`）。`authRequired=true` 时先显示口令输入（`type=password`、`autocomplete="current-password"`、label“管理口令”+ 说明），点 `开始更新` 才发送，口令只存在于组件 state，不去 localStorage/日志。
- 宽度 `min(34rem, calc(100vw - 2rem))`，面板 `ef-panel cut-br`；头部 `// DATA REFRESH / 数据更新` + 关闭按钮（工作态也允许关闭，后台继续，不取消请求；关闭后命令栏按钮保持 `aria-busy`，完成后 toast + 主界面更新）。
- 内容事实：来源说明（AniList 排期与封面 + bangumi-data 中文标题/链接）、上次成功更新、下次自动更新（北京时间 04:00）；不显示假的百分比，工作态用 `.ef-progress.is-unknown` 24 格不确定进度条（`role="progressbar"`、`aria-valuetext="进度未知"`、`aria-label="正在更新数据"`）+ 文案 `正在拉取当季排期与本周放送…`；按钮 `更新中` 设 `aria-busy="true"`、`disabled`、斜线纹背景。减少动态效果时该进度条改为 24 格静态块 + 文案“正在更新（进度未知）”。
- 工作态关闭后完成：成功 → 主数据刷新（不改变用户当前日期/搜索；若当前周已变化则按新周重置为今天）、命令栏按钮闪一次完成态（kit `ef-done` 600ms，仅一次）、页面底部 `ef-toast` “数据已更新：本周 {weekTotal} 条更新。” 2 秒后消失；若弹窗仍开着，切到成功面板（摘要：当季开播 N 部 / 本周 N 条更新 / 数据来自 AniList 与 bangumi-data 模式 + `完成` 按钮）。失败 → 旧数据保留、`lastError` 更新、页面显示黄旗提示条（§5.6）、命令栏按钮恢复正常；若弹窗开着，切到错误面板：黄旗 `.ef-notice data-flag="失败"` + 中文原因 + 上次成功更新时间 + 按钮 `重试`/`关闭`；重试仍受限 10 秒冷却。
- ESC/遮罩在工作态可关闭（后台继续）；关闭前若正在工作不弹确认；成功/失败面板点 `完成`/`关闭` 关闭。焦点管理同原生 dialog。

**页脚**

- 1px 墨线顶部，三列（≤720 单列）：品牌与一句定位；数据来源与署名（`AniList` 链接、`bangumi-data` 链接与 CC-BY-4.0 署名、`Saira`/`Noto Sans SC` 字体 OFL 说明）；运行说明（`每天 04:00（北京时间）自动刷新 / 数据保存在本机`）。底部小字：“本工具为个人使用，与 AniList、Bangumi 无隶属关系；封面与作品信息版权归原作者与权利人所有。” 外链 `target=_blank rel="noopener noreferrer"`。

### 5.5 交互状态机（日期 / 搜索 / 类型）

状态变量：`day ∈ 1..7`、`query`（输入框原文）、`submittedQuery`（IME 提交后的搜索值；`trim` 后为空视为无搜索）、`genre`（`'全部'` 或某个中文类型标签）、`expanded`（更多类型展开）、`followToday`（初值 `true`）、`nowMs`（含偏移）。派生模式：`searchMode = submittedQuery.trim() !== ''`；`baseScope = searchMode ? items（全周） : items.filter(weekday===day)`；`displayed = baseScope.filter(genre==='全部' || genres.includes(genre))`。

| 动作 | 结果 |
| --- | --- |
| 初始加载完成 | `day = 当前北京时间 weekday`、`followToday = true`、`query = submittedQuery = ''`、`genre='全部'`、`expanded=false`。即使今天 0 条也停在今天，并显示“今天没有新一集播出”的空态与“下一部在周X”跳转。 |
| 点七日轨日期 d | `day=d`、`followToday=false`、`query=''`、`submittedQuery=''`（立即清空并退出搜索/IME 组合态）、`genre='全部'`；不改变滚动位置；聚焦仍在该日期按钮。若 d 就是今天，`followToday=true`。 |
| 输入搜索（IME 组合中） | 不更新 `submittedQuery`、不筛选；`compositionend` 后 150ms 去抖提交；普通输入同样 150ms 去抖。输入框清空（`trim` 后为空）→ 立即退出搜索态并回到按日模式，保留 `day` 与当前 `genre`（若该类型在该日计数为 0，则自动重置 `genre='全部'`）。 |
| 非空 `submittedQuery` | 进入全周搜索模式：忽略 `day` 过滤，`day` 变量与七日轨当前按下态保持不动；说明文字改为“搜索范围为全周；点击任意日期退出搜索”。列表标题/眉标变“搜索结果 / // SEARCH / 全周”，每行带星期；`genre` 继续生效。 |
| 搜索中点击某日期 d | 按上一行“点七日轨日期”规则处理：退出搜索并切到 d，重新按日过滤。 |
| 点击 `清除` | 清空 `query` 与 `submittedQuery`、立即退出搜索、`genre` 保留（无效则重置为全部）；`day` 不变；焦点回到搜索输入框。 |
| 点击类型 chip g | `genre = g`；保持 `day`、搜索词不变；若再次点击当前已选中的 chip，等价于选择“全部”。 |
| 点击“更多/收起” | 切换 `expanded`；不清筛选；当前选中项始终可见；收起时若选中项不在前 7，则保留该项在行首（紧随“全部”之后）。 |
| 在结果区点击空态动作 | 按对应文案重置 `query/submittedQuery` 和/或 `genre`，不改变 `day`，除非文案明确写“回到今天”。 |
| 跨午夜（`now` 进入新的北京时间日期） | 更新 `todayWeekday` 与今日标记；若 `followToday === true`：`day = 新 today`，清空搜索与类型筛选；若 `followToday === false`：`day` 不变，仅更新今日标记；若当前选中日结果因日期范围变化为空，按空态显示。若 `now >= weekEnd`（进入新周）：保留旧列表与旧的 `meta.weekStartDate`，在放送区顶部显示“缓存还属于上一周，正在载入本周数据…”；进入周切换等待态并每 2 秒 GET `/api/schedule`（页面可见时）。只有响应的 `meta.weekStartDate === expectedWeekStartDate`（由客户端按北京时间当前周计算）才视为成功：替换数据并重置为今天、`followToday=true`、清空搜索/类型；若返回 200 但仍是旧周（服务端 `isStale=true`，后台刷新中），继续等待，不改标题/日期/行；若 503、网络失败或等待超过 15 秒仍无新周，保留旧列表并显示过期黄旗（有 `lastError` 用优先级 3 合并句，否则用优先级 4 文案“缓存还属于上一周，等待新数据超时，可点击更新数据。”），停止轮询（交给命令栏手动重试/后台看门狗）。 |
| 手动更新成功 | 替换 `items/meta`；若新的 `weekStartDate` 与旧不同则重置到今天、清空搜索/类型；同一周内保留 `day`（若曾 `followToday=true` 则设为今天）、`query`、`genre`（若该类型不再存在则重置全部）。 |

**周切换等待态（仅由客户端跨周或更新成功后触发）**：`expectedWeekStartDate = 客户端按北京时间 `now` 算出的当前周一`；在等待态中，凡 `GET` 返回 200 但 `meta.weekStartDate !== expectedWeekStartDate`（包括 `isStale=true`）或 202，都**不算成功**，保持旧 `items/meta`、不改 `day`/标题、不把上周行套进新周；每 2 秒轮询一次（`visibilitychange` 隐藏时暂停，回前台立即补一次），新周响应到来自动退出等待态并重置。15 秒仍未就绪则停止轮询并显示过期黄旗（有 `lastError` 用优先级 3 “缓存还属于上一周，且自动更新失败…”；否则用优先级 4 文案“缓存还属于上一周，等待新数据超时，可点击更新数据。”），之后靠命令栏手动更新或看门狗补刷；手动更新成功后若新 `weekStartDate` 匹配 `expectedWeekStartDate` 则退出等待态。该逻辑是 P8 的验收对象。

**搜索匹配**：对每个 item 的字段集合 `title, titleNative, titleRomaji, titleEnglish, aliases` 做 NFKC + 小写；同时计算 `compact = 去掉空白与标点符号` 的形式。关键词做同样两种形式（`qFold`、`qCompact`）；命中条件：任一字段的折叠形式包含 `qFold`，或紧凑形式包含 `qCompact`（当 `qCompact` 非空）。不搜简介、制作公司、类型（类型用筛选）。结果保持 §2.6 的稳定排序；每行带星期标签。

**类型筛选**：候选集 = 全周 `items` 的 `genres` 按出现条数降序（并列按中文标签字典序）取全部，但默认只展示前 7 个 + `更多 +N`；`全部` 永远第一且带当前 `baseScope.length` 计数。chip 计数 = 当前 `baseScope` 中该类型的条数，**不叠加类型筛选本身**；`全部` 的计数是 `baseScope.length`。`genre` 过滤在 base 之后做交集；切日、空态按钮与 `expanded` 规则见状态机表。选中 chip 保持黄底印章态；0 计数未选中 chip `disabled`（保留占位与读屏名称，含“0 条”）。

### 5.6 空状态与全局 UI 状态表

**空状态（列表区域，均用“细线框 + 斜线纹底 + 纸色文字块”一致结构，文案为完整句）**

| 场景 | 条件 | 文案与动作 |
| --- | --- | --- |
| 今天没有更新 | `!searchMode`、`day===today`、`baseScope.length===0` | “今天没有新一集播出。” + 若本周有下一部：“下一部在{周六} {12.19} {19:30}：《{title}》。” 按钮 `查看{周六}放送`（切到该日）；若全部已播：“本周更新已全部播出。”；若本周空：按“合法空周”。 |
| 其他日期为空 | `!searchMode`、`day!==today`、`baseScope.length===0` | “{周六}没有记录到放送。” + 若今天有更新：“今天还有 {N} 条更新。” 按钮 `回到今天`；否则若本周有下一部：“下一部在{day} {time}。” 按钮 `查看下一部`（跳到该日）；否则 `清除筛选`（若有 genre）或 `查看今天`。 |
| 合法空周 | `items.length===0` | “本周没有记录到放送。” + 说明“可以稍后点右上角「更新数据」再试。” 不设第二个刷新按钮（全页刷新入口仍只有命令栏那一个，避免两个同名/同义入口）；不显示七日轨柱/看板进度。 |
| 搜索无结果 | `searchMode`、`displayed.length===0`、`genre==='全部'` | “没有找到与「{关键词}」匹配的作品。” 按钮 `清除搜索`（同时清 IME 状态，回到按日模式）。 |
| 类型筛选无结果 | `!searchMode`、`baseScope.length>0`、`displayed.length===0`、`genre!=='全部'` | “{周六}没有「{类型}」类型的更新。” 按钮 `清除类型筛选`。 |
| 搜索 + 类型无结果 | `searchMode`、`displayed.length===0`、`genre!=='全部'` | “没有找到同时符合「{关键词}」和「{类型}」的作品。” **一个**按钮 `清除搜索与筛选`（一次清两层，回到按日模式、`genre='全部'`）。 |

**全局 UI 状态表（按从上到下优先级，同一时刻只显示最高优先级的全局提示；空态独立存在于列表区）**

| 优先级 | 状态 | 触发/条件 | 展示 | 动作/焦点/播报 |
| --- | --- | --- | --- | --- |
| 0 | 首次载入骨架 | 首屏数据请求发出后 >200ms 仍未完成，且无数据 | 命令栏正常；Hero/看板/轨/列表位置用固定尺寸灰块骨架（无扫光）；`role="status"` 写“正在载入本周放送” | 200ms 内不显示骨架，避免闪现；数据到达后硬切内容，行入场一次。 |
| 1 | 首次准备中 | 无缓存，GET 返回 202 `preparing` | 全页“正在准备第一份数据” + 24 格不确定进度条（reduce 时静态）+ 文案“正在拉取当季排期与本周放送…” | 每 2 秒 GET 一次；200 后硬切内容；503 转首载失败；页面可见时才轮询。 |
| 2 | 首次载入失败 | 无缓存且 GET 503 / 网络失败 | 居中错误面板：“数据暂时没有到达” + 中文原因 + 上次尝试时间；按钮 `重试更新`（POST）/ `重新载入`（GET，次按钮） | 重试冷却时禁用并倒计时；成功后进入正常；`role="alert"` 仅在出现时播报一次。 |
| 3 | 过期并更新失败 | `meta.isStale && meta.lastError` | 放送区标题下黄旗：`缓存还属于上一周，且自动更新失败：{message}。你看到的是 {上次成功时间} 的数据。` | 保留旧列表；命令栏更新按钮可用；下次退避尝试继续。 |
| 4 | 仅过期/跨周 | `meta.isStale` 且无 `lastError` | 黄旗：“缓存还属于上一周，正在载入本周数据…”（若 `refreshing=false` 且未超时写“缓存还属于上一周，可点击更新数据。”；周切换轮询 15 秒超时后写“缓存还属于上一周，等待新数据超时，可点击更新数据。”） | 旧列表可浏览；刷成功按 §5.5 重置。 |
| 5 | 本周内自动更新失败 | `!meta.isStale && meta.lastError` | 黄旗：“每天 04:00 的自动更新失败：{message}。正在使用 {YYYY.MM.DD HH:mm} 的数据。” | 列表正常可用；可点命令栏重试；成功后提示消失。 |
| 6 | 手动刷新进行中（弹窗关闭） | `refreshState==='working'` 且弹窗未开 | 黄旗（`ef-in-wipe`）：“正在更新数据，当前显示的是上次缓存。”；命令栏按钮忙碌斜线纹 | 完成后 toast 2 秒并更新；失败转优先级 5 的黄旗；不阻塞浏览。 |
| 7 | 正常 | 其他 | 无全局提示 | — |
| — | 详情/更新弹窗 | 打开时 | 原生模态 + 遮罩；焦点锁定；背景 inert | 关闭回原触发点；详情无数据时显示“暂无简介。”等空态。 |
| — | 页面级渲染崩溃 | React ErrorBoundary 捕获 | 纸面错误页：“页面暂时无法显示。” + 一个 `重新载入` 按钮；不展示堆栈 | 细节写控制台日志；本机服务仍可重载恢复。 |
| — | API 已加载后不可达 | 任何 fetch 抛网络错 | 保留已渲染数据；刷新弹窗/黄旗写“无法连接本机更新服务，请确认后台程序正在运行。” | 不显示空白页；整页刷新时服务未启动只能由后台看门狗/doctor 处理（见 runbook）。 |

- 首载骨架几何：命令栏立即渲染；Hero 区灰块（眉标 12px、标题约 88–132px、导语两行、按钮 44×160、字段一行）；右侧看板与最终尺寸一致（约 380×330）；七日轨 7 个等高灰块；列表 5 行灰块按最终行高，宽度自适应。骨架块用 `--ef-chip`，无动画、无扫光。
- 黄旗统一组件 `Notice`：`.ef-notice`，`data-flag` 只用“注意”“失败”等短黄旗文字，正文为墨色；不用红色，不抖动；出现时用 `ef-in-wipe`（280ms，reduce 关闭）。
- 任何异步按钮都有 `aria-busy`、disabled、忙碌斜线纹与文字变化，避免重复提交。

### 5.7 响应式与移动端

| 视口 | 命令栏 | Hero | 七日轨 | 放送区 / 侧栏 | 列表行 / 弹窗 |
| --- | --- | --- | --- | --- | --- |
| ≥1101px | 全导航 + 完整时钟 + 主题 + 刷新；高 60px | 文案 7 / 看板 5，gap 32–56px；看板最大 480px | 7 列完整内容，最小高 104px | `1fr 21rem` 两栏，侧栏 sticky top 84px | 桌面四列行（min-height 84px）；详情两列宽 46rem |
| 901–1100px | 同上，标签间距收紧 | 文案 7 / 看板 5，标题按 `8vw` 缩放 | 同上，列间距收紧 | `1fr 18rem`，gap 24–32px | 桌面四列；侧栏 18rem 仍允许标题 2 行 |
| 721–900px | 隐藏导航与英文副标题；时钟短格式；主题/刷新保留 | 单列：文案后看板（max-width 34rem，左对齐） | 7 列完整，最小高 96px | 单列；侧栏在列表后，两块并排 2 列 | 桌面四列行（内容宽 ≥ 657px 可容纳）；详情弹窗 `min(46rem, 100vw-2rem)` 两列 |
| ≤720px（含 641–719 / ≤640 两档） | 单行精简：印章+放送表、时钟（≤420 只 HH:mm）、主题短字、刷新（可“更新”）；隐藏导航/英文名 | 单列：h1 `clamp(3.3rem, 15vw, 4.5rem)`，THIS WEEK `clamp(1.5rem, 7vw, 2.2rem)`；看板全宽 | 7 等分紧凑列（中文单字/日期/柱/数字），每列 ≥44px，高 ≥88px；隐藏 EN 与“条” | 单列；侧栏在列表后单列；搜索框移到标题下方占满宽度；筛选默认 5 个 + 更多 | 行两行网格 `time cover body` / `time side side`（3.4rem 2.35rem minmax(0,1fr)），封面 36×50，标题 1rem；详情 641–719 窄双列（封面 8.5rem），≤640 单列（顶部 6.5rem 封面 + 标题，下方字段/简介），宽度分别为 `100vw-2rem` / `100vw-1.5rem` |

- 375px 硬性验收：`document.documentElement.scrollWidth === window.innerWidth`，无横向滚动；命令栏四项不换行、不重叠；七日轨 7 列不折行；所有按钮/锚点/chip/日期列可点区域 ≥44×44px（桌面 chip 可 36px 高，触控媒体查询下必须 44px）；输入字号 ≥16px；长标题/无封面不破版。
- 721–900px 断点独立测试：不落入手机的“两行行布局”，也不触发桌面 Sticky 侧栏，筛选 chips 可换行；Hero 单列后标题不被 `nowrap` 挤出。
- 详情弹窗单独测 640 / 641 / 719 / 720 四个边界宽度：641–719 窄双列不溢出、不遮切角，≤640 单列，720 回到标准双列；三个宽度下弹窗内部滚动、关闭按钮固定可见。
- 触屏无 hover：依赖 `:active` 反馈；所有信息静态可读，不藏在 hover 里；列表行点击区域为整行。
- `scrollbar-gutter: stable` 在 `html` 上，弹窗打开锁定 body 滚动时避免布局跳动；`html` 的 `scroll-padding-top` 按命令栏实高设 60px（≤720 为 56px），跳转锚点目标 `:target` / `#schedule-title` 的 `scroll-margin-top: 76px`（≤720 为 68px），但 `#rail` 显式清零为 0：让 `// WEEK n` 眉标紧贴命令栏底露出七日轨与下方分区，同时把上方看板斜线阴影完全藏在命令栏内。

### 5.8 键盘、读屏与焦点

- 首个可聚焦元素是“跳到本周放送”跳转链接（视觉隐藏、focus 时显示）；点击后聚焦 `#schedule-title`（`tabindex="-1"`）。
- 焦点顺序与视觉顺序一致：品牌 → 导航锚点 → 主题切换 → 更新数据 → Hero 主按钮 → 七日轨 7 个按钮 → 搜索输入 → 清除 → 类型 chips → 更多 → 列表行（逐行一个停靠点）→ 侧栏下一部卡片/行 → 详情/更新弹窗（模态内循环）→ 页脚链接。
- 可访问名：七日轨按钮包含星期、日期、条数、今天；类型 chip 包含类型与条数；放送行用 `aria-labelledby`（时间/话数/中文标题）与 `aria-describedby`（粗状态，不含秒），**整行一个 tab 停靠点**；下一部卡片名包含“下一部 + 标题 + 时间 + 约多少分钟”。所有装饰性印章/柱/线/占位 `aria-hidden`。
- 列表封面 `alt=""`（标题紧邻）；详情封面 `alt="《作品名》封面"`；占位块用 `role="img"` + `aria-label="暂无封面"`（列表可 `aria-hidden` 但保留状态文案规则）。
- 动态播报：全局一个视觉隐藏 `role="status" aria-live="polite"` 区域；在切日/搜索提交/类型筛选/清除后写一句摘要（如“已切换到周六，12 条更新”“搜索「药屋」，全周全 3 条结果”“已清除搜索与筛选，回到周六，12 条更新”）。列表计数与侧栏数字不设 `aria-live`；倒计时不播报。状态种类翻转时由同一区域追加/替换一句（如“下一部已开始播出”），不读秒。
- 原生 `<dialog>`：打开时记忆触发元素，`showModal()` 后聚焦标题（`tabindex=-1`）或关闭按钮；Tab 循环由浏览器保证；Esc 触发关闭；遮罩点击判断 `event.target === dialog` 才关闭；关闭动画完成后 `dialog.close()`，随后 `trigger.focus()`（若已不在 DOM，聚焦 `#schedule-title`）。弹窗打开期间 `body` 滚动锁定，关闭恢复。
- 焦点环：`:focus-visible` 2px 实线，纸/板上用 `var(--ef-ink)`，黄底/墨底上用 `var(--ef-panel)` 或 `var(--ef-signal)` 保证 ≥3:1，`outline-offset: 2px`（masked 按钮用负 offset 避免被裁掉）。
- 语义：`header`（含 `nav aria-label="页面导航"`）、`main`、`section aria-labelledby`、`aside aria-label="侧栏"`、`footer`、`ul/li` 列表；跳过链接；`lang="zh-CN"`，原名按实际语言标 `lang`，英文标签 `lang="en"`；时间用 `<time dateTime>`。

### 5.9 主题与对比度

- 首次访问跟随系统；`<head>` 在样式前同步加载外部 `/theme-init.js`（CSP 禁止内联脚本），读取 `localStorage["hoso-theme"]`（仅 `light|dark`）或 `matchMedia('(prefers-color-scheme: dark)')`，写 `document.documentElement.dataset.theme`，避免首屏闪烁。
- 手动切换写入 localStorage 并更新 `data-theme`；同步更新 `<meta name="theme-color">`（浅 `#f4f4f2`、深 `#191919`）。无显式存储且系统主题变化时跟随更新；有显式存储后忽略系统变化。`color-scheme` 由 `endfield.css` 按主题设置。
- 主题切换直接换 token（不做扩散圆形）；减少动态效果时无过渡；不做长 transition。
- 实测对比度（WCAG 2.x 公式、sRGB 相对亮度；两主题各自使用对应 token）：

| 前景 / 背景 | 浅色比值 | 深色比值 | 用途/结论 |
| --- | --- | --- | --- |
| ink `#161616` / `#EDEDED` on paper `#F4F4F2` / `#191919` | 16.4:1 | 15.0:1 | 标题、正文、主要按钮文字：通过 |
| ink on panel `#FFFFFF` / `#222222` | 18.1:1 | 13.6:1 | 面板正文：通过 |
| ink-2 `#5C5C5C` / `#A3A3A3` on paper | 6.1:1 | 7.0:1 | 次要文字、字段、状态虚线字：通过 |
| ink-2 on panel | 6.7:1 | 6.3:1 | 详情说明、空态：通过 |
| ink-2 on chip `#E4E4E0` / `#2E2E2E` | 5.2:1 | 5.4:1 | 未选 chip/按钮标签：通过 |
| ink `#161616` on signal `#FFFA00` | 16.3:1 | 16.3:1 | 黄底上的字、倒计时块：通过（黄底不用 ink-2） |
| panel on ink（选中七日轨） | 18.1:1 | 13.6:1 | 选中列反白：通过 |
| `#EDEDED` on 命令栏 `#161616` | 15.5:1 | 15.5:1 | 命令栏主文字：通过 |
| `#B8B8B8` on 命令栏 `#161616` | 9.1:1 | 9.1:1 | 命令栏次要小字：通过 |
| signal 作为深色主题的线（非文字）on paper | 不适用（浅色不用黄线） | 15.8:1 | trace/焦点线：通过 |
| danger `#B3261E` on panel | 6.5:1 | 6.5:1 | 本产品不用于可见 UI；保留 token 仅备将来删除功能 |

- 状态色不单独表达含义：黄徽章都有文字“即将开始/正在播出”；已播出用虚线框 + 文字；今天用“今日/今”文字 + 顶部 trace 线。

### 5.10 动效与减少动态效果

| 时刻 | 对象 | 效果 | 时长/曲线 |
| --- | --- | --- | --- |
| 首次加载（仅一次/页面会话） | 三色条 | 从左扫出（`.ef-tri.ef-in-sweep` 或 `.ef-in-sweep`） | 600ms `--ef-ease` |
| 首次加载 | h1 实心字 + 空心 THIS WEEK | 推入（`clip-path` + 12% 位移；空心晚 140ms） | 620ms `--ef-mech`；总 760ms |
| 首次加载 | 今日看板、字段、七日轨 | 通电式自上而下揭示（`ef-in-power`，对象错开用 100ms 档，最多 3 组） | 520ms `--ef-mech`，最晚约 840ms |
| 首次加载 | 列表前若干行 | 到达后 `.ef-in-come`，`--i` 最多 8 | 320ms `--ef-snap` + 38ms×i（最晚约 624ms） |
| 切换日期/搜索/类型 | 新结果行 / 空态 | 行 `.ef-in-come` 同上；空态整块 `ef-in-wipe` | 320ms/280ms |
| hover/focus 按钮（细指针） | 矩形/切角按钮 | 黄色自左擦入（`::before translateX`），按下 `translateY(1px) scale(.985)` | 280ms `--ef-mech`；按下 100ms |
| 触屏按下按钮 | 同上 | 按下时擦入、抬起退回 | 按下 100ms、抬起 280ms |
| hover/focus 放送行 | 行 | 左 4px trace 条落下；内容右移 6px | 200ms/250ms `--ef-snap` |
| 切换日期 | 七日轨选中列 | 颜色切换（短过渡 ≤150ms 或瞬时）；结果行入场 | 行 320ms |
| 打开/关闭弹窗 | 详情/更新 | 进入：面板 `ef-power` 280ms mech + 遮罩淡入 200ms；关闭：`ef-shut` 180ms mech + 遮罩淡出 160ms（等动画结束再 `close()`；reduce 立即） | 见 kit 13 节 |
| 正在更新（不确定进度） | 24 格进度条 | 25% 宽黄段循环走过；仅在 `refreshing` 时；完成即停 | 1.2s steps(24) infinite（唯一允许的循环） |
| 刷新成功 | 命令栏按钮 + toast | 黄色穿过按钮一次（`ef-done` 600ms）；toast 自左擦入停 2s 后向右擦出 | 600ms/280ms/160ms；reduce 下按钮直接恢复、toast 显示 2s 后消失 |
| 出现错误/过期提示 | 黄旗条 | 从左擦入 `ef-in-wipe` 280ms；无抖动、无红色 | reduce 立即显示 |

- 编排约束：首次加载序列从 0ms 到 ≤1000ms 结束；单个元素入场 ≤650ms；无滚动触发的逐段淡入；无弹跳/弹簧/闪光/无限装饰动画。筛选结果不改变布局高度（固定行结构）。
- `prefers-reduced-motion: reduce`：全局禁用动画与过渡（kit 规则 `animation/transition: none !important` 已覆盖）；额外处理——不确定进度条变为静态 24 格块（前 6 格黄） + 文案“正在更新（进度未知）”，或首载时显示静态骨架并说明“正在载入”；倒计时数字仍更新但无过渡；行/空态/弹窗直接出现；toast 无动画显示后消失；按钮不做擦入，但颜色仍可切换；弹窗立即 `close()`。
- 不引入 Motion 库（依赖最小化，纯 CSS + React state 足够）；所有关键帧写在 `app.css` 并命名 `hoso-*`，不覆盖 `ef-*` 既有语义，只有状态类与布局类扩展。

---

## 6. 工程结构、后台常驻与安全

### 6.1 技术结构与依赖

- 前端：React 19（19.3.x）+ Vite 8（8.4.x）+ TypeScript；只引入 `react`、`react-dom`、Vite 工具链、`@playwright/test`（仅 dev/test）；不引 UI 组件库、日期库（用 `Intl.DateTimeFormat` 与纯函数）、状态库或图标包。字体包：`@fontsource-variable/saira`、`@fontsource-variable/noto-sans-sc`（OFL-1.1）。
- 后端：Node.js ESM（`engines: >=20.19`）+ Express 5（5.3.x，锁定到 lockfile 的精确版本）+ `compression`（gzip）+ Ajv 8（契约校验）+ `undici` 8（ProxyAgent，仅在配置代理时使用）；数据抓取用 Node 内置 `fetch`。不引数据库、不引 `node-cron`、不引额外 HTTP 客户端；版本安装时写入 `package-lock.json`，README 不写浮动的 `^`。
- 构建与运行脚本（`package.json`）：`dev`（concurrently 启 8788 的 API + Vite 5173，代理 `/api`）、`dev:server`、`dev:web`、`typecheck`（`tsc --noEmit`）、`build`（`tsc --noEmit && vite build`，写 `dist/`）、`build:next`（`npx vite build --outDir dist.next --emptyOutDir`，仅供安装器构建不碰 `dist/`）、`start`（`node server/index.js`）、`refresh`（CLI 刷新）、`doctor`、`test`、`test:e2e`、`test:live`、`verify`（typecheck + 单测 + 构建）、`service:install`、`service:uninstall`、`service:status`、`service:start`、`service:stop`。`npm start` 只服务 `dist/` 与 `/api`；开发模式用参数独立端口/数据目录。
- 目录规划：
  - `server/index.js`（启动、配置、静态、API、信号）、`server/app.js`（创建 Express app，便于测试）、`server/refresh.js`（单飞/锁/刷新流程/缓存原子写）、`server/scheduler.js`（04:00 定时、看门狗、退避）、`server/logger.js`、`server/config.js`
  - `server/providers/anilist.js`、`server/providers/bangumi-data.js`、`server/lib/fetch-json.js`、`server/lib/time.js`、`server/lib/transform.js`、`server/lib/schema.js`、`server/lib/errors.js`、`server/lib/proxy.js`
  - `server/cli-refresh.js`、`server/cli-doctor.js`
  - `shared/schedule.schema.json`、`shared/time-contract.md`（可选，只记录常量与边界）
  - `src/main.tsx`、`src/App.tsx`、`src/api.ts`、`src/types.ts`、`src/hooks/useNow.ts`、`src/lib/search.ts`、`src/lib/airing.ts`、`src/components/*`、`src/styles/app.css`、`src/vendor/endfield/{endfield.css,LICENSE,contours/*}`、`src/vendor/endfield/tokens.json`（仅仓库参考，不打包）
  - `public/theme-init.js`、`public/favicon.svg`
  - `scripts/install-windows.ps1`、`uninstall-windows.ps1`、`service-status.ps1`、`service-control.ps1`、`health-repair.ps1` 及生成的隐藏启动器模板
  - `test/fixtures/*`、`tests/e2e/*`、`server/__tests__/*`
  - `docs/superpowers/specs/2026-12-19-anime-timetable-design.md`（本文件）、`docs/runbook.md`、`README.md`、`THIRD-PARTY-NOTICES.md`

### 6.2 后台常驻安装 / 升级 / 回滚 / 卸载（Windows）

- 安装命令：`npm run service:install`（内部调用 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/install-windows.ps1`，无需管理员权限；脚本自身 UTF-8 BOM，路径用 `$PSScriptRoot` 与双引号处理空格/非 ASCII；生成的 VBS 用 UTF-16 LE + BOM，生成的 JSON/PS1 显式 UTF-8，避免 PowerShell 5.1 默认编码乱码）。
- **安装前预检**：确认 Windows、PowerShell 可用、Node 实际版本 ≥20.19（从 `Get-Command node` 取绝对路径）、`dist` 可构建、数据目录可写且磁盘可用 ≥250MB、端口未被非本服务占用。端口占用判定：先 HTTP 请求 `http://127.0.0.1:<port>/api/health`（2s 超时）验证 `app === "hoso-timetable"` 且 `dataDir` 为当前目录；若响应是其他服务，或端口在监听但无有效 health → 打印占用 PID/进程名（`Get-NetTCPConnection -State Listen -LocalPort` + `Get-Process`）并以非 0 退出，**不覆盖别的服务**。若确认是本服务旧实例，进入升级流程。若没有可用端口，提示修改 `<DATA_DIR>/config.json` 的 `port` 后重试。
- **隐藏启动方式选择**：安装器探测 `wscript.exe` 可用且可执行一个最小试探 VBS（在临时目录生成、运行并检查标记文件）→ 采用 VBS 启动器（窗口样式 0，无控制台）；否则采用 PowerShell 启动器（`powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ...`；记录可能有一次短暂窗口的风险）。两种启动器都在 `<DATA_DIR>/launcher/`，由安装器生成并转义引号；内容包含：设置 `HOSO_DATA_DIR`、工作目录为项目根、用 `<DATA_DIR>/runtime/node-<version>-<hash8>.exe` 启动 `server/index.js`；标准输出/错误由 Node 自己写日志文件（启动器只负责进程，不依赖 shell 重定向）。
- **注册计划任务（首选）**：任务名 `HosoTimetable`，当前用户 `LogonTrigger -AtLogOn`；动作 `Execute=<System32>\wscript.exe`（或 powershell.exe）`Argument="//B //Nologo \"<DATA_DIR>\launcher\start-hidden.vbs\""`，`WorkingDirectory=<项目根>`；设置：`-AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)`；Principal 为当前用户、`RunLevel Limited`、交互式登录（不存密码）。同一动作再注册 `HosoTimetable-Watchdog`：触发器登录时一次 + 每 2 分钟重复无限期，动作调用 `health-repair.vbs`（内部以隐藏 PowerShell 执行 `scripts/health-repair.ps1`），`ExecutionTimeLimit 1min`、`MultipleInstances IgnoreNew`。若主任务注册失败（权限策略等）：在 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup` 生成 `HosoTimetable.lnk`（指向隐藏启动器，工作目录项目根），`install-state.json.mode = "startup-folder"`，不注册看门狗任务，并在输出里明确说明“已回退到启动文件夹，自动巡检未启用；任务计划可用后重新安装启用”。若回退快捷方式也失败 → 安装失败并清理已写入项。
- **安装/升级为原子步骤**（`install-state.json` 记录 `version/dist/runtime/nodeExe/launcher/mode/taskNames/port/projectRoot/installedAt`）：
  1. 预检与测试门禁：运行 `npm run typecheck`、`npm test` 与 `npm run build:next`（**不得调用 `npm run build`**，它会写并清空正在提供服务的 `dist/`，也会破坏回滚料；`build:next` 等价于 `vite build --outDir dist.next --emptyOutDir`，只写 `dist.next/`；不跑联网 live/E2E；失败即中止，当前服务与 `dist/` 不受影响）。确认 `dist.next/index.html` 与 `dist.next/assets/` 存在且非空。
  2. 复制当前 `node.exe` 到 `<DATA_DIR>/runtime/node-<version>-<hash8>.exe`（先写临时文件再重命名；不覆盖正在运行的旧 exe）。
  3. 若已有本服务：先停看门狗任务、通过 health pid 与路径校验停止主服务并确认端口释放（停止流程见下）；若停不下来则中止，不替换任何文件。
  4. 切换：旧 `dist` → `dist.prev`，`dist.next` → `dist`；写入新启动器与 `install-state.json`（保留 `dist.prev`、旧 `nodeExe`、旧启动器路径作回滚料）；注册/更新两个任务或启动项。
  5. 启动主服务（`Start-ScheduledTask HosoTimetable` 或运行启动器）；轮询 health 最多 30 秒，要求 `app==="hoso-timetable"`、`version` 等于新版本、端口匹配、`cache.state` 非 corrupt；再请求 `GET /` 确认 HTML 可读。成功 → 重新启用看门狗，写 `install.log`，打印访问地址、任务名、数据/日志路径、启动方式。
  6. 失败 → 停新服务；恢复旧 `dist.prev` → `dist`、旧 `nodeExe`/启动器/`install-state.json`；重新启动旧服务并验证 health；以非 0 退出并保留 `install.log` 与错误摘要。旧服务无法恢复时明确报告（`service:status`/runbook 可手动处理）。
  - 首次安装时先运行一次 `node server/cli-refresh.js`（使用同一 `HOSO_DATA_DIR`）准备首份缓存；失败不阻止注册服务，但打印警告“首份数据尚未就绪，服务启动后会继续尝试”，health 会显示 cache missing。
- **停止流程**（供 `service:stop` / 升级 / 卸载共用）：读取 health 取 pid；校验该 pid 可执行路径属于 `<DATA_DIR>/runtime/` 且命令行含本项目 `server/index.js`，否则不杀；`Stop-Process -Id <pid> -Force`；等待端口释放（最多 10 秒），期间验证 health 不再应答；若 health 不可用但端口属于本服务，再用 `Get-CimInstance Win32_Process` 按上述路径+命令行匹配兜底。看门狗在停止前先禁用/注销，避免拉起。绝不按 `node.exe` 泛杀所有 Node 进程。
- **卸载**：`npm run service:uninstall`（可加 `-- -PurgeData`）；注销 `HosoTimetable` 与 `HosoTimetable-Watchdog`（若存在）、删除启动文件夹中的 `HosoTimetable.lnk`、停止本服务并确认端口释放、删除 `<DATA_DIR>/launcher` 与当前安装的 `install-state.json`。默认保留 `<DATA_DIR>` 下的 `data/`、`cache/`、`logs/`、`runtime/`（可再次安装复用）；`-PurgeData` 时仅删除确认为本应用的 `<DATA_DIR>`（要求路径等于默认 `%LOCALAPPDATA%\HosoTimetable` 或当前配置的目录且存在 `install-state.json` 标志），不递归删除未知目录。输出实际删除/保留项。
- **启动后状态**：`npm run service:status` 打印任务/启动项模式、任务状态（`Get-ScheduledTaskInfo`）、health JSON 摘要（cache/state、generatedAt、nextRefreshAt、version、pid）、端口监听与 `npm run doctor` 关键项；不修改任何东西。

### 6.3 日志、健康检查与诊断

- `logs/server.log` 为 JSON Lines（一行一个 JSON），字段：`ts`（ISO UTC）、`level`（info/warn/error）、`event`、`runId?`、`trigger?`、`durationMs?`、`code?`、`message?`、`attempt?`、`data?`（只放白名单小字段如 `pages`、`items`、`hits`，不放 Token/原始响应）。事件至少：`server.start`（version/port/dataDir/launcher）、`refresh.start`、`refresh.retry`、`refresh.success`（durationMs、weekTotal、seasonTotal、requests、bangumiMode）、`refresh.failure`、`cache.corrupt`、`refresh.backoff`、`schedule.due`、`http.error`（5xx）、`server.stop`。同时输出 `console.log/error` 便于 `npm run dev`。单文件 5MB 轮转：先删除 `.1`，`server.log` → `server.log.1`，新文件；启动时也检查一次大小。写日志失败不得影响主流程（fallback console，且 doctor 提示权限）。
- `logs/watchdog.log` 纯文本一行事件（时间、ok/fail、动作），同样 5MB 轮转；`logs/install.log` 只增写安装/升级/卸载步骤与结果。
- `GET /api/health` 是唯一机器可读状态；`scripts/health-repair.ps1` 的判定：200 且 JSON `app === 'hoso-timetable'` → 正常；`refreshing === true` 且 `refreshStartedAt` 距当前已 >90 秒（`refreshStartedAt` 是本次刷新开始时间，不是完成后的 `lastAttemptAt`；连续两次检查确认）→ 判定挂死，停服务再经任务启动；端口无监听且连续 2 次检查失败 → 经主启动器拉起；端口在监听但 health 不符或不可解析 → 只记日志、不杀进程（交 doctor/runbook 处理）。拉起动作节流 2 分钟（`logs/watchdog.last` 时间戳）；登录或主任务刚启动后的 30 秒宽限期不动作，避开启动竞态；连续失败不改变任何配置或缓存。
- `npm run doctor`（只读）：Node 版本、项目路径、dist 是否存在、install-state 与两个任务/启动项是否存在、health 身份/版本/缓存状态、数据目录可写与剩余空间、端口占用者、AniList 极简查询延迟、jsDelivr bangumi-data 元数据/HEAD 延迟、是否启用代理、本机时钟与响应 `Date` 偏差（>5 分钟告警）；逐项输出 `[OK]/[WARN]/[FAIL]` 与中文建议，存在 FAIL 时退出码非 0。不提交刷新、不修改配置。

### 6.4 安全

- **网络暴露**：默认 `127.0.0.1` only；Express `app.set('trust proxy', false)`。所有请求（含静态与 API）校验 `Host` 属于允许集合：`127.0.0.1:<port>`、`localhost:<port>`、`[::1]:<port>`（非回环模式用配置的 host:port；`--dev-api` 额外允许 `localhost:8788`、`127.0.0.1:8788`）；不匹配返回 403 纯文本，防 DNS rebinding。不输出 CORS 头；带 `Origin` 的预检不返回允许响应。
- **POST `/api/refresh` 防护**：必须 `Content-Type` 为 `application/json`（415 否则）；若存在 `Origin`，其 host 必须与请求 `Host` 一致（`--dev-api` 模式额外允许 `http://localhost:5173` 与 `http://127.0.0.1:5173` 作为 Vite 代理前端来源）；若存在 `Sec-Fetch-Site`，必须是 `same-origin` 或 `none`；否则 403。无 Origin/Sec-Fetch-Site 的本机 CLI 请求（curl/脚本）可进入 token/冷却检查。手动冷却 10 秒（429 + `Retry-After`）。`authRequired` 时用 `Authorization: Bearer` 常量时间比较（双方 SHA-256 后 `timingSafeEqual`）；token 不进日志/错误/health/前端存储。非回环且无 token → 启动退出码 2。
- **URL 与内容**：服务端只输出 §2.6 白名单 URL；其它外部数据（简介）去标签后作为纯文本由 React 文本节点渲染，不 `dangerouslySetInnerHTML`；外链 `target="_blank" rel="noopener noreferrer"`；CSP 不允许内联脚本与第三方脚本。
- **安全响应头**（生产静态与 API 都带；开发由 Vite 接管前端时不强求 CSP）：`Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.anilist.co; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`；`X-Content-Type-Options: nosniff`；`Referrer-Policy: no-referrer`；`X-Frame-Options: DENY`；`Permissions-Policy: camera=(), microphone=(), geolocation=()`。`style-src 'unsafe-inline'` 仅因 React 内联 `style` 属性（柱高、进度）；脚本无内联，主题初始化用外部 `/theme-init.js`。
- **Express 细节**：`app.disable('x-powered-by')`；`/api/*` 先于 SPA 回退；未知 API 404 JSON；JSON body 大小上限 10kb；`compression()` 仅压缩 >1KB 的文本/JSON/静态资源；静态资源 `assets/*` 长缓存 `public, max-age=31536000, immutable`，`index.html` 与 `/theme-init.js` `no-cache`；错误处理中间件只回中文通用消息 + `runId`，堆栈只进日志；`NODE_ENV=production` 下不输出开发堆栈。
- **文件安全**：数据目录默认位于当前用户 `%LOCALAPPDATA%`，安装器不放宽 ACL；`schedule.corrupt-*` 隔离文件不自动删除；`-PurgeData` 仅删除验证过的应用目录；日志不写完整代理 URL、token、请求头。

### 6.5 性能与资源预算

| 指标 | 预算 | 验证 |
| --- | --- | --- |
| 服务监听 | 启动后 <1s 可用（不等首次抓取） | 启动日志/health 计时 |
| 首屏 LCP（本机缓存就绪，1440×900，冷加载） | ≤1.5s | Playwright 本地 dist 服务计时 |
| 首屏可见内容 | T1 条件（至少 1 条完整放送行）；CLS ≤0.05 | E2E 断言 + 固定尺寸检查 |
| 缓存 GET `/api/schedule` | 本机 p95 ≤50ms（约 80–150 条，gzip 后 ≤200KB） | 集成测试循环 50 次计时 |
| 整轮刷新 | ≤55s 硬上限；健康情况 ≤10s | 服务端计时 + 日志 `durationMs` |
| 常驻内存 RSS | ≤150MB（空闲/单缓存） | `service:status`/任务管理器/doctor |
| 空闲 CPU | 10 分钟平均 <1%（仅 10 分钟看门狗与秒级前端时钟，服务端无轮询） | 本机观察 |
| 缓存文件 | `schedule.json` ≤2MB；bangumi 缓存 ≤12MB；数据目录（不含 runtime）≤30MB | 契约/doctor |
| 日志 | 单文件 5MB 轮转 1 份（server/watchdog 各自），install 日志 ≤2MB | 实现/检查 |
| 字体与资源 | 仅加载实际使用的 Saira/Noto 分片；封面懒加载并固定宽高比；不打包游戏素材 | 构建体积检查 |
| 浏览器支持 | 当前 Edge/Chrome/Firefox；不支持 IE | E2E 使用系统 Edge |

- 服务端启动后把校验通过的快照常驻内存，GET 不读盘、不重算抓取；每次响应只做轻量运行时 meta 计算与 JSON 序列化。
- 封面使用 AniList CDN 原 URL 显示；列表 44×62 懒加载，详情 2:3；不下载/不代理图片（个人使用、减小实现面）；断网时占位而不裂图。仅给首屏第一条可见封面 `fetchpriority="high"`，其余 `loading="lazy"`。

---

## 7. 验证与验收

### 7.1 需求追踪矩阵

| ID | 需求 | 验收口径 | 主要验证 |
| --- | --- | --- | --- |
| R1 | 本周排期完整，含跨季续播/长期连载，过滤成人/非动画 | 本周 `[start,end)` 内所有合格 airing 都成为 item；同一作品多场次保留；`episode=null/0` 不丢 | 单元/转换 + live smoke |
| R2 | 北京时间周/季/ISO 周/04:00 边界 | §2.3 矩阵全过；`TZ=UTC` 与 `TZ=America/New_York` 下结果相同 | 单元（多时区） |
| R3 | 倒计时与状态（含 duration 回退） | §2.4 四个边界精确；缺失 duration 回退 30；跨午夜/周切换行为 | 单元 + Playwright `page.clock` |
| R4 | “下一部/正在播出/已全部播出”回退 | 三层回退与侧栏一致；无未来有正在播出时正确 | 单元 + E2E |
| R5 | 七日轨切日与今天标记 | 7 个按钮可达、真实计数/柱高、移动端每列 ≥44px；今天标记跨午夜更新 | E2E + 键盘检查 |
| R6 | 全周搜索 + IME + 归一化 + 清空 | 中文组合中不筛选；提交后 150ms；清空退出；结果带星期；稳定排序 | 单元（search 纯函数）+ E2E |
| R7 | 类型筛选稳定候选集 + 更多 | 固定全周频次；选中项不消失；0 计数禁用；一次清除两层 | 单元 + E2E |
| R8 | 详情弹窗与字段回退 | 字段空态文案、外链白名单、焦点回原行、Esc/遮罩 | E2E + 单元（映射） |
| R9 | 手动刷新单入口 + 冷却 + 成功/失败 | 唯一按钮；打开即发或口令；429 倒计时；成功更新/toast；失败保留旧数据与黄旗 | 集成 + E2E |
| R10 | 04:00 自动刷新、周切换、补刷与退避 | 定时/看门狗/启动均按 §4.6；最多 5 次退避；成功后不重复 | 单元（假计时器）+ 集成 |
| R11 | 缓存原子、跨进程锁、损坏自愈、状态分离 | 写入原子；失败不覆盖；损坏改名并进入 202；lock 互斥 | 集成（临时目录） |
| R12 | 外部源健壮性 | 超时/429/5xx/GraphQL errors/bad JSON/超限/空页/预算；bangumi 降级；标题匹配唯一 | 集成（mock fetch）+ live |
| R13 | 页面状态齐全 | §5.6 的 0–7 优先级与 6 种空态逐项出现，文案/动作正确 | E2E（路由拦截/夹具） |
| R14 | 视觉规范与主题 | 单强调色预算、无圆角/渐变/投影、对比度表、浅深主题、内容不溢出 | E2E + 截图目检 + 对比度脚本 |
| R15 | 响应式 375/768/1440 | 无横向滚动；各断点布局/触控目标符合 §5.7 | E2E 三档 |
| R16 | 键盘/读屏/焦点/减少动效 | Tab 顺序、可访问名、焦点回退、reduce 下静态替代与禁用动画 | E2E + 手动读屏抽查 |
| R17 | 安全 | Host/Origin/Sec-Fetch-Site/Content-Type 校验；CSP/头；URL 白名单；token 规则；无敏感日志 | 集成契约 + 手动检查 |
| R18 | Windows 后台常驻 | 安装/状态/启动/看门狗修复/升级回滚/卸载全部通过（`-DryRun` + 实际一次） | PowerShell 测试 + 手动验收 |
| R19 | 可诊断与可运维 | health 身份字段、日志事件、doctor、runbook 覆盖常见故障；错误带 runId | 集成 + 清单检查 |
| R20 | 许可与署名 | 页脚/README/THIRD-PARTY-NOTICES 包含 AniList、bangumi-data CC-BY-4.0、字体 OFL、endfield-ui 非商业许可、Node MIT | 清单审查 |

### 7.2 测试分层与夹具

- **默认离线**：`npm test` 用 Node 内置测试运行器（`node --test`），不访问外网；所有第三方响应、时钟、文件系统通过注入/临时目录/本地 mock HTTP 控制。`npm run test:e2e` 用 Playwright（devDependency，优先 `channel: 'msedge'`，通过 `page.route` 拦截 `/api/*`），测试夹具放在 `test/fixtures/` 并明确标记“测试数据”，不进入生产构建与界面；`npm run test:live` 显式可选，访问真实 AniList/jsDelivr，超时 60s。
- `npm run verify` = `tsc --noEmit` + 离线单测/集成 + `vite build`。`test:e2e` 在浏览器可用时单独跑；Windows 安装脚本有 `-DryRun` 模式（不注册任务、不写数据目录，只校验并输出将执行的动作），另有真实安装验收步骤（交付前手动执行一次）。
- 纯函数共享：`shared/time.js`、`shared/search.js`、`shared/airing.js`、`shared/format.js` 作为无依赖 ESM，前后端共用并由 Node 单测直接导入；React 只做状态与渲染。
- 集成测试（`server/__tests__/api.test.js`、`refresh.test.js`、`scheduler.test.js`、`security.test.js`）：启动真实 Express app 在 `127.0.0.1:0` 用 fetch 请求；使用临时 `DATA_DIR`；mock fetch 返回夹具；scheduler 注入可推进的时钟/计时器；Windows 脚本以 PowerShell `-DryRun` 和生成文件解析验证，不在默认单测中注册真实任务。
- E2E（`tests/e2e/*.spec.ts`）：构建后的 `dist` 由测试用 Express 提供，`/api/*` 由 `page.route` 按场景拦截；`page.clock.install()` 控制 `Date`/定时器；用 `addInitScript` 注入时钟偏移；截图保存到 `test-results/`（交付前人工目检）。
- 验收/探索：`npm run refresh` 真实拉取一次、`npm run service:install` 实际安装一次、`npm run doctor`、`service:status`、真实结束进程后看门狗拉起验证写入交付记录（不是默认 CI 必须）。

### 7.3 关键用例（必须覆盖）

**时间/调度**：周日 23:59 / 周一 00:00 / 周一 03:59 / 04:00 整点 / 04:00:00.000 / 23:59:59.999；04:00 前后 `nextRefreshAt`；跨年 `2026-12-28` W53 与 `2027-01-04` W01；跨季周 `seasons` 两项与去重；`TZ=UTC`、`TZ=America/New_York` 跑同一组断言；`airingAt == weekStart` 被包含、`== weekEnd` 被排除（验证传给 AniList 的 `weekStart-1`）；`generatedAt` 等于边界时满足；睡眠跳过多个边界只补一次；退避 5 次后停止与手动重试绕过；周切换成功/失败两种。

**转换/契约**：多场次同作品保留；`episode=null/0` 保留；成人/非 ANIME 被过滤且不计数；空 `airingSchedules` 原始 0 → `empty_schedule_payload`；原始 >0 但过滤后 0 → 合法空周；`format` 各值；`titleTranslate` 按 ID 与唯一标题命中、歧义不命中；中文名回退链；别名去重；三字段标题相同去重；HTML 实体/标签清洗、2000 码点截断；URL 白名单（`javascript:`、非 https 官方站、非 `*.anilist.co` 封面）；评分/集数/时长空值；不变量与 Ajv 校验；同 `airingAt` 排序稳定；描述含 HTML 不执行。

**刷新/缓存/锁/API**：单飞并发 5 个 POST 只发一轮外部请求；手动 10 秒冷却 429 + `Retry-After`；定时/看门狗不被冷却阻塞；429 `Retry-After` 秒与 HTTP date；5xx 退避；超时/预算耗尽；GraphQL 200 `errors` 不重试；bangumi 失败降级且刷新仍成功；写临时文件失败/rename EPERM 重试成功与最终失败（旧缓存不变）；损坏 JSON/schema 不符/不变量失败 → 改名 `.corrupt-*` → 202 → 刷新恢复；`status.json` 与缓存归属周匹配（旧失败不覆盖新成功）；跨进程锁占用/陈旧锁抢占；GET 200/202/503 全状态；未知 `/api` 404 JSON 不回退 index；`/api/refresh` 非 JSON 415、跨站 Origin 403、错 Host 403、缺 token 401、正确 token 200、非回环无 token 启动失败；health 字段完整且 `app` 正确。

**安全/静态**：CSP 等响应头；`/assets/*` 长缓存 vs `index.html` no-cache；dist 缺失时 503；gzip 生效；`theme-init.js` 无内联脚本；日志不含 token/代理凭据/原始响应；`-PurgeData` 只删验证过的目录（dry-run/临时目录测试）。

**Windows 脚本**：生成的 VBS/PS1 引号转义（空格路径、非 ASCII 路径字符串转义函数单测）；`-DryRun` 输出任务参数；端口占用非本服务时失败并显示 PID；旧服务升级成功切换/新版本 health 失败回滚旧版本；卸载默认保留数据、`-PurgeData` 删除；watchdog 判定（正常、无监听、非本服务占用、`refreshing` 超 90s 挂死）；`service:status` 在任务不存在时友好报错。

### 7.4 页面级验收脚本（Playwright 可执行；夹具或 `page.clock` 注入）

| # | 前置 | 操作 | 期望 |
| --- | --- | --- | --- |
| P1 | 夹具：2026-12-19 周六 19:00 本地时钟，缓存就绪（81 条/12 条今日，含长标题/无封面/无评分/无简介一条） | 打开 1440×900，等待加载完成 | LCP ≤1.5s（本地）；首屏不滚动可见 h1、看板、七日轨、至少 1 条完整放送行；`scrollWidth===innerWidth`；无横向滚动 |
| P2 | 同上 | 点七日轨“周三” | `aria-pressed=true` 移到周三；列表标题“周三更新”；所有行 weekday=3；今天标记仍在周六；隐藏状态区播报“已切换到周三，N 条更新” |
| P3 | 同上 | 在搜索框用 `compositionstart` 输入“药屋”未结束，再 `compositionend` | 组合期间列表不变、不闪；结束后 ≤300ms 出现结果；标题“搜索结果”；每行带星期标签；命中中文/原名/别名至少各 1 个夹具 |
| P4 | 搜索非空且选中类型“奇幻” | 点 `清除` 或空态 `清除搜索与筛选` | 空态按钮一次清两层，回到按日模式，`genre='全部'`，日期不变；`role=status` 播报 |
| P5 | 夹具含今日 0 条、下一部在周三 | 打开（默认今天） | 显示“今天没有新一集播出。”与“下一部在周三 …”；点“查看周三放送”后切到周三并看到行；看板仍显示下一部倒计时 |
| P6 | 夹具含同作品多场次、无 duration、`episode=null` | 切到对应日期并推进时钟 | 同作品两行均出现；无 duration 作品在开播 30 分钟后才转“已播出”；`episode` 空显示“集数未定” |
| P7 | 时钟 `23:59:30`，`followToday=true` | 推进 40 秒过午夜 | 今日标记与 `day` 跟随新日期；搜索/类型清空；行状态按新日期更新 |
| P8 | 时钟周日 23:59:50，客户端进入新周；拦截 GET 顺序：两次 200（仍是上周、`isStale=true`）→ 一次 200（新周），另测失败分支 | 推进到周一 00:00:05 并等待轮询 | 第一次旧周 200 **不**改变列表/标题/日期；提示“缓存还属于上一周，正在载入本周数据…”；间隔约 2 秒请求，新周 200 后重置为今天并退出等待态；失败分支保留旧列表并显示对应过期黄旗（无 `lastError` 用优先级 4 超时文案，有则用优先级 3 合并句），15 秒后停止轮询 |
| P9 | 路由拦截 `POST /api/refresh` 延迟 2s 后 502；已有缓存 | 点命令栏“更新数据”，等 2.5s | 弹窗先显示工作态不确定进度条（reduce 下静态 + 文案）与忙碌按钮；502 后弹窗出现黄旗原因、`重试`/`关闭`；主列表仍是旧 81 条；顶部黄旗出现；无红色 |
| P10 | POST 成功夹具 | 点击更新 | 弹窗成功摘要；主界面替换为新数据；toast 真实条数；命令栏按钮完成态只闪一次；黄旗消失 |
| P11 | 无缓存：GET 首次 202 两次后 200 | 打开并轮询 | 显示准备中与不确定进度条（reduce 静态）；轮询后进入正常；失败 503 时显示“数据暂时没有到达”+重试面板 |
| P12 | 夹具 `isStale=true` 且 `lastError` 非空 | 打开 | 只显示优先级 3 的合并黄旗句，不堆叠两条；旧列表可浏览；`更新数据` 可用 |
| P13 | 详情：打开第一条，检查焦点/读屏 | 键盘 Enter → Tab 循环 → Esc | 焦点进入弹窗；原生模态；关闭后焦点回触发按钮；无封面/无评分/无简介夹具出现占位与对应空态；外链 `rel` 与 `href` 白名单正确 |
| P14 | 主题：浅/深两套 | 系统深色首次访问；点击切换；刷新 | 首屏无主题闪烁；切换后 token 生效；`localStorage` 记住；对比度脚本读取 computed colors 校验关键组合 ≥ 表值；主题按钮 `aria-label` 正确 |
| P15 | 375×812 / 768×1024 / 1440×900 | 加载并遍历主要状态 | 无横向滚动；命令栏不换行重叠；七日轨 7 列目标 ≥44px；375 触控 chips ≥44px；长标题截断不爆版；详情/更新弹窗可滚动、关闭固定可见 |
| P16 | `reducedMotion:'reduce'` | 打开、刷新、切日、切主题 | 无无限动画；不确定进度显示静态替代文案；内容完整；toast 仍显示但无过渡 |
| P17 | 焦点/语义审计（axe 或人工）+ 键盘全程 | Tab 走完、开/关两弹窗、跳过链接 | 无不可见焦点；无“按钮内嵌套按钮”；`h1` 唯一；可访问名不含每秒变化的秒数；状态播报不刷屏；跳转链接生效 |
| P18 | 类型筛选夹具 | 选中“机甲”后输入关键词使其计数为 0；点更多/收起 | 选中 chip 不消失且保持选中态；其他高亮稳定；更多展开/收起保持选中项可见；可见结果与 aria 名称一致 |

### 7.5 交付前清单（设计批准并在实现阶段执行后记录结果）

- [ ] `npm run verify` 通过（typecheck、离线测试、构建）；`npm run test:e2e` 全部通过（P1–P18 视环境可执行项）；`npm run test:live` 记录一次真实结果。
- [ ] 真实 `npm run refresh` 后数据核对：`seasonTotal/weekTotal/dayCounts` 与原始接口独立核对；标题非空、中文命中数记录；不变量通过。
- [ ] 视觉目检：1440/768/375 三档 × 浅/深主题截图核对：首屏预算、黄色面积、切角/留白、无 `·`、无数值重复 KPI、无模板占位；字体/等高线加载正常。
- [ ] 交互检查：唯一更新入口、冷却、成功/失败/关闭后台继续、今天 0 条、搜索 IME、筛选更多、焦点回退、reduce 静态替代。
- [ ] Windows 实际安装：`npm run service:install` → 任务与看门狗存在 → 服务无窗口运行 → `service:status`/`doctor` 正常 → 结束进程后 ≤5 分钟被看门狗拉起（记录实际间隔）→ `service:uninstall`（先不带 `-PurgeData` 验证数据保留，再按需测试 `-PurgeData` 在临时副本/临时数据目录）→ 最后重新安装为交付状态。
- [ ] 许可与文档：`THIRD-PARTY-NOTICES.md`、`README.md`、`docs/runbook.md` 与本设计一致；页脚署名完整；LICENSE 副本在 vendor 目录。
- [ ] 无未解决 P0/高优先级缺陷；遗留项明确写进交付说明。

---

## 8. 风险、许可与运维

### 8.1 风险登记与缓解

| 风险 | 可能性/影响 | 缓解 |
| --- | --- | --- |
| 本机网络到 AniList 不稳定或被重置 | 中/高 | `fetchJson` 超时+重试+代理；保留旧缓存；doctor 检测；不因 04:00 失败清空数据 |
| bangumi-data 下载体积大/慢或节点失败 | 中/中 | 固定版本+ETag+24h 缓存+本地快照回退；不阻塞刷新成功；超时上限 20s |
| 标题匹配错配（同名/多译名） | 中/中 | 只用 AniList ID；标题匹配仅唯一候选；歧义返回原名；记录未命中数 |
| 跨午夜/周切换导致界面状态错位 | 中/高 | 单一 `useNow` + 服务端偏移；`followToday` 规则；周切换重新 GET；Playwright `page.clock` 验收 P5–P8 |
| 休眠错过 04:00 / 进程崩溃 | 高/中 | 启动检查 + 服务内看门狗每 10 分钟 + 周切换即时补刷；任务 RestartCount；外部 `HosoTimetable-Watchdog` 每 2 分钟巡检并拉起（连续 2 次失败才动作） |
| 恶意网页触发 localhost 刷新 | 低/中 | Host 白名单、Origin/Sec-Fetch-Site/Content-Type 校验、无 CORS、手动冷却 10s、CSP 禁止外连 |
| Windows 计划任务被策略禁用/VBS 被移除 | 低/中 | 探测 VBS 可用性，回退 PowerShell 启动器与启动文件夹；安装后明确报告实际模式；runbook 给出验证/修复 |
| 升级中断导致服务不可用 | 低/高 | 构建与测试在停服前完成；目录/启动器/状态快照与回滚；health 身份/版本校验；保留 `dist.prev` |
| 端口 8787 被其他程序占用 | 中/中 | 安装前检测并显示占用 PID/名称；配置端口；health `app` 身份防止误判 |
| 用户误以为 04:00 是 UTC / 本机时钟不准 | 低/中 | 全站标“北京时间”；服务端/客户端 `Date` 偏差提示；测试固定多时区 |
| 字体/素材许可问题 | 低/高 | 只复用允许的 kit 代码 + OFL 字体；不放游戏素材；CC-BY-4.0 署名；非商业许可在文档中说明 |
| 数据源结构变更（AniList/bangumi-data 字段） | 中/中 | Ajv 契约校验；失败保留旧缓存；错误码/日志/doctor；README 记录接口版本与排查入口 |
| 页面信息过载/首屏挤掉列表 | 中/中 | 首屏预算与 P1 验收；文案/计数去重；数字只在主位置出现 |

### 8.2 依赖、许可与署名

| 组件 | 用途 | 版本（lockfile 为准） | 许可/署名要求 |
| --- | --- | --- | --- |
| React / React DOM | UI | 19.3.x | MIT；保留版权声明 |
| Vite + @vitejs/plugin-react | 构建（dev） | 8.4.x / 6.x | MIT；仅 dev 依赖 |
| TypeScript | 类型检查（dev） | 最新稳定 | Apache-2.0；仅 dev |
| Express | HTTP 服务 | 5.3.x | MIT |
| compression | gzip | 1.8.x | MIT |
| Ajv | JSON Schema 校验 | 8.20.x | MIT |
| undici | 代理 dispatcher（可选运行时） | 8.14.x | MIT |
| bangumi-data | 中文标题/链接数据快照与远端 | 0.3.x（当前 0.3.241） | **CC-BY-4.0**：页脚、README、THIRD-PARTY-NOTICES 署名；注明数据来源 Bangumi 社区；远端固定版本+本地快照 |
| @fontsource-variable/saira | Saira 可变字体 | 5.3.x | OFL-1.1；附许可证，THIRD-PARTY-NOTICES 记录 |
| @fontsource-variable/noto-sans-sc | Noto Sans SC 可变字体 | 5.3.x | OFL-1.1；同上 |
| @playwright/test | E2E（dev） | 1.66.x | Apache-2.0；仅 dev/测试 |
| endfield-ui skill 资产 | `endfield.css`、等高线 SVG、tokens 参考 | 本仓库安装快照 | **PolyForm Noncommercial 1.0.0**：本项目为个人非商业使用；随 `src/vendor/endfield/LICENSE` 附带许可，不用于商业产品；如未来商用需替换资产 |
| Node.js 运行时副本 | 后台独立运行 | 本机现有 Node ≥20.19 | MIT；runtime 旁附带 Node 许可声明/THIRD-PARTY-NOTICES 提及 |
| AniList GraphQL | 主数据 | 公共 API（非官方隶属） | 遵守公开使用条款与限流；页脚说明“非官方、无隶属”；封面仅个人本机显示，不再分发 |
| bangumi.tv | 条目外链 | — | 仅外链与名称引用，不抓取网页 |

`THIRD-PARTY-NOTICES.md` 汇总以上依赖名称、版本、版权与许可链接；页脚放入简短署名（AniList、bangumi-data / CC BY 4.0、字体 OFL、endfield-ui 非商业说明与仓库链接）；不展示任何游戏官方素材或商标。

### 8.3 运维手册（设计阶段约束，实现阶段产出 `docs/runbook.md`）

| 现象 | 排查 | 处置 | 验证 |
| --- | --- | --- | --- |
| 打开 `127.0.0.1:8787` 连接被拒 | `npm run service:status`；`npm run doctor`；看 `logs/watchdog.log` 与 `install.log` | `npm run service:start`，或重新 `npm run service:install`；看门狗在约 2–4 分钟内自动拉起（启动文件夹回退模式无看门狗，按提示重装） | health 200 且 `app=hoso-timetable` |
| 页面“数据暂时没有到达” | `npm run doctor` 看 AniList 连通/代理/时钟；查 `server.log` 的 `errorCode/runId` | 恢复网络/代理或等待退避；点击“重试更新”；不可达时用 `HOSO_HTTPS_PROXY` | 刷新成功或 GET 200 |
| 黄旗“自动更新失败，正在使用旧数据” | 看 `lastError`、`server.log` 中 `refresh.failure`；doctor 查限流/超时 | 网络恢复后命令栏更新；检查系统时间偏差；持续 429 时等一个窗口 | 新 `generatedAt`、成功 toast |
| 周一/跨季仍显示上周旧数据 | health 的 `cache.weekStartDate`、`isStale`；日志是否有 `schedule.due` 和失败 | 若看门狗未跑：查任务/看门狗日志；手动“更新数据”；必要时重装 | `meta.weekStartDate` 为当前周一，`isStale=false` |
| 04:00 没自动更新但 04:30 后恢复 | 电脑可能休眠/关机；看 `server.log` 启动/补刷记录 | 无需处理，唤醒/启动后看门狗应补刷；若未补刷，确认看门狗任务与 `status.json` 退避是否到上限 | 日志出现补刷成功 |
| 缓存损坏（health 无数据） | 看 `logs/server.log` 的 `cache.corrupt` 与 `schedule.corrupt-*` | 服务会自动重刷；失败按上条处理；不要手动改 JSON | 新的 `schedule.json` 通过校验，隐藏 error |
| 端口 8787 被占用 | `npm run doctor` 显示占用 PID/进程名 | 停占用程序，或改 `<DATA_DIR>/config.json` 的 `port` 后重新安装服务 | health 在新端口返回 200 |
| 登录后服务没起 / 计划任务报错 | `Get-ScheduledTask HosoTimetable`、`Get-ScheduledTaskInfo`；`install-state.json.mode`；`logs/install.log` | 重新 `npm run service:install`；若回退启动文件夹，检查 `shell:startup` 的 `.lnk` 与 VBS 是否被安全软件拦截 | 任务 Running 或看门狗拉起；health 200 |
| 升级失败 | 查看 `install.log` 最后失败步骤；`dist.prev`/旧启动器是否恢复；旧服务是否在跑 | 修复后重跑 `npm run service:install`；手动恢复：把 `dist.prev` 改回 `dist` 并按旧 `install-state.json` 启动 | 旧/新版本 health 正常 |
| 卸载后仍有进程/自启 | `npm run service:status`；任务计划程序；启动文件夹 | `npm run service:uninstall -- -PurgeData`（确认数据目录），手动结束残留前先确认命令行路径 | 任务/快捷方式/端口全部消失 |
| 页面中文名多为原名 | 查 `meta.sources.bangumiData.mode` 与 unmatched；doctor 看 jsDelivr | 会自动用本地快照；检查 `node_modules/bangumi-data` 是否完整、重新安装 | mode 非 `none`，中文命中恢复 |
| 更新按钮一直忙碌 | health `refreshing` 与 `lastAttempt`；日志是否有锁/挂死 | 等 55 秒；挂死由看门狗 90 秒检测重启；或 `npm run refresh` 看错误 | 请求返回 200 或可读错误 |

README 还应包含：快速开始（开发/生产/刷新/测试/安装/卸载）、访问地址、数据目录与重置方法（备份/删除 `data/schedule.json` 会自动重建）、配置项、许可、目录结构、常见问题链接到 runbook。

---

## 9. 本轮评审与自审

### 9.1 两份评审的处置摘要

| 来源 | 首轮分数 | 主要缺口 | 本版处置位置 |
| --- | --- | --- | --- |
| 工程评审（主任工程师/测试架构师） | 5/10 | 非跨季周漏跨季连播；缺契约与不变量；刷新状态机/超时/预算/锁不完整；缓存损坏与状态分离未定义；看门狗无退避、无进程外监督；localhost CSRF/Origin/CSP 未定义；Windows 安装无端口身份、配置通道、升级回滚；无日志/doctor/测试矩阵/runbook/许可 | §2.1–2.3、§2.6、§4.2–4.7、§6.1–6.5、§7.1–7.5、§8.2–8.3 |
| 产品/界面评审（资深产品设计师/前端负责人） | 6.5/10 | 缺用户任务脚本；按钮重复/主按钮无动作；黄色过度使用；`·` 标点与切角/变体卡不合规；搜索/类型/空态状态机缺失；跨午夜/跨周/下一部回退未定义；IME/无障碍语义/焦点/375 七日轨/768 断点/弹窗尺寸/对比度/reduce 静态替代/页面验收脚本缺失 | §1.2、§5.1–5.10、§7.4、§9.2 |
| 复评（独立评审人） | 8.8/10 | 修后复评仍指出 5 项：周切换 200 旧周被误当成功；安装器 `npm run build` 会清空正在服务的 `dist`；挂死判定误用完成时间 `lastAttemptAt`；合法空周「更新数据」按钮/文案与黄色白名单不一致；冷却数据来源、503 `attemptedAt`、详情 641–719 断点、空列表表头、开发代理 Host/Origin 未定 | 已分别修入 §5.5 周切换等待态与 P8、§6.1–6.2 `typecheck`/`build:next`/`dist.next`、§4.3+§4.6+§6.3 `refreshStartedAt`、§5.2/§5.6、§4.2 `manualCooldownSec`/`attemptedAt`、§5.4+§5.7 详情断点、§5.4 表头隐藏、§4.7+§6.4 开发 Host/Origin 例外 |

### 9.2 自审结论（对照两份评审的 P0/P1/P2 清单）

- 数据范围改为“本周 `airingSchedules` 为本、当季只作标签与当季开播数”，并保留半开窗、`weekStart-1`、多条放送不合并、`episode` 可空、格式不限、先过滤再计数；`schemaVersion` + JSON Schema/Ajv + 不变量 + 字段可空表已补齐。
- 刷新：定义四态与 GET/POST/health 全状态返回、单飞、跨进程锁、原子写、状态文件分离、损坏隔离、55s 预算、重试/Retry-After/GraphQL errors/响应上限、bangumi 降级、代理与时钟检查、快速冷却、`empty_schedule_payload` 与合法空周区分。
- 调度：纯函数 `getNextRefreshAt` + `setTimeout` 自续、10 分钟看门狗、单目标 5 次退避、周一 00:00 周切换即时补刷、04:00 例行刷新（周一两次为预期）、进程外超时重启与每 2 分钟看门狗任务；客户端跨午夜/跨周规则与时钟偏移。
- Windows：`%LOCALAPPDATA%` 数据目录、配置/环境/CLI 优先级、Node 固定副本与哈希命名、端口身份校验、任务设置、启动文件夹回退、隐藏启动器探测、升级暂存/回滚、按 pid+路径停止、诊断与卸载边界全部写明。
- 界面：唯一更新入口、首屏折叠预算与尺寸、数字去重、黄色预算（七日轨选中改墨底）、切角仅给可交互、文案去 `·`、三行变体卡、完整搜索/日期/类型状态机与 6 种空态、全局状态优先级表、375/768/1440 断点表、触控尺寸、读屏/焦点/对比度/reduce 替代、动效表与时长编排。
- 验证：R1–R20 追踪矩阵、离线默认测试分层与夹具、关键用例清单、P1–P18 页面验收脚本、交付前清单与 runbook 故障表。
- 结论：当前版本达到可进入编写实现计划的完整度，自评 **9.2/10**；剩余不确定性属于实现细节与外部服务实际响应，已在测试与降级路径中覆盖。若复评发现新的阻断项，先回到本文件更新，再写计划。

### 9.3 已定默认值（不再留给实现者猜）

- 重试：最多 3 次尝试，基础 1.5s/3s + 0–250ms 抖动；`Retry-After` 上限 10s；整轮预算 55s；单请求 15s；页数上限 10。
- 看门狗：服务内每 10 分钟检查 + 请求时轻量检查；自动单目标退避 +0、+2m、+15m、+1h、+4h 后停止；手动重试仅受 10 秒冷却限制；进程外每 2 分钟巡检（连续 2 次失败才拉起、登录后 30 秒宽限），刷新挂死阈值 90 秒，拉起节流 2 分钟。
- 状态与缓存位置：默认 `%LOCALAPPDATA%\HosoTimetable`；`schedule.json`、`status.json`、`refresh.lock`、`cache/`、`logs/`、`runtime/`、`launcher/`、`config.json`、`install-state.json`。
- 服务：`127.0.0.1:8787`；POST 冷却 10 秒；`requestTimeout` 90s；health 身份字段 `app: "hoso-timetable"`；开发 8788 + `.dev-data`。
- 界面：`motion: full`（首次一次入场）；黄色大面积仅下一部倒计时块（桌面同时仅看板那处用实心黄，侧栏卡片用墨底/黄线）；桌面 chip 36px/触控 44px；375 七日轨 46px 宽、88px 高；搜索去抖 150ms、IME 组合期间不筛选；倒计时 duration 缺失回退 30 分钟。
- 数据：AniList 为唯一致命源；bangumi-data 可降级；原始 `airingSchedules` 为 0 视为异常；原始 >0 过滤后为 0 为合法空周；`format` 全收、`episode` 可空、多场次保留。
