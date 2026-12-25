# 放送表（Anime Timetable）

个人当季新番周表：按北京时间（UTC+8）排进这一周的放送时间表。单仓库 Node ESM 项目，服务端只监听本机回环地址，浏览器与 Node 共用 `shared/` 里的无依赖纯函数。数据来自 AniList 公共 GraphQL 接口与 bangumi-data 快照，出版时间、封面、中文名按各自许可与版权说明使用，详见 `THIRD-PARTY-NOTICES.md`。

在线访问（GitHub Pages 静态快照，每天北京时间 04:17 自动更新）：https://victorthirty.github.io/hoso-timetable/

## 环境与前提

- Windows 10/11，Node.js 22.13 或更高（`node --version` 确认；服务端使用内置 `node:sqlite`）。
- 首次需要联网安装依赖和准备首份缓存；此后断网可用旧缓存浏览。
- 只在本机使用：默认 `127.0.0.1:8787`，不监听局域网或公网。仅在回环监听时对受控来源（本机 Vite 开发页、GitHub Pages 域名、`file://`）开放只读排期与追番/心跳接口的受控跨源访问（含私网预检 PNA）；手动刷新接口 `/api/refresh` 仍严格拒绝跨源。

## 快速开始

```bash
npm install
npm run dev
```

`npm run dev` 用 concurrently 并行拉起开发 API（`--port 8788 --data-dir .dev-data --db-path default --dev-api`）与 Vite `5173`，代理 `/api` 到 `http://127.0.0.1:8788`。开发 API 的日志与第三方原始缓存放在 `.dev-data`，但 `--db-path default` 让它与正式 `8787` **共用同一个默认 SQLite 业务库**，因此开发页（建议用 `http://localhost:5173` 访问）与正式页共享同一份排期和追番数据。测试显式传临时 `--data-dir` 且不带 `--db-path` 时，数据库仍隔离在各临时目录内。

生产与常用命令：

```bash
npm run build            # 类型检查 + 构建前端到 dist/
npm start                # 启动生产 API（默认 8787）
npm run refresh          # 本机生成或刷新一份缓存，不启动服务
npm run doctor           # 只读诊断，逐项 [OK]/[WARN]/[FAIL]
npm run typecheck        # tsc --noEmit
npm test                 # 离线单测：node --test "server/__tests__/*.test.js"
npm run verify           # typecheck + 离线测试 + build
npm run test:e2e         # build + Playwright（P1–P18 与 T12，离线拦截 /api/*）
npm run test:e2e:sqlite  # 真实 Express + SQLite 的多入口同步集成 E2E（独立临时端口与临时库）
npm run test:live        # 可选联网冒烟：AniList 极简查询 + jsDelivr HEAD，60 秒总超时
npm run build:standalone # 从 SQLite 读取排期，生成可双击打开的 番剧时间表.html（单文件快照）
```

后台常驻（Windows，普通用户权限即可，无需管理员）：

```bash
npm run service:install     # 预检、构建、注册登录自启与看门狗、启动服务
npm run service:status     # 只读查看常驻模式、任务、health、端口与 doctor 关键项
npm run service:uninstall  # 注销任务/启动项/启动器并停止服务，默认保留数据
npm run service:start      # 手动拉起本服务
npm run service:stop       # 只停止本服务（按 pid + runtime 路径 + 命令行校验）
```

安装/升级内部只调用 `npm run build:next`（写到 `dist.next/`），绝不调用会清空运行中 `dist/` 的 `npm run build`。安装器会跑 `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build:next` 三道门禁后再切换目录。

访问地址：构建并启动后打开 **http://127.0.0.1:8787**。`/api/health` 是唯一机器可读状态，身份字段为 `app='hoso-timetable'`。

### 关闭网页后自动停机

常驻服务默认在**所有网页都关闭约 15 秒后自动退出**，释放内存与端口；看门狗识别到 `idle-stop.flag` 标记后不会把它重新拉起。下次双击桌面启动脚本或执行 `npm run service:start` 时服务重新启动并清除该标记。

- 心跳：页面可见时每 5 秒 `POST /api/presence` 上报一次；标签页切到后台按 10 分钟 TTL 保活；关闭页面用 `sendBeacon` 上报离开。刷新页面、多个标签页只关一个都不会触发停机。
- 服务刚启动、页面还没打开过时不会自动退出（必须先有客户端连上过才进入空闲判断）。
- 本机双击的 `番剧时间表.html` 与本机浏览器打开的 GitHub Pages 在探测到本机后端在线后也会发送跨源心跳，避免它们正在使用时后端因无心跳而自动停机；后端不在线时它们暂停心跳与高频探测。浏览器无法远程启动已停机的本机服务，需先通过启动器或 `npm run service:start` 拉起。
- 自动停机期间 04:00 定时刷新不会运行；下次启动时若缓存已过期会立即补刷，HTML 内嵌兜底快照也不会自动更新。需要整夜常驻时用环境变量 `HOSO_AUTO_STOP=0`（或 `--auto-stop=false`）关闭该行为；开发模式（`--dev-api`）与公网部署（非回环主机）默认关闭。
- 诊断：`GET /api/presence` 返回当前在线客户端数、是否已 armed 与宽限期；`logs/watchdog.log` 中的 `idle skip` 表示看门狗因空闲停机标记而跳过拉起。

## 双击离线查看

项目根目录的 **番剧时间表.html** 是自包含单文件：JS、CSS、字体、底纹、图标和一份排期快照全部内联，不需要启动服务，也不需要联网，双击即可用浏览器查看。它是生成物，不作为源码提交；生成和刷新方式如下：

```bash
npm run refresh           # 先从 AniList 拉取最新排期到本机缓存
npm run build:standalone  # 再把缓存镶进 番剧时间表.html
```

后台常驻服务每次刷新成功后会自动回写这个文件的兜底快照，所以正常使用下无需手动执行。打开页面时它会**优先请求本机后端 `http://127.0.0.1:8787` 从 SQLite 读取排期**（2.5 秒超时），连不上后端时才回退到本浏览器上次成功的排期缓存与 HTML 内嵌快照。静态页仍不显示“更新数据”按钮；要手动触发上游更新，请打开 **http://127.0.0.1:8787**。封面图片来自 AniList，断网时会显示占位纹，不影响文字排期。


## 首屏、卡片与数据更新交互

- **紧凑刊头与今日状态带**：顶部深色命令栏保留唯一一处可见「北京时间」时钟标签和「本周放送」导航（锚点直达 `#schedule` 列表区，不被吸顶遮挡）。刊头只保留周次眉标、约 48–56px 的「本周放送」标题和一行周范围与季度；下方全宽横向状态带左侧为星期与短日期和大时钟，中间为最近一部（或正在播出，均可点开详情）与全页唯一的黄底倒计时块，右侧为「已播 X / Y 次」细进度条与不补零百分比。全播完或空周时状态带只显示对应回退句。
- **七日轨与放送行**：七日卡只含英文缩写、短日期、细柱条、更新次数（`次`）与「今日」标记，选中态高亮，屏幕阅读器名称含完整中文星期与次数。放送行保留日文原名弱化副行、标题单行省略，按日模式元信息只显示最多 2 个类型与十分制评分（跨日搜索模式才带周次日期），右侧为状态与「追番」按钮。
- **侧栏**：「接下来」（眉标 `// NEXT UP`）紧接今日状态带展示的主项之后列出最多 5 条后续紧凑队列，不重复主卡也不显示「待播 0 条」；「更新记录」只保留「上次更新」「下次更新」两行。
- **数据更新**：点击顶栏「更新数据」直接在后台拉取最新排期，按钮变为「更新中…」并禁用，期间可正常浏览和筛选；完成后只弹出一次轻提示（`排期已更新，本周 N 次`）并同步给读屏 live 区域，随后进入 10 秒冷却（按钮显示剩余秒数）。冷却结束绝不自动发起下一次更新，必须由用户点击。后台手动刷新不弹全局黄旗，成功也不开弹窗；仅管理口令或更新失败详情才打开精简更新弹窗（口令输错保留已输入内容，弹窗右上角唯一关闭，重试中途关闭弹窗后请求继续后台跑且失败不强行重开）。
- **首载失败**：显示「暂时拿不到排期」与唯一「重试」按钮；点击后先重新 GET 本地排期接口，若仍失败再触发一次上游刷新请求。

## 追番清单

主页放送行右侧的「追番」按钮（加号/对勾图标加文字，悬停或键盘聚焦「已追」时提示「取消」）、详情弹窗内的开关与「// FOLLOWING / 我的追番」面板实时同步：按 AniList `mediaId` 去重，列出中文名与本周最近未播的时间和话数；已追但本周无排期或全部已播的作品（含当季目录中的作品）排在末尾并标「本周无待播」，仍可在面板内点开详情或取消。桌面端该面板位于侧栏「接下来」与「更新记录」之间；窄屏（不超过 900px）有追番时移到放送列表上方，没有追番时不显示空面板（桌面空态只显示「还没有追番」）。

追番清单的权威数据存于本机服务端 **SQLite 数据库 `<DATA_DIR>/data/hoso.sqlite`**（`follows` 表），随数据库文件一起备份。只要在这台电脑上用浏览器打开以下入口，且本机后端在运行，它们读写的都是同一份追番：正式页 `http://127.0.0.1:8787`（或 `localhost:8787`）、Vite 开发页 `http://localhost:5173`、双击本地 `番剧时间表.html`、以及本机浏览器打开的 GitHub Pages `https://victorthirty.github.io/hoso-timetable/`。

- **首次迁移**：每个浏览器配置首次连上新后端时，会把它原 `localStorage['hoso-follows']` 里的 ID 以**并集只增**方式导入 SQLite（不会删掉其它入口已导入的追番）；成功后写入导入标记 `'hoso-follows-imported-v1'`，之后不再重复全量导入。
- **在线同步**：点击先乐观更新界面并写 localStorage 镜像 `hoso-follows`，再写服务端；同源标签通过 `BroadcastChannel` 秒级同步，跨源入口通过可见时每 5 秒轮询与切回页面立即拉取收敛。换浏览器（如 Edge 换 Chrome）只要都连上本机后端也共享同一份清单；但不同浏览器**离线期间**尚未同步的队列各自独立。
- **离线兜底与合并**：后端不在线时静态页仍可看缓存/内嵌排期，追番改动暂存到 `localStorage['hoso-follows-pending-v1']`，后端恢复后自动按绝对赋值重放合并进 SQLite。
- **GitHub Pages 的「本地网络访问」权限（本机 Edge 实测）**：`8787`、Vite `5173` 和本地双击 HTML（`file://`）跨源访问本机后端无需额外授权；而 GitHub Pages 是公网 `https` 源，本机 Edge 的 Local Network Access 权限默认拒绝公网源访问 `127.0.0.1`（报错 `Permission was denied ... loopback address space`）。需在 Edge 地址栏左侧网站设置/权限图标中把「本地网络访问」（Local Network Access）改为「允许」（或浏览器询问时允许），授权后页面下一轮轮询即自动切换到在线排期与同步追番；未授权期间 Pages 自动回退到内嵌/缓存排期、追番暂存本地队列，不会报错崩溃，授权后离线队列也会自动合并。
- **边界**：手机、其它电脑或外网访问者打开 Pages 时，请求的是他们自己电脑的 `127.0.0.1:8787`，不会连到这台电脑，也不与部署者同步；本功能不做跨公网同步。

## 当季目录与搜索

搜索框（眉标 `// SEARCH`，搜索结果标题旁计数显示「本周 X / 其他 Y」）覆盖**当季作品目录**：既搜本周 `items`，也搜顶层 `catalog` 中本季已完结、本周无排期的作品，匹配字段为中文标题、原名、罗马字、英文名与别名。点击任意日期退出搜索并保留已选类型筛选，不再暗地重置类型。

- **分组展示**：目录命中以独立分组（眉标 `// SEASON CATALOG`，标题「本周无排期（M 部）」）显示在本周结果下方。目录行左列显示开播日期（`MM.DD` 加「开播」，缺失时写「开播日未定」）而非重复写「本周无排期」；右侧状态徽标仅在状态有中文映射（如「已完结」）时显示，不直出未知英文原值、不写「未标注」，不构造播出时刻、不调用 `getAiringStatus`。点开详情时日期旁显示「本周无排期」小注（不占「本周播出时间」字段行），中文简介与追番均可用。目录分组只收 `mediaId` 不在本周 `items` 中的条目，按目录热度顺序去重；类型筛选同时作用于目录命中，本周 0 命中但目录有命中时不显示空态。搜索加类型组合无结果时，空态提供两个按钮：主按钮「清除类型，保留搜索」只清类型，次按钮「清空全部」同时清空关键词与类型。
- **目录元数据**：SQLite 排期快照（升级前遗留备份为 `data/schedule.json`）顶层 `catalog` 是可选的作品级数组（与 `items` 同源，不含 `airingId`/`airingAt`/`episode`/`weekday`/`date`/`time`），不参与 `dayCounts`/`weekTotal`/`weekMediaTotal` 与 `meta.sources.bangumiData` 命中统计，也不改变本周放送列表、看板与统计口径。目录查询失败沿用 AniList 致命策略：整轮刷新失败、保留旧缓存，不静默发布空目录。
- **旧缓存兼容**：`schemaVersion` 保持 `1`，无 `catalog` 字段的旧缓存仍合法；前端一律 `data.catalog ?? []` 兜底，按日列表与仅本周搜索照常工作，离线单文件内联的同一份文档也可搜目录。
- **合并部署顺序（不可逆）**：合并含当季目录的代码后，Windows 常驻服务仍运行旧版 `server/runtime.js`（本次 diff 未升级 `package.json` 版本号，安装器不会因此触发升级），下一次 04:00 自动刷新会按旧代码重写 `data/schedule.json` 并直接丢弃 `catalog`，造成「目录时有时无」的静默回归。必须先执行 `npm run service:stop && npm run service:start`（或 `npm run service:install`）让常驻进程加载新代码，再执行 `npm run refresh` 生成含 `catalog` 的缓存，最后执行 `unset HOSO_DATA_DIR && npm run build:standalone`（Windows PowerShell 用 `Remove-Item Env:HOSO_DATA_DIR -ErrorAction SilentlyContinue`）重建离线单文件。顺序不可逆：先 `npm run refresh` 只写一次缓存，旧服务在下次 04:00 仍会用旧代码覆盖并抹掉 `catalog`；旧代码未加载前重建 standalone 也只能内嵌无目录的旧快照。

## 中文简介与每季补译

详情弹窗优先显示中文简介，英文原文保留在 `description` 中并折叠在「查看英文原文」里；本地译库未收录中文简介时直接显示英文正文（不额外显示提示或简介来源标签），两者皆空时不渲染简介区。字段表只显示有值的项目（评分显示为十分制如 `8.4`，总话数显示为「共 N 话」，缺失评分或话数等字段行直接隐藏，不堆砌「未标注」）；类型以标签展示、制作公司显示在标题下方小字；无排期作品显示「本周无排期」小注。底部只保留追番主按钮与合法外链，关闭统一走右上角「关闭」或 Esc；眉标为 `// DETAILS`，不展示内部数据库编号。刷新时不接在线机翻、不抓外部中文源。

非中文标题（日文假名或英文）由本地中文标题库按 AniList `mediaId` 直接覆盖条目的 `title` 字段，列表、详情和「下一部播出」均显示中文；原名保留在 `titleNative` / `titleRomaji` / `titleEnglish` 中，照常可被搜索。标题库**未收录**或条目非法时保持原标题，不影响刷新。

简介库位于 `server/data/descriptions-zh.json`，按 AniList `mediaId` 字符串索引，格式如下：

```json
{
  "version": 1,
  "entries": {
    "160803": {
      "title": "作品原名",
      "zh": "简体中文剧情简介",
      "source": "self",
      "sourceUrl": null
    }
  }
}
```

- `zh` 必须是非空中文纯文本（至少含一个汉字、不含日文假名），不得粘贴日文原文或编造剧情；合并到 item 时超过 2000 码点截断为…（`…` 计入长度）。
- `source` 取 `bangumi`、`moegirl`、`zhwiki`、`official`、`web`、`self` 之一；采用中文网页时须核对该条目确为同一部作品且内容对应，填入真实 http(s) `sourceUrl`；`self`（按英文原文自译）时 `sourceUrl` 必须为 `null`。
- 文件缺失、损坏、版本不符或单条非法都不会让刷新失败：非法条目被丢弃，对应作品回退显示英文原文。

覆盖率检查：

```bash
npm run descriptions:check
```

脚本默认从 SQLite `<DATA_DIR>/data/hoso.sqlite` 读取当季目录（`items` 与可选 `catalog ?? []` 合并后按 `mediaId` 去重）并与简介库对比，输出「中文简介覆盖：已收录 / 总数」、缺失清单（`mediaId | 原名 | 英文简介预览`）、来源分布和库校验错误；无缺失且 0 校验错误时退出码为 0。可用 `--data-dir` 与 `--db-path` 指定其它数据库；旧版 `data/schedule.json` 仅能通过显式 `--schedule <path>` 作为调试输入读取，库路径仍用 `--library <path>`。

新增或修正条目：在 `entries` 中按 `mediaId` 增改，保持 `version: 1`，不要删除已有条目；先用 `npm run descriptions:check` 拿到缺失列表，逐条按来源规则补齐后再跑一次确认 100% 覆盖。服务端每次刷新都会重新读取简介库，因此常驻服务无需重启即可生效；若服务未运行，先 `npm run service:stop && npm run service:start && npm run refresh`。

中文标题库位于 `server/data/titles-zh.json`，按 AniList `mediaId` 字符串索引，格式与简介库一致：

```json
{
  "version": 1,
  "entries": {
    "160803": {
      "title": "作品中文名",
      "source": "self",
      "sourceUrl": null
    }
  }
}
```

- `title` 必须是非空纯文本，至少含一个汉字、不含日文假名，直接覆盖条目的 `title` 字段；原名仍保留在 `titleNative` / `titleRomaji` / `titleEnglish` 中，照常可被搜索。
- `source` 取 `bangumi`、`moegirl`、`zhwiki`、`official`、`web`、`self` 之一；采用中文网页时须实际打开页面核对是同一部作品（标题、原名、年份、话数对应）且页面确实给出该中文名，填入真实 http(s) `sourceUrl`；`self`（按通行译名或英文名自译）时 `sourceUrl` 必须为 `null`，不编造。
- 文件缺失、损坏、版本不符或单条非法都不会让刷新失败：非法条目被丢弃，对应作品保持原标题；**未收录**的作品一律维持原标题。每次刷新重新读取标题库，改库无需重启服务。

覆盖率检查：

```bash
npm run titles:check
```

脚本默认从 SQLite `<DATA_DIR>/data/hoso.sqlite` 读取当季目录（`items` 与可选 `catalog ?? []` 合并后按 `mediaId` 去重）里 `title` 仍非中文（不含汉字，或含平假名/片假名——含「日文汉字＋假名」混排）且标题库未收录的 `mediaId`，输出「非中文标题覆盖：已收录 / 总数」、缺失清单（`mediaId | 原名 | 罗马字`）、来源分布和库校验错误；无缺失且 0 校验错误时退出码为 0。可用 `--data-dir` 与 `--db-path` 指定其它数据库；`--schedule <path>` 仅用于显式读取旧 JSON 调试。

新增或修正条目：在 `entries` 中按 `mediaId` 增改，保持 `version: 1`，不要删除已有条目；先用 `npm run titles:check` 拿到缺失列表，逐条按来源规则补齐后再跑一次确认 100% 覆盖。改库后先用 `npm run refresh` 刷新缓存，再按下方命令重建 standalone（`npm run build:standalone`）。

刷新缓存后重建离线单文件（改简介库或标题库后都需执行；先确保 `HOSO_DATA_DIR` 未设置，避免离线 HTML 内嵌错误数据目录；Windows PowerShell 用 `Remove-Item Env:HOSO_DATA_DIR -ErrorAction SilentlyContinue`）：

```bash
unset HOSO_DATA_DIR
CODEBUDDY_SAFE_DELETE_BULK_APPROVAL_ENABLED=0 npm run build
CODEBUDDY_SAFE_DELETE_BULK_APPROVAL_ENABLED=0 npm run build:standalone
```

注意 `npm test` 会因既有缺陷覆盖 `番剧时间表.html`，所以测试之后必须再次执行 `npm run build:standalone`。

每季自动补译由 WorkBuddy 定时任务「每季新番中文简介补译」承担（每周一 09:00 触发，状态 ACTIVE）：先取北京时间月份，只有 **1、4、7、10 月**才运行 `npm run descriptions:check` 与 `npm run titles:check`，分别补齐当季新番（含 `catalog` 中本周无排期的作品）缺失的中文简介与中文标题，并完成验收、刷新缓存与 standalone 重建；其余月份直接结束，不写任何文件、不运行命令。

## 数据目录与重置

默认数据目录为 `%LOCALAPPDATA%\HosoTimetable`，可用环境变量 `HOSO_DATA_DIR` 覆盖（非 Windows 平台默认 `~/.local/state/hoso-timetable`，可用 `XDG_STATE_HOME` 改变）。目录内容：

| 相对路径 | 用途 |
| --- | --- |
| `data/hoso.sqlite`（及 `-wal`、`-shm`） | 唯一运行时业务数据库：排期与当季目录快照（`schedule_snapshot`、`schedule_items`、`catalog_items` 表，契约 `schemaVersion:1`）、刷新状态 `refresh_status`、追番 `follows` 与跨进程刷新锁 `refresh_lock`；WAL 模式多进程共享 |
| `data/schedule.json` | 升级前遗留的只读历史备份（首次启动迁移到 SQLite 后保留，运行时不再读写、不隔离改名） |
| `data/status.json`、`data/refresh.lock` | 升级前遗留的状态与文件锁，运行时不再使用 |
| `cache/` | bangumi-data 远端原始快照缓存（含 ETag，可重建） |
| `logs/` | `server.log`、`watchdog.log`：单文件 5MB 轮转 1 份（`.1`）；`install.log`：只增写，不轮转 |
| `runtime/` | 后台独立使用的 `node-<版本>-<哈希前8位>.exe` 副本 |
| `launcher/` | 安装器生成的隐藏启动器（VBS 或 PowerShell） |
| `config.json` | 仅 `host` 与 `port` 两个键 |
| `install-state.json` | 安装状态（版本、任务名、模式、端口、项目根等） |

**备份、重置与迁移**：普通卸载默认保留 `data/`（含 SQLite 及其 WAL/SHM 文件）。备份或移动数据库前必须先停服并同时停掉 dev 服务，再复制整个 `data/` 目录（只拷 `.sqlite` 主文件会漏掉 WAL 里未 checkpoint 的事务）。**不要在服务运行时手删或手改 `.sqlite` 文件**。直接删除 `hoso.sqlite` 会把追番记录一起删掉；只想重置排期而不动追番时，先停服备份，再用 `node:sqlite` 在事务中仅清空 `schedule_items`、`catalog_items`、`schedule_snapshot` 三表，下次启动/刷新会自动补刷。首次启动若检测到旧 `data/schedule.json` 且库内尚无快照，会一次性无损导入（旧文件原样保留，并在 `app_meta` 写入迁移标记防止再次复活导入）。

## 配置优先级

优先级从高到低：**命令行参数 > 环境变量 > `<数据目录>/config.json` > 默认值**。

- 命令行：`--port`、`--host`、`--data-dir`、`--db-path`、`--dev-api`（也支持 `--port=9000` 形式）。
- 环境变量：`HOSO_PORT`（未设置时回退平台注入的 `PORT`）、`HOSO_HOST`、`HOSO_DATA_DIR`、`HOSO_DB_PATH`、`HOSO_ADMIN_TOKEN`、`HOSO_ALLOWED_HOSTS`（逗号分隔的额外 Host 白名单）、`RENDER_EXTERNAL_HOSTNAME`（Render 自动注入的外部域名，设置后会放行该域名及本机 localhost 健康检查）、`HOSO_HTTPS_PROXY`（回退 `HTTPS_PROXY` / `https_proxy`）。
- 数据库路径：默认 `<dataDir>/data/hoso.sqlite`（绝对化）。`--db-path default` 或 `HOSO_DB_PATH=default` 固定指向系统默认数据目录下的库（供 dev 8788 与正式 8787 共库），显式传 `--db-path` 时优先于 `HOSO_DB_PATH`。`config.json` 中的 `dbPath` 键会被忽略并警告。
- `config.json` **仅读取 `host` 与 `port`**（非敏感项），示例 `{"port": 8787}`；端口范围 1024–65535。改端口后需重新安装服务。
- 代理：网络受限时设置 `HOSO_HTTPS_PROXY` 即可，诊断输出只显示“代理：已启用/未启用”，日志与 health 都不写代理 URL、令牌或请求头，**不要在任何配置文件里写明文凭据**。
- 令牌：仅当把 `host` 改为非回环地址时才必须提供 `HOSO_ADMIN_TOKEN`（否则启动退出码 2）；本机回环使用不需要令牌。令牌用 SHA-256 加常量时间比较，不进日志、错误响应、health 与前端存储。
- 免费公网托管：支持 GitHub Pages 静态快照托管（已上线：https://victorthirty.github.io/hoso-timetable/）与 Render 免费 Node 服务，已验证的配置文件与分步上线步骤见 [docs/free-deployment.md](docs/free-deployment.md)。

业务时间一律使用 `Asia/Shanghai`，每天 04:00 自动刷新，周窗口为半开区间 `[周一 00:00, 下周一 00:00)`。

## 目录结构

```text
shared/           北京时间、倒计时、搜索、格式化与 UI 状态纯函数（含 .d.ts 与契约）
server/            Express API、单飞刷新、SQLite 存储（lib/sqlite-*.js）、调度、安全、诊断与 CLI
src/              React 19 + Vite 8 前端与样式
src/vendor/endfield/  endfield-ui 资产与随附 LICENSE
public/           theme-init.js、favicon.svg
scripts/          PowerShell 安装、卸载、状态、控制、看门狗与公共库
test/fixtures/    测试夹具（均标注“测试数据”）
tests/e2e/         Playwright 规格与夹具服务器（均标注“测试数据”）
tests/live/        可选联网冒烟
tests/e2e-sqlite/  真实 Express + SQLite 的多入口同步集成 E2E
docs/runbook.md    运维手册
THIRD-PARTY-NOTICES.md  第三方许可与署名汇总
```

`test/fixtures/` 与 `tests/e2e/` 中的夹具均为**测试数据**，只用于离线测试，不进入生产构建或界面，文档不把示例数据当作真实排期。

## 许可与署名

本项目为个人非商业使用。依赖的精确版本以 `package-lock.json` 为准；React、Vite、Express 等 MIT，TypeScript 与 Playwright 为 Apache-2.0，bangumi-data 为 **CC-BY-4.0**（数据来源 Bangumi 社区，页脚与本文件均署名），两套字体为 **OFL-1.1**，`endfield-ui` 资产为 **PolyForm Noncommercial 1.0.0**（许可副本在 `src/vendor/endfield/LICENSE`），Node.js 运行时为 MIT。完整清单、版权与许可链接见 `THIRD-PARTY-NOTICES.md`；页脚含 AniList 非官方隶属声明、CC BY 4.0 署名、字体 OFL 声明与封面版权归属。AniList 封面仅在本机显示，不再分发。

## 常见问题与运维

连接被拒、暂时拿不到排期、自动刷新暂未成功、端口占用、升级失败、卸载残留等逐项排查与处置见 **docs/runbook.md**；先跑 `npm run service:status` 与 `npm run doctor` 通常就能定位。AniList 限流、本机时钟偏差、已启用代理等诊断项也由 `npm run doctor` 给出中文建议。
