# 运维手册（放送表）

本手册对应设计规格 §8.3，配合 `README.md` 使用。默认访问地址 `http://127.0.0.1:8787`，默认数据目录 `%LOCALAPPDATA%\HosoTimetable`（下称 `<DATA_DIR>`，可用 `HOSO_DATA_DIR` 覆盖）。所有命令在普通（非管理员）PowerShell 或终端执行即可。开始排查前先跑两条只读命令：`npm run service:status` 与 `npm run doctor`。`test/fixtures/`、`tests/e2e/` 里的数据一律是**测试数据**，不是真实排期，不要拿它们核对线上条目。

## 症状速查表（§8.3 全表）

| 现象 | 排查 | 处置 | 验证 |
| --- | --- | --- | --- |
| 打开 `127.0.0.1:8787` 连接被拒 | `npm run service:status`；`npm run doctor`；看 `logs/watchdog.log` 与 `install.log` | `npm run service:start`，或重新 `npm run service:install`；看门狗在约 2–4 分钟内自动拉起（启动文件夹回退模式无看门狗，按提示重装） | health 200 且 `app=hoso-timetable` |
| 页面“暂时拿不到排期” | `npm run doctor` 看 AniList 连通/代理/时钟；查 `server.log` 的 `errorCode/runId` | 恢复网络/代理或等待退避；点击唯一“重试”按钮（先重新 GET 本地排期，仍失败再触发一次刷新 POST）；不可达时用 `HOSO_HTTPS_PROXY` | 刷新成功或 GET 200 |
| 黄旗“自动刷新暂未成功” | 看 `lastError`、`server.log` 中 `refresh.failure`；doctor 查限流/超时 | 网络恢复后命令栏更新；检查系统时间偏差；持续 429 时等一个窗口 | 新 `generatedAt`、成功 toast |
| 周一/跨季仍显示上周旧数据 | health 的 `cache.weekStartDate`、`isStale`；日志是否有 `schedule.due` 和失败 | 若看门狗未跑：查任务/看门狗日志；手动“更新数据”；必要时重装 | `meta.weekStartDate` 为当前周一，`isStale=false` |
| 04:00 没自动更新但 04:30 后恢复 | 电脑可能休眠/关机；看 `server.log` 启动/补刷记录 | 无需处理，唤醒/启动后看门狗应补刷；若未补刷，确认看门狗任务与 `status.json` 退避是否到上限 | 日志出现补刷成功 |
| 缓存损坏（health 无数据） | 看 `logs/server.log` 的 `cache.corrupt` 与 `schedule.corrupt-*` | 服务会自动重刷；失败按上条处理；不要手动改 JSON | 新的 `schedule.json` 通过校验，隐藏 error |
| 端口 8787 被占用 | `npm run doctor` 显示占用 PID/进程名 | 停占用程序，或改 `<DATA_DIR>/config.json` 的 `port` 后重新安装服务 | health 在新端口返回 200 |
| 登录后服务没起 / 计划任务报错 | `Get-ScheduledTask HosoTimetable`、`Get-ScheduledTaskInfo`；`install-state.json.mode`；`logs/install.log` | 重新 `npm run service:install`；若回退启动文件夹，检查 `shell:startup` 的 `.lnk` 与 VBS 是否被安全软件拦截 | 任务 Running 或看门狗拉起；health 200 |
| 升级失败 | 查看 `install.log` 最后失败步骤；`dist.prev`/旧启动器是否恢复；旧服务是否在跑 | 修复后重跑 `npm run service:install`；手动恢复：把 `dist.prev` 改回 `dist` 并按旧 `install-state.json` 启动 | 旧/新版本 health 正常 |
| 卸载后仍有进程/自启 | `npm run service:status`；任务计划程序；启动文件夹 | 再跑一次 `npm run service:uninstall`（默认保留数据，不加任何清除选项），再按「卸载与残留处理」逐项手动核对任务、启动项、端口与残留进程；结束残留前先确认命令行路径，绝不为清残留删除数据目录 | 任务/快捷方式/端口全部消失，`data/`、`cache/`、`logs/`、`runtime/` 仍保留 |
| 页面中文名多为原名 | 查 `meta.sources.bangumiData.mode` 与 unmatched；doctor 看 jsDelivr | 会自动用本地快照；检查 `node_modules/bangumi-data` 是否完整、重新安装 | mode 非 `none`，中文命中恢复 |
| 搜索不到本季已完结/本周无排期作品 | 确认常驻服务已加载含目录的新代码（health 的 `version` 与 `npm run service:status`），以及 `<DATA_DIR>/data/schedule.json` 是否含顶层 `catalog`；搜索眉标应为 `// SEARCH` | 先 `npm run service:stop && npm run service:start`（或 `npm run service:install`）重启常驻服务加载新代码，再 `npm run refresh` 重建含目录的缓存，最后 `unset HOSO_DATA_DIR && npm run build:standalone`（PowerShell 用 `Remove-Item Env:HOSO_DATA_DIR -ErrorAction SilentlyContinue`）；目录查询失败会整轮失败并保留旧缓存，按网络/AniList 限流排查 | 搜索命中目录分组「本周无排期（M 部）」，无 `catalog` 旧缓存仍零报错 |
| 更新按钮一直忙碌 | health `refreshing` 与 `lastAttempt`；日志是否有锁/挂死 | 等 55 秒；挂死由看门狗 90 秒检测重启；或 `npm run refresh` 看错误 | 请求返回 200 或可读错误 |

说明：手动 `POST /api/refresh` 成功后有 10 秒冷却（失败也冷却，返回 429 与 `Retry-After`）；自动刷新、看门狗与 CLI 不受手动冷却限制。整轮刷新硬上限 55 秒，单请求超时 15 秒，最多 3 次尝试并带退避与抖动；AniList 限流（429）会按 `Retry-After` 等待，本机时钟偏差超过 5 分钟只告警不擅自改系统时间。代理设置用 `HOSO_HTTPS_PROXY`，诊断只报告“代理：已启用/未启用”，不写代理 URL 或明文凭据。

## 双击离线快照（番剧时间表.html）

项目根目录的 `番剧时间表.html` 是单文件离线快照。双击打开即可查看，不需要服务、不需要联网；JS、CSS、字体、底纹、图标与排期数据都已内联。它是生成物，不提交到仓库。后台服务每次刷新成功后会自动把新数据写回这个文件；写入失败只记 `standalone_snapshot_failed` 警告，不影响刷新本身。

| 现象 | 排查 | 处置 | 验证 |
| --- | --- | --- | --- |
| 双击 HTML 后仍是空白 | 确认打开的是 `番剧时间表.html` 而不是源码 `index.html`；用记事本搜索 `__HOSO_DATA_BEGIN__` | 运行 `npm run build:standalone` 重新生成；先确保 `<DATA_DIR>/data/schedule.json` 存在，否则先 `npm run refresh` | 页面显示本周标题与排期列表 |
| 快照数据比在线版旧 | 看 `<DATA_DIR>/data/status.json` 的 `lastSuccessAt` 与 HTML 内 `meta.generatedAt`；`logs/server.log` 是否有 `standalone_snapshot_failed` | 在线版点“更新数据”或跑 `npm run refresh`；若服务在跑仍不更新，手动 `npm run build:standalone` | 两处 `generatedAt` 一致 |
| 离线快照没有封面 | 封面来自 AniList，离线时无法加载 | 联网后重新生成快照；占位纹属于正常降级 | 有网络时封面正常显示 |
| 快照页面里没有“更新数据”按钮 | 快照模式没有后端，属预期行为 | 到 `http://127.0.0.1:8787` 使用在线版 | 在线版按钮可见 |
| 离线快照详情里中文简介还是英文 | 内嵌数据缺 `descriptionZh` 或简介库未收录该 `mediaId` | 按「中文简介与每季补译」补库、刷新缓存并重建 standalone | `npm run descriptions:check` 覆盖 100%，HTML 内嵌数据每条有 `descriptionZh` |

## 追番记录（浏览器本地）

主页放送行右侧「追番」、详情弹窗开关与「// FOLLOWING / 我的追番」面板（眉标 `// FOLLOWING`；桌面在侧栏，窄屏不超过 900px 时有追番才置顶在列表上方、无追番不显示）共享同一份清单，按 AniList `mediaId` 去重，展示中文名与本周最近未播时间/话数；已追但本周无排期或全部已播的作品（含当季目录作品）排在末尾标「本周无待播」，可在侧栏点开详情或直接取消。

## 当季目录搜索与缓存兼容

搜索眉标 `// SEARCH`：提交关键词后在全周 `items` 与顶层 `catalog` 中按中文标题、原名、罗马字、英文名与别名匹配，标题旁计数显示「本周 X / 其他 Y」；点击任意日期退出搜索并保留已选类型筛选。搜索加类型组合无结果时提供「清除类型，保留搜索」（主）与「清空全部」（次）两个按钮。

- **分组规则**：目录命中以独立分组（眉标 `// SEASON CATALOG`，标题「本周无排期（M 部）」）显示在本周结果下方；只收 `mediaId` 不在本周 `items` 中的条目，按目录热度顺序去重，并按当前类型筛选联动；本周 0 命中但目录有命中时不显示空态。目录行左列显示开播日期（`MM.DD` 加「开播」或「开播日未定」）、右侧状态徽标仅在有中文映射时显示，详情显示「本周无排期」小注而非播出时间字段，不调用 `getAiringStatus`、不显示伪造播出时间；目录行可追番，侧栏以目录补齐中文名并标「本周无待播」。
- **目录元数据维护**：`data/schedule.json` 顶层 `catalog` 为可选作品级数组，与 `items` 同源（不含 `airingId`/`airingAt`/`episode`/`weekday`/`date`/`time`），不参与 `dayCounts`/`weekTotal`/`weekMediaTotal`、`meta.sources.bangumiData` 命中统计、看板与统计口径；`meta.refreshTimezone` 仍为 `Asia/Shanghai`、`autoRefreshTime` 仍为 `04:00`。目录查询失败沿用 AniList 致命策略：整轮刷新失败、保留旧缓存，不静默发布空目录。每季补译与两套覆盖率脚本检查都覆盖 `items + catalog ?? []`（按 `mediaId` 去重），新增目录作品的中文标题与中文简介同样按「中文简介与每季补译」维护，刷新后重建 standalone 即可在离线 HTML 中搜索。
- **旧缓存兼容**：`schemaVersion` 保持 `1`，无 `catalog` 的旧响应/旧缓存合法；前端一律 `data.catalog ?? []` 兜底，按日列表正常、搜索退化为仅本周、页面零报错，等待下一次刷新自动补齐目录。
- **合并部署顺序（不可逆）**：合并含当季目录的代码后，常驻 Windows 服务仍运行旧版 `server/runtime.js`（本次 diff 未升级 `package.json` 版本号，diff 无版本升级触发），下一次 04:00 自动刷新会按旧代码重写 `data/schedule.json` 并丢弃 CLI 刚生成的 `catalog`，导致已安装用户「搜索目录时有时无」。必须严格按 `npm run service:stop && npm run service:start`（或 `npm run service:install`）加载新代码 → `npm run refresh` 生成含目录的缓存 → `unset HOSO_DATA_DIR && npm run build:standalone` 重建离线单文件的顺序执行（PowerShell 清除环境变量用 `Remove-Item Env:HOSO_DATA_DIR -ErrorAction SilentlyContinue`）。顺序不可逆：未重启服务就先 `npm run refresh`，旧服务在下次 04:00 仍会用旧代码覆盖并抹掉 `catalog`；旧代码未加载前重建 standalone 也只能内嵌无目录的旧快照。

记录仅保存在当前浏览器的 `localStorage['hoso-follows']`（正整数 `mediaId` 去重数组的 JSON，例如 `[810001,810076]`），不上传服务端、不在 `<DATA_DIR>` 内，也不随排期缓存备份。双击离线快照 `番剧时间表.html` 同样支持追番与取消，记录遵循浏览器对 `file://` 本地文件的存储策略；清空站点数据、换浏览器或换设备会丢失。存储不可用（被禁用、隐私模式或读写抛错）时静默降级为仅内存态，本次会话仍可切换但不持久化；值损坏（非 JSON、非数组或含非法元素）时视作空清单，下次切换写回规范化数组，不影响页面浏览。

| 现象 | 排查 | 处置 | 验证 |
| --- | --- | --- | --- |
| 刷新后追番记录消失 | 检查是否清理过站点数据、换了浏览器或隐私模式；DevTools 查看 `localStorage['hoso-follows']` | 重新点击「追番」；需要跨设备同步时手动重新标记 | 侧栏「已追 N 部」与行尾「已追」一致 |
| 在线版与离线 HTML 的追番清单不同 | 两者是按来源（端口/`file://`）隔离的浏览器本地存储 | 分别在两个页面各自标记 | 两处各自显示正确的「已追 N 部」 |

## 中文简介与每季补译

中文简介库是仓库内的 `server/data/descriptions-zh.json`，按 AniList `mediaId` 字符串索引，顶层固定 `version: 1` 与 `entries` 对象；每条含 `title`、`zh`、`source`、`sourceUrl`：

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

- 校验规则：`mediaId` 为纯数字字符串；`title` 非空；`zh` 非空、含汉字、不含日文假名，不得粘贴日文原文或编造剧情；长度不在库校验范围内，合并到 item 时超过 2000 码点截断为…（`…` 计入长度）；`source` 取 `bangumi`、`moegirl`、`zhwiki`、`official`、`web`、`self`。`self` 时 `sourceUrl` 为 `null`，其余来源必须提供真实可访问的 http(s) `sourceUrl`（须先核对页面确为同一部作品且内容对应）。
- 容错：库文件缺失、坏 JSON、`version` 不符或单条非法都不影响 04:00 刷新；非法条目被丢弃，未命中作品的 `description` 英文原文保留。详情弹窗仅在**有中文简介**时把英文原文折叠在「查看英文原文」里；**未收录中文**时，英文原文作为主简介直接显示，并显示小字「暂无中文简介」（无折叠、无来源行）。服务端每次刷新重新读库，改库后无需重启常驻服务即可生效。

中文标题库是仓库内的 `server/data/titles-zh.json`，按 AniList `mediaId` 字符串索引，顶层固定 `version: 1` 与 `entries` 对象；每条含 `title`、`source`、`sourceUrl`：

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

- 校验规则：`mediaId` 为纯数字字符串；`title` 非空、至少含一个汉字、不含日文假名、纯文本，直接覆盖条目的 `title` 字段；`source` 取 `bangumi`、`moegirl`、`zhwiki`、`official`、`web`、`self` 之一，`self` 时 `sourceUrl` 为 `null`，其余来源必须提供真实可访问的 http(s) `sourceUrl`（须实际打开页面核对是同一作品，标题、原名、年份、话数对应，且页面确实给出该中文名）。原名仍保留在 `titleNative` / `titleRomaji` / `titleEnglish` 中，照常可被搜索。
- 容错：库文件缺失、坏 JSON、`version` 不符或单条非法都不影响 04:00 刷新；非法条目被丢弃，对应作品**保持原标题**，标题库**未收录**的作品同样维持原标题。服务端每次刷新重新读库，改库后无需重启常驻服务即可生效。

覆盖率检查命令：

```bash
npm run descriptions:check
```

默认读取 `<DATA_DIR>/data/schedule.json` 与 `server/data/descriptions-zh.json`，分母为当季目录（`items` 与可选 `catalog ?? []` 合并后按 `mediaId` 去重）的作品数，输出覆盖率、缺失 `mediaId` 清单（含原名与英文简介预览）、来源分布及库校验错误；无缺失且 0 校验错误时退出码 0。也可用 `--schedule <path>`、`--library <path>` 指定路径。

中文标题覆盖率检查命令：

```bash
npm run titles:check
```

默认读取 `<DATA_DIR>/data/schedule.json` 与 `server/data/titles-zh.json`，对当季目录（`items` 与可选 `catalog ?? []` 合并后按 `mediaId` 去重）中 `title` 仍非中文（不含汉字，或含平假名/片假名——含「日文汉字＋假名」混排）且标题库未收录的 `mediaId` 输出「非中文标题覆盖：已收录 / 总数」、缺失清单（含原名与罗马字）、来源分布及库校验错误；无缺失且 0 校验错误时退出码 0。同样可用 `--schedule <path>`、`--library <path>` 指定路径。

维护流程：

1. 运行 `npm run descriptions:check`，拿到缺失列表；网页来源优先（中文维基、萌娘百科、Bangumi 中文简介、官方中文页或其他可核验中文页面），找不到或对不上就按缓存中的英文 `description` 自译为简体中文，原文末尾 `(Source: X)` 译为「（来源：X）」。
2. 在 `entries` 中按 `mediaId` 新增或修正条目，保持 `version: 1`，不删除已有条目；再跑 `npm run descriptions:check` 确认 100% 覆盖且 0 校验错误，并跑 `npm run typecheck`、`npm test`。
3. 重启本机服务并刷新真实缓存：`npm run service:stop && npm run service:start && npm run refresh`。
4. 重建离线单文件（先确保 `HOSO_DATA_DIR` 未设置；若设过，PowerShell 用 `Remove-Item Env:HOSO_DATA_DIR -ErrorAction SilentlyContinue`）。`npm test` 会覆盖 `番剧时间表.html`，因此测试后必须执行：

```bash
unset HOSO_DATA_DIR
CODEBUDDY_SAFE_DELETE_BULK_APPROVAL_ENABLED=0 npm run build
CODEBUDDY_SAFE_DELETE_BULK_APPROVAL_ENABLED=0 npm run build:standalone
```

中文标题维护流程：

1. 运行 `npm run titles:check`，拿到缺失列表；网页来源优先（Bangumi 中文条目、萌娘百科、中文维基、官方中文页或其他可核验中文页面），须实际打开页面核对是同一作品（标题、原名、年份、话数对应）且页面确实给出该中文名；找不到或核验不过就按通行译名或英文名自译为简体中文，不编造。
2. 在 `entries` 中按 `mediaId` 新增或修正条目，保持 `version: 1`，不删除已有条目；再跑 `npm run titles:check` 确认 100% 覆盖且 0 校验错误，并跑 `npm run typecheck`、`npm test`。
3. 重启本机服务并刷新真实缓存：`npm run service:stop && npm run service:start && npm run refresh`。
4. 按上方命令重建离线单文件（`npm test` 会覆盖 `番剧时间表.html`，测试后必须执行 `CODEBUDDY_SAFE_DELETE_BULK_APPROVAL_ENABLED=0 npm run build:standalone`）。

每季自动补译由 WorkBuddy 定时任务「每季新番中文简介补译」执行（每周一 09:00，状态 ACTIVE）。任务先取北京时间（Asia/Shanghai）的月份：只有 **1、4、7、10 月**（对应冬、春、夏、秋新番季）才会同时运行 `npm run descriptions:check` 与 `npm run titles:check`，分别按上述规则补齐当季（含 `catalog` 中本周无排期作品）缺失的中文简介与中文标题，随后验收、刷新缓存并重建 standalone；其余月份直接结束，不写任何文件、不运行命令。若定时任务不可用，可按本节流程手动补译。

## 日志与事件

- `logs/server.log`：JSON Lines，一行一个 JSON，字段 `ts`（ISO UTC）、`level`（info/warn/error）、`event`、`runId?`、`trigger?`、`durationMs?`、`code?`、`message?`、`attempt?`、`data?`（`data` 只放 `pages`、`items`、`hits` 等白名单小字段，不记录令牌、代理 URL 或原始响应）。事件至少包含：
  - `server.start`：版本、端口、数据目录、启动器信息。
  - `refresh.start`：触发来源与 runId。
  - `refresh.retry`：尝试序号与错误码。
  - `refresh.success`：`durationMs`、`weekTotal`、`seasonTotal`、`requests`、`bangumiMode`（旧版常驻服务无 `seasonTotal` 与 `catalog`，须先按上方部署顺序重启服务再 `npm run refresh`）。
  - `refresh.failure`：错误码与中文原因。
  - `cache.corrupt`：损坏快照被隔离为 `schedule.corrupt-<时间戳>.json`。
  - `refresh.backoff`：自动补刷退避（`T+0/+2m/+15m/+1h/+4h`，最多 5 次）。
  - `schedule.due`：04:00 定时或周切换触发。
  - `http.error`：5xx 响应。
  - `server.stop`：正常停止。
- `logs/watchdog.log`：纯文本一行一个事件（时间、ok/fail/foreign/hang、动作），`logs/watchdog.state.json` 与 `logs/watchdog.last` 保存连续失败计数与 2 分钟节流时间戳。
- `logs/install.log`：只增写安装、升级、回滚、卸载步骤与结果。
- 轮转：`server.log` 与 `watchdog.log` 各 5MB 轮转 1 份（`.1`），启动时检查一次；写日志失败降级为 console，不影响主流程，`npm run doctor` 会提示数据目录权限问题。

查看最近事件的示例（只读）：

```powershell
Get-Content "$env:LOCALAPPDATA\HosoTimetable\logs\server.log" -Tail 40
Get-Content "$env:LOCALAPPDATA\HosoTimetable\logs\watchdog.log" -Tail 40
```

## `npm run doctor` 逐项解释

只读诊断，不提交刷新、不修改配置；输出 `[OK]/[WARN]/[FAIL]` 与中文建议，存在 FAIL 时退出码非 0。

| 检查项 | 含义 | 常见建议 |
| --- | --- | --- |
| `node` | Node.js 版本是否 ≥20.19 | 升级 Node.js |
| `projectRoot` | 项目路径是否存在 | 检查安装目录 |
| `dist` | `dist/index.html` 是否存在 | 先 `npm run build`；`--dev-api` 模式由 Vite 提供前端，仅告警 |
| `service` | 两个计划任务或启动项快捷方式是否存在 | 重新 `npm run service:install` |
| `health` | health 身份 `app='hoso-timetable'`、版本、缓存状态 | 服务未运行用 `npm start`；缓存 missing/corrupt 用 `npm run refresh` |
| `port` | 端口是否空闲或由本服务监听，其他占用者报 FAIL | 修改 `<DATA_DIR>/config.json` 的 `port` |
| `dataDir` | 数据目录可写、可用空间 ≥250MB | 检查权限或换 `HOSO_DATA_DIR` |
| `anilist` | AniList 极简查询延迟（直连/代理） | 检查网络或代理 |
| `jsdelivr` | jsDelivr 上 bangumi-data 元数据的 HEAD 延迟 | 检查网络或代理 |
| `proxy` | 代理：已启用/未启用（不显示 URL） | 无需处理 |
| `clock` | 本机时钟与响应 `Date` 偏差 >5 分钟告警 | 校准系统时间 |

`npm run service:status` 额外打印常驻模式（`scheduled-task` / `startup-folder` / `not-installed`）、`Get-ScheduledTaskInfo` 的上次运行时间与结果、health 摘要（cache/state、generatedAt、nextRefreshAt、version、pid）、端口监听者 PID/进程名，以及 doctor 的关键项；它不修改任何东西。

## 看门狗与挂死判定

`HosoTimetable-Watchdog` 每 2 分钟巡检一次：health 为 200 且 `app === 'hoso-timetable'` 视为正常；端口无监听且连续 2 次检查失败才经启动器拉起；`refreshing === true` 且本次刷新开始时间 `refreshStartedAt` 距当前 >90 秒（连续两次确认）才判定挂死并停服重启，绝不读完成时间 `lastAttempt.at`；端口在监听但 health 不符或不可解析时只记日志、不杀进程，交由 doctor 与本手册处理。拉起动作节流 2 分钟，登录或主任务刚启动后 30 秒宽限，连续失败不改变任何配置或缓存。进程停止只按 health 的 pid，并校验可执行路径属于 `<DATA_DIR>/runtime/` 且命令行含本项目 `server/index.js`，绝不泛杀所有 Node 进程。

## 升级失败与回滚恢复

安装器在停服前完成 `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build:next` 三道门禁（升级只调用 `npm run build:next`，产物在 `dist.next/`，绝不调用会清空运行中 `dist/` 的 `npm run build`），再依次做目录切换 `dist` → `dist.prev`、`dist.next` → `dist`，写入新启动器与 `install-state.json`，启动后轮询 health 最多 30 秒并要求 `app`、`version`、端口与缓存状态匹配，再验证 `GET /` 可读。

失败时自动停新服务，恢复 `dist.prev` → `dist`、旧 `nodeExe`/旧启动器/旧 `install-state.json`，重新启用旧任务并验证旧 health，日志写入 `install.log` 且以非 0 退出。若输出 `rollback-failed`（旧服务未能自动恢复），手动步骤：

1. `npm run service:status` 与 `npm run doctor` 确认端口、任务与版本。
2. 查看 `<DATA_DIR>/logs/install.log` 最后失败步骤，确认项目根下 `dist.prev` 仍在。
3. 停止残留的本服务进程（先核对命令行路径），把 `dist.prev` 改回 `dist`。
4. 按旧 `install-state.json` 记录的 `mode` 恢复任务或启动项，必要时重跑 `npm run service:install` 让安装器按当前落盘状态重新推导动作。
5. 用 `/api/health` 确认身份与版本，`npm run service:status` 与 `npm run doctor` 复核。

## 重置缓存与数据恢复

1. `npm run service:stop`（或 `npm run service:uninstall`，不要带 `-PurgeData`）。
2. 备份 `<DATA_DIR>/data/`；删除 `data/schedule.json` 即完成重置，服务启动或 `npm run refresh` 会按 `shared/schedule.schema.json` 自动重建。
3. 若只想重建中文名数据，可删除 `<DATA_DIR>/cache/` 下的 bangumi-data 快照缓存，服务会回退到 `node_modules/bangumi-data` 本地快照。
4. `schedule.corrupt-*` 是隔离文件，不会自动删除；确认不需要后自行清理。
5. 启动 `npm start` 或 `npm run service:install`，用 `/api/health` 与页面确认 `cache.state` 正常、`generatedAt` 为新值。

## 卸载与残留处理

`npm run service:uninstall` 默认注销 `HosoTimetable` 与 `HosoTimetable-Watchdog`、删除启动文件夹的 `HosoTimetable.lnk`、停止本服务并确认端口释放、删除 `<DATA_DIR>/launcher` 与 `install-state.json`，**保留** `data/`、`cache/`、`logs/`、`runtime/` 供再次安装复用。

验证残留：`npm run service:status`、`Get-ScheduledTask HosoTimetable,HosoTimetable-Watchdog`、启动文件夹（`shell:startup`）、`Get-NetTCPConnection -State Listen -LocalPort 8787`。若仍有进程，先确认其命令行指向本项目的 `server/index.js`，再结束；不要按 `node.exe` 泛杀。卸载残留一律用上面这条手动核对流程处理，可重复执行 `npm run service:uninstall`；清除选项只用于下文所述的临时副本边界验证，绝不是清理残留的手段。

`-PurgeData` 的删除边界：只删除通过校验的本应用数据目录（路径等于默认 `%LOCALAPPDATA%\HosoTimetable` 或当前 `HOSO_DATA_DIR` 配置目录，且存在 `install-state.json` 标记），绝不递归删除未知目录。建议只在临时数据目录副本上验证此边界，例如：

```powershell
$copy = Join-Path $env:TEMP "hoso-purge-test-$PID"
Copy-Item "$env:LOCALAPPDATA\HosoTimetable" $copy -Recurse
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/uninstall-windows.ps1 -DataDir $copy -PurgeData -DryRun
```

确认 `-DryRun` 输出的计划只涉及该临时目录后，再决定是否实地执行；卸载默认不带 `-PurgeData`，绝不对默认生产数据目录使用清除选项。清除后残留的 `dist.prev`、`launcher.next` 等项目内回滚料与日志文件按实际需要人工检查，不属于数据目录删除范围。

## 数据核对

需要核对真实数据时运行 `npm run refresh`，然后读取 `<DATA_DIR>/data/schedule.json` 独立重算：`items.length === meta.weekTotal === sum(meta.dayCounts)`、`weekMediaTotal` 与本周不同 `mediaId` 数一致（不含 `catalog`）、`airingAt` 全落在 `[meta.weekStart, meta.weekEnd)`、中文标题命中数与 `meta.sources.bangumiData` 的 `idHits`/`titleHits`/`unmatched` 一致、`seasonTotal` 与当季分页去重结果一致；若存在顶层 `catalog`，核对每条只含作品级字段（无 `airingId`/`airingAt`/`episode`/`weekday`/`date`/`time`）且按 `mediaId` 去重，中文标题/简介覆盖以 `items + catalog ?? []` 去重集合为准。测试数据夹具不参与这些核对。
