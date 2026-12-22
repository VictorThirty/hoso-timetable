# 中文简介（简介中文化）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让本周 83 部排期作品的详情简介全部显示中文，同时保留英文原文（默认折叠）与可追溯来源，并让每天 04:00 的刷新持续带上中文简介。

**Architecture:** 服务端新增一份按 AniList `mediaId` 索引的本地中文简介库 `server/data/descriptions-zh.json`；`transformSchedule` 在生成每条 item 时合并出 `descriptionZh` / `descriptionSource` / `descriptionSourceUrl` 三个可选字段（英文原 `description` 保持不变）。详情弹窗优先显示中文、暴露英文折叠与来源行；刷新链路每次刷新重新读取简介库，因此更新简介库后不需要重启服务。新增检查脚本用于覆盖率核验和每季自动补译。

**Tech Stack:** Node ESM 22、Ajv 2020-12、React 19、TypeScript、Vite 8、Playwright（msedge channel）、node:test。

**Spec:** 2026-12-22 grill-me 敲定的 5 项决策（见下方「决策记录」）+ 既有详情契约 `docs/superpowers/specs/2026-12-19-anime-timetable-design.md` §5.4。

## 决策记录

1. **来源策略**：中文现成资料优先（中文维基 / 萌娘百科 / Bangumi 中文简介 / 官方中文页 / 其他中文网页），逐条核验是同一部作品且内容对应后才采用并记录来源链接；找不到或对不上的，按当前英文原文自译兜底。本周 83 部全覆盖。
2. **英文原文**：详情弹窗中文为主，英文原文默认折叠（`<details>`，摘要文字「查看英文原文」）。数据里 `description` 英文原文保留。
3. **刷新兜底**：本地译库未收录的作品刷新后回退英文，并显示「暂无中文简介」；不接在线机翻、不在刷新时抓外部中文源。每季自动补译。
4. **来源标注**：简介下方一行小字「简介来源：<名称>」；网页来源可点，在新窗口打开；自译标注「自译」。
5. **覆盖与验收**：本周 83 部全覆盖；新番每季自动补译；重建 `番剧时间表.html` 并 `file://` 实测。

## Global Constraints

- 现有 item 字段 `description` 继续保存清洗后的英文原文，不得覆盖或删除。
- 新增三个 item 字段必须**可选**（不加入 schema `required`），保证旧缓存 `schedule.json` 与旧测试夹具仍通过 `validateScheduleDoc`：
  - `descriptionZh`: string，清洗规则与 `cleanDescription` 相同（≤2000 码点 + `…`）
  - `descriptionSource`: `'bangumi' | 'moegirl' | 'zhwiki' | 'official' | 'web' | 'self' | null`
  - `descriptionSourceUrl`: string（仅 `http(s)://\\S+`）或 `null`
- 来源名称映射固定：`bangumi → Bangumi`、`moegirl → 萌娘百科`、`zhwiki → 中文维基`、`official → 官方中文页`、`web → 中文网页`、`self → 自译`。
- 简介库文件缺失、损坏、版本不符或单条非法，**绝不能**让刷新失败；服务端丢弃非法条目并继续输出 item（无中文时为空字段）。
- 来源为 `self` 时 `sourceUrl` 必须为 `null`；来源不是 `self` 时必须提供合法 http/https `sourceUrl`；`zh` 必须非空且至少含一个汉字（`/[\u4e00-\u9fff]/u`）。
- 中文简介不得直接粘贴日文原文（Bangumi 的 `summary` 常为日文），不得编造剧情。
- 前端严守 endfield-ui 固定规则：不新增颜色/渐变/圆角/投影/发光；浅色主题下黄色不做文字或线；焦点圈可见（2px + 2px 偏移）；触控目标 ≥44px；文案不含 `·`；动效不新增持续循环动画，`prefers-reduced-motion` 下保持静态。
- 不新增依赖；不改后端 API 路由、刷新调度、认证、standalone 生成机制（只利用已有数据字段）。
- 375 / 768 / 1440 三档无横向滚动；深浅主题都正常；现有单测与 E2E 断言不得删除或弱化。
- 离线单文件 `番剧时间表.html` 是构建产物，不提交；`dist/` 等已忽略。
- 本机环境事实：Playwright 自带浏览器未安装，配置已用 msedge；并行清理可能被沙箱拦截，E2E 用 `--trace off --output=<unique-dir>`；Vite 构建在 WorkBuddy 沙箱用 `CODEBUDDY_SAFE_DELETE_BULK_APPROVAL_ENABLED=0`；`npm test` 会经既有缺陷覆盖 `番剧时间表.html`，必须在其后重建 standalone。

## Review Focus

1. **简介库异常不拖垮刷新**：缺失/损坏/版本不符时 04:00 刷新仍成功，界面回退英文；每次刷新重新读取库文件，改库后不重启服务也生效。
2. **折叠与来源的可访问性**：`<details>` 摘要可用键盘 Enter/Space 展开，摘要与来源链接有可见焦点圈；触控高度 ≥44px。
3. **恶意/非法来源链接**：`javascript:`、带空白、无主机的 URL 绝不渲染为可点击链接，只显示来源文字。
4. **旧数据兼容**：不含新字段的旧缓存与旧夹具在 schema 校验、详情弹窗中正常回退。
5. **长文本与窄屏**：中文简介、英文折叠展开后在 375/1440 下不溢出、不裁切、不与底部按钮重叠；新样式只使用 ink / ink-2 / rule 变量，深浅主题都不硬编码颜色。

## File Structure

- 新增 `shared/descriptions.js` / `shared/descriptions.d.ts`：来源枚举与中文名称映射，前后端与校验共用。
- 新增 `server/lib/descriptions.js`：简介库读取、校验、覆盖率辅助纯函数。
- 新增 `server/data/descriptions-zh.json`：本周 83 部作品的中文简介库（提交入库）。
- 新增 `scripts/check-descriptions.mjs`：对比当前缓存与简介库，输出覆盖率/缺失列表；供验收与每季自动补译使用。
- 新增 `server/__tests__/descriptions.test.js`：解析、加载失败、合并、刷新重读、覆盖率辅助测试。
- 修改 `shared/schedule.schema.json`：为 item 添加三个可选字段。
- 修改 `server/lib/transform.js`：`buildItem` 接收简介库并合并三个字段。
- 修改 `server/runtime.js`：`buildFetchSchedule` 支持 `loadDescriptions`（默认空实现），`createRuntime` 注入真实加载器。
- 修改 `src/types.ts`：`ScheduleItem` 可选字段与来源类型。
- 修改 `src/components/DetailDialog.tsx`：中文优先、英文折叠、缺失提示、来源行。
- 修改 `src/styles/app.css`：`.detail-desc-note` / `.detail-desc-original*` / `.detail-desc-source*`。
- 修改 `tests/e2e/t10-dialogs.spec.ts`：新增 `[T10-DESC-ZH]`。
- 修改 `package.json`：添加 `descriptions:check` 脚本。
- 修改 `README.md`、`docs/runbook.md`：中文简介维护与每季补译说明。
- 创建 WorkBuddy 定时任务（不改仓库文件）：每季自动补译。

## Design Direction Note

- **目的**：中文读者在详情弹窗里直接读懂简介，并能一眼追溯来源、按需展开英文原文。
- **调性**：沿用 endfield-ui 工业实用方向（纸底/墨色/单一酸黄、细线分区、Saira + Noto Sans SC）；本功能只加信息层级，不加装饰特效。frontend-design 的渐变/阴影类氛围建议与 endfield-ui 冲突时，**以 endfield-ui 固定规则为准**。
- **记忆点**：简介正文之后的「查看英文原文」折叠条与「简介来源」小字，像档案字段的附注；默认收起，不抢正文。

---

### Task 1: 数据契约、简介库解析与转换合并

**Files:**
- Create: `shared/descriptions.js`, `shared/descriptions.d.ts`
- Create: `server/lib/descriptions.js`
- Create: `scripts/check-descriptions.mjs`
- Create: `server/__tests__/descriptions.test.js`
- Modify: `shared/schedule.schema.json`
- Modify: `server/lib/transform.js`
- Modify: `server/runtime.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `transformSchedule` 现有参数；`sanitizeExternalUrl(raw)`、`cleanDescription(raw)`（同文件已有导出）。
- Produces:
  - `shared/descriptions.js`: `DESCRIPTION_SOURCES`（只读数组）、`DESCRIPTION_SOURCE_LABELS`、`descriptionSourceLabel(source: unknown): string`（未知返回 `''`）。
  - `server/lib/descriptions.js`:
    - `DESCRIPTION_LIBRARY_PATH: string`（`server/data/descriptions-zh.json` 绝对路径）
    - `parseDescriptionLibrary(raw): { entries: Record<string, { title: string; zh: string; source: string; sourceUrl: string | null }>, errors: string[] }`
    - `loadDescriptionEntries(filePath = DESCRIPTION_LIBRARY_PATH): Record<string, { title: string; zh: string; source: string; sourceUrl: string | null }>`（永不抛错，异常/坏文件返回 `{}`）
    - `collectMissingDescriptions(doc, entries): Array<{ mediaId: number; title: string; titleNative: string; description: string }>`（按 `mediaId` 升序、去重；判定标准：该 mediaId 不在 entries 中）
  - `buildFetchSchedule({ ..., loadDescriptions = () => ({}) })`：每次 `fetchSchedule` 调用都调用一次 `loadDescriptions()` 并把返回对象作为 `descriptionLibrary` 传给 `transformSchedule`。
  - `transformSchedule({ ..., descriptionLibrary = {} })`；每个 item 新增字段 `descriptionZh`、`descriptionSource`、`descriptionSourceUrl`。

- [ ] **Step 1: 写失败测试**（`server/__tests__/descriptions.test.js`）

  至少覆盖：
  ```js
  import test from 'node:test';
  import assert from 'node:assert/strict';
  import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
  import os from 'node:os';
  import path from 'node:path';
  import { descriptionSourceLabel, DESCRIPTION_SOURCE_LABELS } from '../../shared/descriptions.js';
  import {
    parseDescriptionLibrary,
    loadDescriptionEntries,
    collectMissingDescriptions,
  } from '../lib/descriptions.js';
  import { buildBangumiIndex, transformSchedule } from '../lib/transform.js';
  import { buildFetchSchedule } from '../runtime.js';
  import { assertScheduleInvariants, validateScheduleDoc } from '../lib/schema.js';
  ```
  测试用例与断言：
  1. `descriptionSourceLabel('bangumi') === 'Bangumi'`、`'self' === '自译'`、未知值 `''`；`DESCRIPTION_SOURCE_LABELS` 六项齐全。
  2. `parseDescriptionLibrary` 接受合法条目 `{ version: 1, entries: { '211877': { title: '彼女の友達', zh: '第一段', source: 'self', sourceUrl: null } } }`，`errors` 为空且 entries 含该 key。
  3. 拒绝并记录 errors：version≠1；mediaId 非 `/^\d+$/`；`zh` 为空或无汉字（如 `'English only'`、`'日本語のあらすじ'`）；source 不在枚举；非 self 来源无合法 URL；self 来源带 URL；`sourceUrl` 为 `javascript:alert(1)`。非法条目不得出现在 `entries`。
  4. `loadDescriptionEntries`：不存在的文件路径返回 `{}`；写入 `{bad json` 的文件返回 `{}`；写入合法临时文件返回对应 entries。
  5. `transformSchedule` 合并（用 `test/fixtures/schedule-fixtures.js` 的 `makeBaseWeek` / `makeRawAiring` 与 `test/fixtures/bangumi-data.json` 搭最小输入，或复用 `transform.test.js` 的 `runTransform` 方式）：传入 `descriptionLibrary: { '211877': {...} }` 后，命中 item 的 `description` 保持英文原文不变，`descriptionZh` 为中文、`descriptionSource === 'bangumi'`、`descriptionSourceUrl` 为给定 URL；未命中 item 得到 `descriptionZh === ''`、`descriptionSource === null`、`descriptionSourceUrl === null`；`validateScheduleDoc(doc).ok === true` 且 `assertScheduleInvariants(doc)` 为空。
  6. schema：不带三个新字段的旧 doc 仍 `validateScheduleDoc(...).ok === true`；带非法 `descriptionSource: 'bilibili'` 或 `descriptionSourceUrl: 'javascript:alert(1)'` 的 item `ok === false`。
  7. `collectMissingDescriptions(doc, entries)`：仅返回不在 entries 的 mediaId，按升序且不重复；库里多出的 key 不影响结果。
  8. `buildFetchSchedule` 重读：桩 `anilist`/`bangumi`（参考 `server/__tests__/cli-doctor.test.js:95` 的假提供者）＋ `loadDescriptions` 依次返回 `{}`、`{ '900001': { title:'x', zh:'中文简介', source:'self', sourceUrl:null } }`；连续调用两次 `fetchSchedule`，第一次 `doc.items[0].descriptionZh === ''`，第二次 `=== '中文简介'`；`loadDescriptions` 抛错时刷新仍成功且 `descriptionZh === ''`。

- [ ] **Step 2: 跑测试确认失败**

  Run: `node --test server/__tests__/descriptions.test.js`
  Expected: FAIL（模块 `shared/descriptions.js` / `server/lib/descriptions.js` 不存在）。

- [ ] **Step 3: 实现共享映射**（`shared/descriptions.js` + `.d.ts`）

  ```js
  export const DESCRIPTION_SOURCES = Object.freeze(['bangumi', 'moegirl', 'zhwiki', 'official', 'web', 'self']);
  export const DESCRIPTION_SOURCE_LABELS = Object.freeze({
    bangumi: 'Bangumi',
    moegirl: '萌娘百科',
    zhwiki: '中文维基',
    official: '官方中文页',
    web: '中文网页',
    self: '自译',
  });
  export function descriptionSourceLabel(source) {
    return typeof source === 'string' && Object.prototype.hasOwnProperty.call(DESCRIPTION_SOURCE_LABELS, source)
      ? DESCRIPTION_SOURCE_LABELS[source]
      : '';
  }
  ```
  `.d.ts` 导出 `DescriptionSource` 联合类型、上述常量与函数声明。

- [ ] **Step 4: 实现 `server/lib/descriptions.js`**

  - `parseDescriptionLibrary(raw)`：要求 `raw.version === 1` 且 `raw.entries` 是普通对象；逐条校验（key `/^\d+$/`、`title` 非空字符串、`zh` 非空且含 `/[\u4e00-\u9fff]/u`、`source` 在 `DESCRIPTION_SOURCES`、`sourceUrl` 规则：self 必须为 `null`/缺省，其余必须匹配 `/^https?:\/\/\S+$/` 且 `new URL()` 可解析）；`zh` 存 trim 后字符串；`sourceUrl` 对 self 归一为 `null`；错误 push 进 `errors` 文本（含 mediaId 与原因），非法条目跳过。
  - `loadDescriptionEntries(filePath = DESCRIPTION_LIBRARY_PATH)`：`readFileSync` + `JSON.parse` 后调用 `parseDescriptionLibrary`，任何异常返回 `{}`；成功返回 `entries`。
  - `collectMissingDescriptions(doc, entries)`：遍历 `doc.items`，按 `mediaId` 去重，`entries[String(mediaId)]` 不存在或 `zh` 为空则计入，结果按 `mediaId` 升序，含 `title`、`titleNative`、`description`（原样用于翻译参考）。
  - `DESCRIPTION_LIBRARY_PATH` 用 `fileURLToPath(new URL('../data/descriptions-zh.json', import.meta.url))`。

- [ ] **Step 5: 扩展 schema 与 transform**

  - `shared/schedule.schema.json` 的 `$defs.item.properties` 增加（不加入 `required`）：
    ```json
    "descriptionZh": { "type": "string", "maxLength": 2001, "description": "中文简介；无则空串" },
    "descriptionSource": { "type": ["string", "null"], "enum": ["bangumi", "moegirl", "zhwiki", "official", "web", "self", null] },
    "descriptionSourceUrl": { "type": ["string", "null"], "pattern": "^https?://\\S+$" }
    ```
  - `server/lib/transform.js`：`transformSchedule` 参数新增 `descriptionLibrary = {}`；`buildItem(row, media, mediaId, match, descriptionLibrary = {})` 中查 `descriptionLibrary[String(mediaId)]`，用 `cleanDescription(entry.zh)` 得 `descriptionZh`；`descriptionSource` 仅当 `descriptionZh` 非空且来源在 `DESCRIPTION_SOURCES` 中时取其值否则 `null`；`descriptionSourceUrl` 仅当来源不是 `self` 且 `sanitizeExternalUrl(entry.sourceUrl)` 有效时为该 URL，否则 `null`；在 `description` 后写入这三个字段；`kept.map(...)` 调用处传 `descriptionLibrary`。

- [ ] **Step 6: 接运行时加载器**

  - `server/runtime.js`：`buildFetchSchedule` 参数解构增加 `loadDescriptions = () => ({})`；在每次 `fetchSchedule` 内部拼接 `transformSchedule` 前：
    ```js
    let descriptionLibrary = {};
    try {
      const loaded = typeof loadDescriptions === 'function' ? loadDescriptions() : null;
      if (isPlainObject(loaded)) descriptionLibrary = loaded;
    } catch {
      descriptionLibrary = {};
    }
    ```
    并把 `descriptionLibrary` 传给 `transformSchedule`。`createRuntime` 调用 `buildFetchSchedule` 时传入 `loadDescriptions: loadDescriptionEntries`（从 `./lib/descriptions.js` 引入）。

- [ ] **Step 7: 实现检查脚本**

  `scripts/check-descriptions.mjs`：
  - 参数解析：`--schedule <path>`（默认 `HOSO_DATA_DIR` 或 `%LOCALAPPDATA%/HosoTimetable/data/schedule.json`，与 `scripts/build-standalone.mjs` 的 `defaultDataDir()` 一致）、`--library <path>`（默认简介库路径）。
  - 读取 schedule JSON（只取 `items`）与原始库 JSON；调用 `parseDescriptionLibrary`、`collectMissingDescriptions`。
  - 输出示例（缺条目时）：
    ```text
    中文简介覆盖：79 / 83
    缺失 4 部：
    211877 | 彼女の友達 | For the first time in my life...
    库校验错误 1 条：
    - 211878: zh 必须包含中文
    ```
  - 无缺失且无库错误退出码 0，否则退出码 1；有覆盖时同时输出各来源计数（如 `来源分布：self 40 / zhwiki 12 / bangumi 5 ...`）。
  - `package.json` scripts 增加 `"descriptions:check": "node scripts/check-descriptions.mjs"`。

- [ ] **Step 8: 跑测试确认通过**

  Run: `node --test server/__tests__/descriptions.test.js server/__tests__/transform.test.js server/__tests__/schema.test.js server/__tests__/cli-doctor.test.js`
  Expected: 全部 PASS。

- [ ] **Step 9: 提交**

  ```bash
  git add shared/descriptions.js shared/descriptions.d.ts server/lib/descriptions.js scripts/check-descriptions.mjs server/__tests__/descriptions.test.js shared/schedule.schema.json server/lib/transform.js server/runtime.js package.json
  git commit -m "feat: 中文简介数据契约、简介库解析与刷新合并"
  ```

---

### Task 2: 详情弹窗中文简介、英文折叠与来源标注

**Files:**
- Modify: `src/types.ts`
- Modify: `src/components/DetailDialog.tsx`
- Modify: `src/styles/app.css`
- Test: `tests/e2e/t10-dialogs.spec.ts`

**Interfaces:**
- Consumes: `descriptionSourceLabel(source)` 来自 `../../shared/descriptions.js`；`ScheduleItem.descriptionZh?`、`descriptionSource?: DescriptionSource | null`、`descriptionSourceUrl?: string | null`。
- Produces: 详情弹窗 DOM 类名 `.detail-desc-note`、`.detail-desc-text`、`details.detail-desc-original`（内含 `summary.detail-desc-original-summary` 与 `p.detail-desc-original-text[lang="en"]`）、`p.detail-desc-source`（链接 `.detail-desc-source-link` 或无链接文本）。

- [ ] **Step 1: 写失败 E2E**（追加到 `tests/e2e/t10-dialogs.spec.ts` 末尾）

  新增 `test('[T10-DESC-ZH] 中文简介优先、英文折叠、来源标注与缺失回退', async ({ page }) => { ... })`，用 `readyBody()` + `openFixed(page, FIXTURE_NOWS.ready, body)`，取周六行 `satItems`（与既有 `T10-DETAIL` 相同排序方式）并修改其中 4 条：
  - 行 A（有中文 + Bangumi 来源）：`descriptionZh = '中文剧情简介甲。'`，`descriptionSource = 'bangumi'`，`descriptionSourceUrl = 'https://bgm.tv/subject/12345'`，保留英文 `description`（原夹具为中文占位也没关系，断言以 `description` 变量为准）。
  - 行 B（中文 + 自译）：`descriptionZh = '中文剧情简介乙。'`，`descriptionSource = 'self'`，`descriptionSourceUrl = null`。
  - 行 C（只有英文）：`descriptionZh = ''`，`descriptionSource = null`，`descriptionSourceUrl = null`，`description = 'English synopsis only.'`。
  - 行 D（全空）：`descriptionZh = ''`，`descriptionSource = null`，`descriptionSourceUrl = null`，`description = ''`。

  断言（逐行点击对应 row，`dialog` 为 `page.locator('dialog.detail-dialog')`；每测完一行用 Esc 或底部关闭按钮关闭并等 `dialog` 消失后再点下一行）：
  - 行 A：`dialog.locator('.detail-desc > .detail-desc-text')` 文本为 `中文剧情简介甲。`；`.detail-desc-note` 数量 0；`details.detail-desc-original` 存在且无 `open` 属性；`summary.detail-desc-original-summary` 文本 `查看英文原文`；`p.detail-desc-original-text` 属性 `lang="en"` 且文本为行 A 的原英文；点击 summary 后 `details` 具 `open` 属性且英文可见，再按 Enter 可收起；`.detail-desc-source` 文本 `简介来源：Bangumi`，内含 `a.detail-desc-source-link` href 等于 A 的 URL、`target="_blank"`、`rel="noopener noreferrer"`。
  - 行 A 展开英文后设视口 `375×812`：`document.documentElement.scrollWidth <= clientWidth`，dialog 面板左右边界不超出视口；再设回 `1440×900`。
  - 行 B：`.detail-desc-source` 文本 `简介来源：自译`，内部 `a` 数量 0。
  - 行 C：`.detail-desc > .detail-desc-text` 文本 `English synopsis only.`；`.detail-desc-note` 文本 `暂无中文简介`；`details.detail-desc-original` 数量 0；`.detail-desc-source` 数量 0。
  - 行 D：`.detail-desc > .detail-desc-text` 文本 `暂无简介。`；`.detail-desc-note` 和 `.detail-desc-original`、`.detail-desc-source` 数量均为 0。
  - 非法链接：把行 A 的 `descriptionSourceUrl` 改为 `'javascript:alert(1)'` 后重新打开，`.detail-desc-source` 仍显示 `简介来源：Bangumi` 但内部 `a` 数量 0。
  - 可访问性：`summary` 有可见焦点圈（聚焦后计算样式 `outline-style` 不是 `none` 且 `outline-width` 为 `2px`），其 boundingBox 高度 ≥44。

- [ ] **Step 2: 跑测试确认失败**

  Run: `CODEBUDDY_SAFE_DELETE_BULK_APPROVAL_ENABLED=0 npm run build && npx playwright test tests/e2e/t10-dialogs.spec.ts -g "T10-DESC-ZH" --trace off --output=test-results-desc`
  Expected: FAIL（弹窗只渲染原英文/旧夹具文案，`.detail-desc-note` 不存在等）。

- [ ] **Step 3: 扩展类型**（`src/types.ts`）

  import `type { DescriptionSource } from '../shared/descriptions.js'`；在 `ScheduleItem` 的 `description` 后增加：
  ```ts
  /** 中文简介（本地简介库合并；未收录时为空串） */
  descriptionZh?: string;
  /** 中文简介来源；无中文时为 null */
  descriptionSource?: DescriptionSource | null;
  /** 网页来源链接；自译或无效时为 null */
  descriptionSourceUrl?: string | null;
  ```

- [ ] **Step 4: 实现弹窗渲染**（`src/components/DetailDialog.tsx`）

  替换现有 `descriptionText` 计算为：
  ```ts
  const descriptionZh = typeof item.descriptionZh === 'string' ? item.descriptionZh.trim() : '';
  const descriptionEn = typeof item.description === 'string' ? item.description.trim() : '';
  const descriptionText = descriptionZh || descriptionEn || '暂无简介。';
  const hasEnglishOriginal = descriptionZh !== '' && descriptionEn !== '';
  const showMissingZh = descriptionZh === '' && descriptionEn !== '';
  const sourceLabel = descriptionZh ? descriptionSourceLabel(item.descriptionSource) : '';
  const sourceUrlRaw = typeof item.descriptionSourceUrl === 'string' ? item.descriptionSourceUrl.trim() : '';
  const sourceUrl = /^https?:\/\/\S+$/i.test(sourceUrlRaw) ? sourceUrlRaw : null;
  ```
  把现有 `<div className="detail-desc">` 内容替换为：
  ```tsx
  <div className="detail-desc">
    <p className="detail-inline-label">简介</p>
    {showMissingZh ? <p className="detail-desc-note">暂无中文简介</p> : null}
    <p className="detail-desc-text">{descriptionText}</p>
    {hasEnglishOriginal ? (
      <details className="detail-desc-original">
        <summary className="detail-desc-original-summary">查看英文原文</summary>
        <p className="detail-desc-original-text" lang="en">
          {descriptionEn}
        </p>
      </details>
    ) : null}
    {descriptionZh && sourceLabel ? (
      <p className="detail-desc-source">
        简介来源：
        {sourceUrl ? (
          <a
            className="detail-desc-source-link"
            href={sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            {sourceLabel}
          </a>
        ) : (
          sourceLabel
        )}
      </p>
    ) : null}
  </div>
  ```

- [ ] **Step 5: 添加样式**（`src/styles/app.css` 紧跟 `.hoso-dialog .detail-desc-text` 之后）

  ```css
  .hoso-dialog .detail-desc-note {
    margin: 0.3rem 0 0;
    font-family: var(--ef-font-text);
    font-size: 0.78rem;
    font-weight: 600;
    line-height: 1.6;
    color: var(--ef-ink-2);
  }

  .hoso-dialog .detail-desc-original {
    margin-top: 0.55rem;
    padding-top: 0.1rem;
    border-top: 1px solid var(--ef-rule);
  }

  .hoso-dialog .detail-desc-original-summary {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    min-height: 44px;
    list-style: none;
    font-family: var(--ef-font-text);
    font-size: 0.8rem;
    font-weight: 700;
    color: var(--ef-ink-2);
    cursor: pointer;
  }

  .hoso-dialog .detail-desc-original-summary::-webkit-details-marker {
    display: none;
  }

  .hoso-dialog .detail-desc-original-summary::before {
    content: '+';
    width: 1em;
    font-family: var(--ef-font-ui);
    font-weight: 700;
  }

  .hoso-dialog .detail-desc-original[open] .detail-desc-original-summary::before {
    content: '−';
  }

  .hoso-dialog .detail-desc-original-summary:focus-visible,
  .hoso-dialog .detail-desc-source-link:focus-visible {
    outline: 2px solid var(--ef-ink);
    outline-offset: 2px;
  }

  .hoso-dialog .detail-desc-original-text {
    margin: 0.15rem 0 0.35rem;
    font-family: var(--ef-font-text);
    font-size: 0.85rem;
    line-height: 1.75;
    color: var(--ef-ink-2);
    overflow-wrap: anywhere;
    white-space: pre-line;
  }

  .hoso-dialog .detail-desc-source {
    margin: 0.5rem 0 0;
    font-family: var(--ef-font-text);
    font-size: 0.78rem;
    line-height: 1.6;
    color: var(--ef-ink-2);
  }

  .hoso-dialog .detail-desc-source-link {
    color: var(--ef-ink);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  ```

- [ ] **Step 6: 跑测试确认通过**

  Run: `CODEBUDDY_SAFE_DELETE_BULK_APPROVAL_ENABLED=0 npm run build && npx playwright test tests/e2e/t10-dialogs.spec.ts -g "T10-DETAIL|T10-DESC-ZH" --trace off --output=test-results-desc && npm run typecheck`
  Expected: PASS（既有 `T10-DETAIL` 与新增 `T10-DESC-ZH` 均通过；无类型错误）。

- [ ] **Step 7: 提交**

  ```bash
  git add src/types.ts src/components/DetailDialog.tsx src/styles/app.css tests/e2e/t10-dialogs.spec.ts
  git commit -m "feat: 详情弹窗中文简介优先、英文折叠与来源标注"
  ```

---

### Task 3: 中文简介数据（批次 1：按 mediaId 升序前 28 部缺失作品）

**Files:**
- Create: `server/data/descriptions-zh.json`
- Modify: 同上文件（逐批追加）

**Interfaces:**
- Consumes: `npm run descriptions:check`（Task 1）输出的缺失列表；缓存中的 `title`、`titleNative`、`titleRomaji`、`description`（英文原文）。
- Produces: `descriptions-zh.json` 中每条 `entries[String(mediaId)] = { title, zh, source, sourceUrl }`，格式符合 Task 1 的 `parseDescriptionLibrary`。

**来源与翻译规则（批次 2/3 同样适用）：**
1. 先找现成中文资料：中文维基（`zh.wikipedia.org`）、萌娘百科（`zh.moegirl.org.cn`）、Bangumi（`bgm.tv`；只接受确实是**中文**的简介，日文原文不能用）、官方中文页或其他可核验中文页面。
2. 必须核验是同一部作品：标题/原名/年份/话数对应，简介内容与原英文大意对应；采用时 `source` 填对应枚举，`sourceUrl` 填该页面 URL。
3. 找不到或核验不过：按当前英文 `description` 自译为简体中文（`source: "self"`、`sourceUrl: null`）。用作品中文名 `title` 指代作品，不编造剧情，保留原意；原文末尾 `(Source: X)` 译成 `（来源：X）`；原文为空时先查中文源，查不到再以一句可核实的作品说明补足，仍查不到必须报告给控制器而不是编造剧情。
4. `title` 记录当前缓存里的 `titleNative || title`；`zh` 为纯文本（单段或保留原有换行都行，不要 wiki 标记/HTML）；≤2000 字。
5. 不删除或改写库中已有其他条目。

- [ ] **Step 1: 获取待处理清单**

  Run: `npm run descriptions:check`
  Expected: 退出码 1，列出当前所有缺失作品（当前应为 83 部）；按输出顺序（mediaId 升序）取前 28 部本批处理。

- [ ] **Step 2: 逐条查源/自译并写入 `server/data/descriptions-zh.json`**

  首次创建文件骨架 `{ "version": 1, "entries": { ... } }`，按任务 1 格式写入本批 28 条；每条至少有 `title`、`zh`、`source`、`sourceUrl`。对采用网页来源的条目，在完成前实际打开/核验页面标题与内容（不要只凭搜索摘要）。

- [ ] **Step 3: 校验本批格式与进度**

  Run: `npm run descriptions:check`
  Expected: `库校验错误 0 条`；缺失数由 83 降到 55（若实现时实际缺失总数不是 83，则减少 28）。若仍有库校验错误，修正后重跑。

- [ ] **Step 4: 提交**

  ```bash
  git add server/data/descriptions-zh.json
  git commit -m "data: 补齐本周中文简介 第 1 批"
  ```

---

### Task 4: 中文简介数据（批次 2：中段 28 部）

**Files:**
- Modify: `server/data/descriptions-zh.json`

**Interfaces:**
- Consumes: Task 1 检查脚本、Task 3 的格式与来源规则。
- Produces: 新增 28 条中文简介条目，不修改已有条目（除非为修正核验错误）。

- [ ] **Step 1: 获取下一批缺失清单**

  Run: `npm run descriptions:check`
  Expected: 按 mediaId 升序列出上一批剩余条目；取前 28 部（若剩余不足 28 则取全部）。

- [ ] **Step 2: 按 Task 3 规则逐条查源/自译并写入**

  每条记录 `title`、`zh`、`source`、`sourceUrl`；网页来源必须打开核验，不能把日文当中文；英文自译须对应原文。

- [ ] **Step 3: 校验进度**

  Run: `npm run descriptions:check`
  Expected: `库校验错误 0 条`；缺失数较上一批减少处理的数量（约剩 27）。

- [ ] **Step 4: 提交**

  ```bash
  git add server/data/descriptions-zh.json
  git commit -m "data: 补齐本周中文简介 第 2 批"
  ```

---

### Task 5: 中文简介数据（批次 3：剩余全部直至 0 缺失）

**Files:**
- Modify: `server/data/descriptions-zh.json`

**Interfaces:**
- Consumes: Task 1 检查脚本、Task 3 的规则与格式。
- Produces: 简介库覆盖当前排期全部不同 `mediaId`。

- [ ] **Step 1: 获取剩余缺失清单**

  Run: `npm run descriptions:check`
  Expected: 列出剩余缺失作品。

- [ ] **Step 2: 按 Task 3 规则处理剩余全部条目**

  重点处理无 `bangumiId` 的国产动画/迷你番（可查中文维基、萌娘百科、官方页或按英文原文自译）；原文为空的作品按 Task 3 第 3 条处理。

- [ ] **Step 3: 校验全覆盖**

  Run: `npm run descriptions:check`
  Expected: 退出码 0；输出类似 `中文简介覆盖：83 / 83`、`库校验错误 0 条`；若实际作品数与 83 不同，以当前缓存的实际 distinct mediaId 数为准且必须 100% 覆盖。

- [ ] **Step 4: 抽查质量**

  随机抽 10 条：中文通顺、与原英文/中文源内容对应、来源标注正确（网页来源 URL 可打开且是同一作品；自译条目 URL 为 null）。发现问题直接修正并重跑 Step 3。

- [ ] **Step 5: 提交**

  ```bash
  git add server/data/descriptions-zh.json
  git commit -m "data: 补齐本周中文简介 第 3 批"
  ```

---

### Task 6: 刷新缓存、重建单文件、文档与全量验收

**Files:**
- Modify: `README.md`, `docs/runbook.md`（补「中文简介与每季补译」小节）
- 产物不提交：`番剧时间表.html`

**Interfaces:**
- Consumes: Task 1–5 的代码、测试、简介库与检查脚本。
- Produces: 运行中缓存与离线 HTML 含中文简介字段；全量测试通过；文档可指导维护。

- [ ] **Step 1: 类型检查与单元测试**

  Run: `npm run typecheck && npm test`
  Expected: 类型检查通过；单测全部 PASS（含新增 `descriptions.test.js`；跳过项数量与之前一致）。

- [ ] **Step 2: 重启后台服务并刷新真实缓存**

  Run:
  ```bash
  npm run service:stop && npm run service:start && npm run refresh
  ```
  Expected: 服务 health ok；刷新成功并更新 `%LOCALAPPDATA%\HosoTimetable\data\schedule.json`。用下面命令核对真实缓存：
  ```bash
  node -e "const fs=require('fs');const d=JSON.parse(fs.readFileSync(process.env.LOCALAPPDATA+'/HosoTimetable/data/schedule.json','utf8'));const m=[...new Set(d.items.map(i=>i.mediaId))];const ok=m.filter(id=>d.items.find(i=>i.mediaId===id).descriptionZh);console.log('distinct',m.length,'withZh',ok.length,'sample',d.items[0].descriptionZh.slice(0,30),d.items[0].descriptionSource);"
  ```
  Expected: `withZh === distinct`（当前 83/83）；`description` 仍是英文原文。若刷新失败（网络等），如实报告，不得手改缓存伪造字段。
  Run: `npm run descriptions:check`
  Expected: 退出码 0，覆盖 100%。

- [ ] **Step 3: 重建离线单文件**

  Run:
  ```bash
  unset HOSO_DATA_DIR
  CODEBUDDY_SAFE_DELETE_BULK_APPROVAL_ENABLED=0 npm run build
  CODEBUDDY_SAFE_DELETE_BULK_APPROVAL_ENABLED=0 npm run build:standalone
  ```
  Expected: `已生成：...\番剧时间表.html`，条目数与当前缓存一致；检查内嵌数据每条都有 `descriptionZh`：
  ```bash
  node -e "const fs=require('fs');const h=fs.readFileSync('番剧时间表.html','utf8');const B='/*__HOSO_DATA_BEGIN__*/',E='/*__HOSO_DATA_END__*/';const d=JSON.parse(h.slice(h.indexOf(B)+B.length,h.indexOf(E)));console.log(d.items.length,d.items.every(i=>typeof i.descriptionZh==='string'),d.items.filter(i=>!i.descriptionZh).length);"
  ```
  Expected: `true` 且缺失数为 0。

- [ ] **Step 4: 全量 E2E**

  Run: `npx playwright test --trace off --output=test-results-desc-final`
  Expected: 全部 PASS（既有 50 项 + 新增 `T10-DESC-ZH`）。若出现既有 P14 类抖动，按既有流程单独复跑确认，不弱化断言。

- [ ] **Step 5: `file://` 实测离线 HTML**

  用 msedge 打开 `番剧时间表.html`，点开任意一行详情，断言并截图：
  - `.detail-desc .detail-desc-text` 含中文（`/[\u4e00-\u9fff]/`）且不是英文原段；
  - `details.detail-desc-original` 存在，展开后含英文原文；
  - `.detail-desc-source` 含「简介来源：」；
  - 控制台无错误。
  用一次性 Playwright 脚本执行（不提交脚本）；若发现刷新后英文/中文不对，回到 Task 6 Step 2 排查。

- [ ] **Step 6: 更新文档**

  在 `README.md` 与 `docs/runbook.md` 增加「中文简介与每季补译」小节：简介库路径与格式、`npm run descriptions:check` 用法、如何新增/修正条目、刷新后重建 standalone 的命令、每季自动补译任务的存在与月份规则；说明未收录作品会显示英文 +「暂无中文简介」。改完后运行 `npm test` 确认既有 docs-contract 测试仍通过。

- [ ] **Step 7: 提交文档**

  ```bash
  git add README.md docs/runbook.md
  git commit -m "docs: 补充中文简介维护与每季补译说明"
  ```

---

### Task 7: 每季自动补译定时任务

**Files:** 无仓库文件改动（通过 `automation_update` 创建 WorkBuddy 定时任务）。

**Interfaces:**
- Consumes: 仓库中的 `descriptions-zh.json` 格式、`scripts/check-descriptions.mjs`、Task 6 文档/命令。
- Produces: 一个 ACTIVE 的 recurring automation。

- [ ] **Step 1: 创建定时任务**

  调用 `automation_update`：
  - `mode: "create"`
  - `name: "每季新番中文简介补译"`
  - `scheduleType: "recurring"`
  - `status: "ACTIVE"`
  - `rrule: "FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0"`
  - `cwds: "C:/Users/Victor Thirty/Desktop/Website"`
  - `prompt`（自包含）：
    ```text
    你是「番剧时间表」的每季新番中文简介补译任务，工作目录 C:/Users/Victor Thirty/Desktop/Website。
    先取北京时间（Asia/Shanghai）的月份；若不是 1、4、7、10 月，直接结束，不写任何文件、不运行命令。
    若在 1/4/7/10 月：
    1) 运行 `npm run descriptions:check`，找出当前排期缓存（%LOCALAPPDATA%/HosoTimetable/data/schedule.json）里还没有中文简介的 mediaId。若命令退出码为 0（无缺失），直接结束并回复“本周排期中文简介已齐全，无需补译”。
    2) 对每个缺失作品按以下规则补条目到 server/data/descriptions-zh.json（不删除已有条目，保持 version 1，每条含 title、zh、source、sourceUrl）：
       - 先查中文现成资料：中文维基、萌娘百科、Bangumi（只接受中文简介，日文原文不能当中文）、官方中文页或其他可核验中文页面；必须核对是同一部作品且内容对应，采用时填对应 source 与真实页面 sourceUrl。
       - 找不到或对不上：按缓存里该条目的英文 description 自译成简体中文，source 填 "self"，sourceUrl 填 null，不编造剧情；原文末尾 (Source: X) 译为（来源：X）；title 取 titleNative 为空则 title。
       - zh 必须是中文、至少含一个汉字、≤2000 字纯文本。
    3) 运行 `npm run descriptions:check`（必须覆盖 100% 且 0 校验错误）、`npm run typecheck`、`npm test`。
    4) 若本机服务在运行，重启服务后运行 `npm run refresh` 让缓存带上新字段；再运行 `CODEBUDDY_SAFE_DELETE_BULK_APPROVAL_ENABLED=0 npm run build` 和 `CODEBUDDY_SAFE_DELETE_BULK_APPROVAL_ENABLED=0 npm run build:standalone`（先 unset HOSO_DATA_DIR）重建离线 HTML。
    5) 任何步骤失败：不要留下半成品数据，报告失败项与原因；全部成功后汇报新增条目数、来源分布、仍未能补译（若有）的作品清单。
    ```
- [ ] **Step 2: 确认任务已创建**

  调用 `automation_update` `mode: "list"`，确认存在名称为「每季新番中文简介补译」、状态 ACTIVE、rrule 为每周一 09:00 的任务。若工具不支持当前会话，记录为阻塞并告知用户手动创建方式。

---

## Self-Review

- **Spec coverage**：来源策略 Task 3–5 + Task 1 规则；英文折叠与来源 Task 2；刷新兜底与重读 Task 1；每季自动补译 Task 7；覆盖验收 Task 5/6；文档 Task 6。
- **Type consistency**：`descriptionZh` / `descriptionSource` / `descriptionSourceUrl` 三字段在 schema、transform、types、DetailDialog、测试中同名；来源枚举与标签统一由 `shared/descriptions.js` 提供。
- **Review Focus 对应测试**：库缺失/损坏（Task 1 Step 1 用例 4/8）；折叠可访问性（Task 2 Step 1）；非法 URL（Task 1 用例 3 + Task 2）；旧数据兼容（Task 1 用例 5/6、Task 2 行 C/D、既有 T10）；窄屏（Task 2 Step 6 后跑 T10/P15 相关既有测试，Task 6 全量 E2E）。
