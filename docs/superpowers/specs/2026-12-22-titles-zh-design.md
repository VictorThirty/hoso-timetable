# 非中文标题中文化 设计

> 日期：2026-12-22 · 状态：待批准 · 对应方法：与 `2026-12-22-descriptions-zh` 相同的本地译库流程

## 意图与原因

当前排期 83 部不同作品中有 **8 部 `title` 不是中文**（日文假名或英文）。根因是 `buildItem` 的标题回退链：Bangumi 简体中文译名 → 日文原名 → 罗马字 → 英文，这 8 部 Bangumi 没有提供简体中文译名，于是回退到了非中文标题。

用户希望沿用中文简介的做法，把标题也换成中文：本地译库按 `mediaId` 索引、现成中文资料优先并核验、找不到自译兜底、刷新时合并、检查脚本覆盖、每季自动补译。

## 目标 / 非目标

- **目标**：这 8 部在列表、详情、下一部播出里显示中文标题；原名仍可搜索；下季度新出现的非中文标题自动补译；离线 HTML 同步。
- **非目标**：不改其余 75 部已有中文名；不接在线机翻；不改前端布局/样式；不新增 npm 依赖。

## 采用的方案（A：替换 `title`）

新增本地标题库，刷新时命中就**直接替换 `title` 字段本身**。原文仍单独保存在 `titleNative` / `titleRomaji` / `titleEnglish`，不丢信息；前端三处显示点一行都不用改；`shared/search.js` 的 `SEARCH_FIELDS` 本来就包含 `titleNative` / `titleRomaji` / `titleEnglish`，所以日文原名、罗马字、英文名照样能搜到。

**为什么不用 B（新增 `titleZh` 字段）**：B 要改前端三处显示并让搜索/别名适配新字段，而原文本来就有独立字段，覆盖 `title` 没有丢失风险，B 的额外改动没有对应收益。

## 数据流

1. 新增 `server/data/titles-zh.json`：`{ "version": 1, "entries": { "<mediaId>": { "title": "中文名", "source": "...", "sourceUrl": "..." } } }`。
2. 新增 `server/lib/titles.js`：`parseTitleLibrary` / `loadTitleEntries`，规则与简介库一致——坏文件/版本不符/单条非法不拖垮刷新；中文名必须含汉字且不得含日文假名；来源枚举复用 `shared/descriptions.js` 的 `DESCRIPTION_SOURCES`；`self` 无 URL，其余必须合法 http(s) URL。
3. `server/runtime.js`：每次刷新读取标题库，传入 `transformSchedule`（与简介库同样的重读机制，改库不用重启服务）。
4. `server/lib/transform.js` 的 `buildItem`：算出 `title` 后，若标题库命中且校验通过，用库里的中文名覆盖 `title`；`titleNative` / `titleRomaji` / `titleEnglish` / `aliases` / `titleFromBangumi` 均保持原值。
5. 搜索、排序、别名、离线单文件生成全部沿用现有链路，无需适配。

## 数据规则（8 条逐条处理）

1. 先找现成中文资料：Bangumi 中文条目、萌娘百科、中文维基、官方中文页或其他可核验中文页面；**必须实际打开页面**核对是同一作品（标题/原名/年份/话数对应）且页面确实给出该中文名，才能采用并填 `source` 与真实 `sourceUrl`。
2. 找不到或核验不过：按通行译名或英文原名自译为简体中文，`source: "self"`、`sourceUrl: null`，不编造。
3. `title` 必须含至少一个汉字、不含假名、纯文本；不直接照搬日文原名。
4. 不删除或改写库中已有条目；本批首次创建文件骨架。

## 检查与每季补译

- 新增 `scripts/check-titles.mjs` + `npm run titles:check`：列出当前排期中 `title` 不含汉字的作品，核对标题库覆盖，输出缺失列表与来源分布；全覆盖且无校验错误时退出码 0。
- **扩展现有**「每季新番中文简介补译」定时任务（不新建任务）：在简介补译后增加标题检查与补译步骤，用同一套来源核验与自译规则，下季度新冒出的非中文标题自动补上。

## 验收

- 8 部 `title` 含中文；其余 75 部不变；日文原名/罗马字/英文名搜索仍命中。
- 单测覆盖：解析、坏文件容错、合并替换、旧缓存兼容、每季重读；E2E 覆盖中文显示与原名搜索。
- 刷新真实缓存后重建 `番剧时间表.html`，`file://` 实测列表/详情显示中文标题、控制台无错误。
- 全量单测与 E2E 通过，不弱化既有断言。

## 约束

- 不改 schema（`title` 已是 string）、不改 API 路由/刷新调度/standalone 机制、不加依赖。
- 前端严守 endfield-ui 固定规则（本功能不新增样式，天然满足）。
- 旧缓存不含标题库时行为与现在完全一致。
- `npm test` 会覆盖离线 HTML，验收后必须重建 standalone。

## 待实施者决定（细节，不改变范围）

- 标题库文件与模块的具体命名、导出签名，按现有 `descriptions` 的命名习惯对齐。
- 检查脚本的输出格式与 `descriptions:check` 保持一致。
- 定时任务 prompt 的改写措辞，保留原有简介补译逻辑不变。
