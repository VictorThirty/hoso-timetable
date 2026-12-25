# 第三方许可与署名（Third-Party Notices）

本项目「放送表 / Anime Timetable」为**个人非商业使用**。以下版本以提交到仓库的 `package-lock.json` 为唯一依据；`README.md` 不写浮动版本范围。依赖各自版权归其权利人所有，本项目不宣称任何第三方商标或官方隶属关系。页脚（`src/components/Footer.tsx`）含简短署名：AniList、bangumi-data / CC BY 4.0、Saira 与 Noto Sans SC 的 SIL OFL 1.1、与 AniList/Bangumi 无隶属关系及封面版权归原作者与权利人的声明；`endfield-ui` 资产的非商业许可副本随 `src/vendor/endfield/LICENSE` 附带。

## 运行时依赖

| 组件 | 版本（lockfile） | 许可 | 用途与链接 |
| --- | --- | --- | --- |
| React / React DOM | 19.3.1 / 19.3.1 | MIT | UI 渲染；https://react.dev/ ，许可 https://github.com/facebook/react/blob/main/LICENSE |
| Express | 5.3.0 | MIT | HTTP 服务；https://expressjs.com/ ，许可 https://github.com/expressjs/express/blob/master/LICENSE |
| compression | 1.8.2 | MIT | gzip 压缩；https://github.com/expressjs/compression |
| Ajv | 8.20.0 | MIT | JSON Schema 校验；https://ajv.js.org/ ，许可 https://github.com/ajv-validator/ajv/blob/master/LICENSE |
| undici | 8.14.1 | MIT | 可选代理 dispatcher；https://github.com/nodejs/undici |
| bangumi-data | 0.3.241 | **CC-BY-4.0** | 中文标题与 Bangumi 条目链接的数据快照，数据来源 **Bangumi 社区**，按署名要求在项目页脚、README 与本清单署名；远端固定版本加本地快照回退；https://github.com/bangumi-data/bangumi-data ，许可 https://creativecommons.org/licenses/by/4.0/ |
| @fontsource-variable/saira | 5.3.1 | **OFL-1.1** | Saira 可变字体自托管；https://fonts.google.com/specimen/Saira ，许可 https://openfontlicense.org/ 与 https://scripts.sil.org/OFL |
| @fontsource-variable/noto-sans-sc | 5.3.2 | **OFL-1.1** | Noto Sans SC 可变字体自托管；https://fonts.google.com/noto/specimen/Noto+Sans+SC ，许可同上 |
| Node.js 运行时副本 | 本机现有 Node.js ≥22.13 | MIT | 后台常驻时复制到 `<DATA_DIR>/runtime/node-<版本>-<哈希前8位>.exe` 独立运行；使用内置 `node:sqlite` 模块，无额外 SQLite 第三方 npm 依赖；https://nodejs.org/ ，许可 https://github.com/nodejs/node/blob/main/LICENSE |

## 开发/测试依赖

| 组件 | 版本（lockfile） | 许可 | 用途与链接 |
| --- | --- | --- | --- |
| Vite | 8.4.4 | MIT | 构建与开发服务器；https://vite.dev/ |
| @vitejs/plugin-react | 6.3.1 | MIT | Vite 的 React 插件（仅 dev）；https://github.com/vitejs/vite-plugin-react |
| TypeScript | 7.1.2 | **Apache-2.0** | 类型检查（仅 dev）；https://www.typescriptlang.org/ ，许可 https://github.com/microsoft/TypeScript/blob/main/LICENSE.txt |
| @types/node / @types/react / @types/react-dom | 22.20.8 / 19.3.4 / 19.3.0 | MIT | 类型声明（仅 dev）；https://github.com/DefinitelyTyped/DefinitelyTyped |
| concurrently | 10.1.0 | MIT | **仅 dev**：`npm run dev` 并行拉起 API 与 Vite；https://github.com/open-cli-tools/concurrently |
| @playwright/test（Playwright） | 1.66.1 | **Apache-2.0** | 仅 dev/测试的 E2E；https://playwright.dev/ ，许可 https://github.com/microsoft/playwright/blob/main/LICENSE |

## 复用的设计资产

| 组件 | 版本 | 许可 | 说明 |
| --- | --- | --- | --- |
| endfield-ui 资产 | 本仓库安装快照 | **PolyForm Noncommercial 1.0.0** | `src/vendor/endfield/endfield.css`、`contours/contour-a.svg`、`contours/contour-b.svg`、`tokens.json`（仅作 token 依据，不打包进页面）与 `src/vendor/endfield/LICENSE`。本项目为个人**非商业**使用；如未来商用须替换资产。许可正文见随附 LICENSE，条款见 https://polyformproject.org/licenses/noncommercial/1.0.0/ |

## 数据源、封面与隶属关系

- **AniList**（https://anilist.co/ ）公共 GraphQL 接口为本项目的排期主数据源。本项目为**非官方**工具，与 AniList **无隶属、无背书关系**；使用其公开接口并遵守公开使用条款与限流约束（429 按 `Retry-After` 退避），不绕过限流、不缓存分发原始响应。
- **封面与作品信息版权**：封面图片来自 AniList CDN 原 URL，仅在本机个人界面显示，不下载、不代理、不再分发；作品信息、封面与相关商标的版权归原作者与各自权利人所有。页脚已给出归属声明。
- **bangumi-data / Bangumi 社区**：中文名与条目链接数据以 **CC-BY-4.0** 使用并署名（https://github.com/bangumi-data/bangumi-data ，https://creativecommons.org/licenses/by/4.0/ ），数据来源为 Bangumi 社区；固定版本 `0.3.241` 走 jsDelivr 元数据/快照，并有本地快照回退。
- **bangumi.tv**（https://bgm.tv/ ）：只做条目名称与外链引用，不抓取网页内容。
- 本项目不展示任何游戏官方素材或商标，不包含第三方广告或追踪脚本；CSP 不允许内联脚本与第三方脚本。

## 许可文本位置

- `src/vendor/endfield/LICENSE`：endfield-ui 资产的 PolyForm Noncommercial 1.0.0 许可全文。
- `node_modules/` 内各 npm 包自带 LICENSE 文件；精确版本与依赖树见 `package-lock.json`。
- 字体 OFL-1.1 声明见各 `@fontsource-variable` 包内许可文件与页脚；CC BY 4.0 署名见页脚与 `README.md`。
