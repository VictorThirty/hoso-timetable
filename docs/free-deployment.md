# 免费公网部署指南（Render 免费服务器 + GitHub Pages）

本文记录本项目的两种免费公网方案、所需代码改动、具体上线步骤与本地可行性验证结果。**本指南编写过程中未向 GitHub 推送任何提交、未开启远程 Pages、未创建远程 Render 服务**；相关配置与代码改动只在本地工作区准备并完成了端到端模拟验证。确认要上线时按本文第 3、4 节执行即可。

## 1. 两种免费方案怎么选

| 对比项 | 方案 A：Render 免费 Web 服务 | 方案 B：GitHub Pages 静态托管 |
| --- | --- | --- |
| 运行形态 | 真实的 Node.js Express 后端 + 前端 `dist/` | 纯静态单文件快照（`番剧时间表.html` 作为 `index.html`） |
| 数据更新 | 服务端每天 04:00 自动刷新 + 页面「更新数据」手动刷新（需管理口令） | 由 GitHub Actions 拉取最新数据并重新生成静态快照，默认每天北京时间 04:17 更新一次 |
| 冷启动 / 可用性 | 15 分钟无 HTTP 流量会休眠，再次访问唤醒约需 30 至 60 秒（Render 免费档规则） | 永不休眠，直接由 CDN 返回静态页面 |
| 数据持久性 | 业务数据存 `<DATA_DIR>/data/hoso.sqlite`（SQLite）；容器磁盘为临时文件系统，重启或重新部署后库文件可能丢失（追番也会随之重置）；排期缓存丢失会冷启动自动拉取补齐 | 数据内嵌在 HTML 里；本机浏览器打开时优先连访问者自己电脑的 `127.0.0.1:8787` 读 SQLite |
| 追番记录 | 存 Render 实例自己的 SQLite（与本机库不互通，重部署可能丢失；跨源 CORS 在非回环监听下关闭） | 在本机浏览器上打开时读写本机 `127.0.0.1:8787` 的 SQLite，与本机其它入口同步；手机/他人电脑打开时连的是访客自己的本机服务（无服务则离线暂存各自浏览器队列） |
| 国内访问情况 | `*.onrender.com` 一般可国内直连，偶尔偏慢；管理后台 `render.com` 有时需要代理 | `*.github.io` 在部分国内网络下存在 DNS 污染或访问不稳定；`github.com` 网页和 git 操作国内直连时快时慢，不稳定时可用 Watt Toolkit 等 GitHub 加速工具或代理 |
| 额外账号要求 | 需要 Render 账号（可用 GitHub 一键授权登录） | 只需要现有的 GitHub 账号 |

两个方案互斥性为零：仓库里同时保留 `render.yaml` 和 `.github/workflows/pages.yml` 不会互相影响，可以只上其中一个，也可以两个都上（Pages 当永不休眠的兜底入口，Render 提供完整后端交互）。

关于「GitHub 需要梯子吗」：

- 你自己电脑上：国内直连 `github.com` 与 `git push` 通常可用但偶有波动；本机已配置 Watt Toolkit 对 GitHub 域名的本地加速，`git` 推送拉取实测正常。
- 部署后的访客：`github.com` 操作（注册 Render 时用 GitHub 登录授权、查看 Actions 日志）在个别网络下需要加速或代理；`*.onrender.com` 线上站点本身一般无需梯子；`*.github.io` 静态页在国内不同运营商下体验差异较大。

## 2. 为公网部署做的代码适配（已在本地完成）

原代码默认只监听 `127.0.0.1`，且公网暴露时会遇到三道拦截：

1. 只认 `HOSO_PORT`，而 Render 云平台通过标准环境变量 `PORT` 注入监听端口。
2. Host 头白名单 `allowedHosts` 在非回环模式下只有 `<监听地址>:<端口>`。Render 反向代理转发进来的请求 Host 是 `xxx.onrender.com`，不带 `:0.0.0.0:10000`，会被 Host 校验直接返回 403。
3. 非回环监听必须设置 `HOSO_ADMIN_TOKEN`，否则进程按设计以退出码 2 拒绝启动。

对应改动如下：

- `server/config.js`：
  - 端口优先级扩展为：命令行 `--port` > `HOSO_PORT` > 平台注入的 `PORT` > `config.json` > 默认 `8787`。
  - 新增可选环境变量 `HOSO_ALLOWED_HOSTS`（逗号分隔的额外 Host 白名单，支持 `example.com` 或 `example.com:8443`）。
  - 新增识别 `RENDER_EXTERNAL_HOSTNAME`（Render 运行环境自动注入，值为服务外部域名如 `xxx.onrender.com`）：自动把该域名、`<域名>:<PORT>`、`localhost:<PORT>`、`127.0.0.1:<PORT>` 加入 `allowedHosts`。这样外部浏览器访问和 Render 内部健康检查（Host 可能是外部域名或 localhost）都能通过白名单。
- 公网安全机制无需额外开发，原项目已内置并本次复测通过：
  - `HOSO_HOST=0.0.0.0` 时必须提供非空 `HOSO_ADMIN_TOKEN`。
  - 普通浏览页面、`/api/schedule`、`/api/health` 不需要令牌。
  - 手动刷新接口 `POST /api/refresh` 校验 `Authorization: Bearer <HOSO_ADMIN_TOKEN>`。前端「更新数据」弹窗收到 401 时会自动弹出「管理口令」输入框，口令只用于当次请求、不保存到浏览器。
  - POST 请求已有同源 Origin / `Sec-Fetch-Site` 校验，在 Render 域名下以同源方式提交可直接通过（本地已实测返回 200）。
- 新增文件：
  - `render.yaml`：Render Blueprint 配置，定义免费 Web 服务（`plan: free`）、构建命令、启动命令、健康检查路径和环境变量（`HOSO_ADMIN_TOKEN` 使用 `generateValue: true` 自动生成随机令牌）。
  - `.github/workflows/pages.yml`：GitHub Pages 自动构建部署工作流（推送代码触发、每天 UTC 20:17 即北京时间 04:17 定时触发、支持手动 `workflow_dispatch` 触发）。
- 测试与文档：
  - `server/__tests__/config.test.js` 新增 PORT 回退与外部域名白名单用例。
  - `.gitignore` 忽略验证用的数据与产物目录（`hoso-data/`、`.pages-data/`、`_site/`）。
  - `README.md` 同步环境变量说明。

## 3. 方案 A：部署到 Render 免费服务器

### 3.0 上线前把代码推上 GitHub

当前所有改动（含 `render.yaml`、Pages 工作流和本指南）还在本地未提交状态，当前分支为 `2026-12-24-season-catalog-search`，而 GitHub 仓库默认分支是 `main`（`render.yaml` 未指定 `branch` 时默认读取默认分支 `main`）。

提交前请注意核对 `git status` 与 `git diff`：工作区中还存在 `server/refresh.js` 与 `server/__tests__/refresh.test.js` 的修改（作用是补齐 `/api/schedule` 返回体中的 `catalog` 字段，避免线上接口丢失当季目录数据），属于公网版本需要的正确修复，建议一并提交。

确认后执行（示例）：

```bash
git add server/config.js server/__tests__/config.test.js README.md .gitignore render.yaml .github/workflows/pages.yml docs/free-deployment.md server/refresh.js server/__tests__/refresh.test.js
git commit -m "feat: 支持 Render 与 GitHub Pages 免费部署适配"
git push origin 2026-12-24-season-catalog-search

# 若要让 main 作为部署分支（推荐）：快进合并并推送 main
git checkout main
git merge --ff-only 2026-12-24-season-catalog-search
git push origin main
git checkout 2026-12-24-season-catalog-search
```

如果不想合并到 `main`，也可以在 `render.yaml` 的 `services[0]` 下加一行 `branch: 2026-12-24-season-catalog-search` 后直接推送该分支再部署。

### 3.1 方式一：Blueprint 一键部署（推荐，配置已写好）

1. 打开浏览器访问 Blueprint 一键部署地址（如提示登录，选 **Sign in with GitHub** 用 `VictorThirty` 授权登录）：

   ```text
   https://render.com/deploy?repo=https://github.com/VictorThirty/hoso-timetable
   ```

2. 页面会读取仓库根目录的 `render.yaml`，预填以下配置（核对即可，一般无需改动）：
   - Service Name：`hoso-timetable`
   - Plan：`Free`（必须是 Free）
   - Build Command：`npm ci --include=dev && HOSO_DATA_DIR=hoso-data npm run refresh && npm run build`
   - Start Command：`node server/index.js --host 0.0.0.0`
   - Health Check Path：`/api/health`
   - 环境变量：`HOSO_HOST=0.0.0.0`、`HOSO_DATA_DIR=hoso-data`、`HOSO_ADMIN_TOKEN`（自动生成随机值）、`NODE_VERSION=22.16.0`（`PORT` 由 Render 平台自动注入，无需手动添加）
3. 点击页面底部的 **Deploy Blueprint / Apply** 按钮。首次构建加部署大约 3 到 6 分钟。
4. 构建完成后，服务详情页顶部会显示公网地址，默认形如 `https://hoso-timetable.onrender.com`（若该名字已被占用，Render 会自动加后缀，以页面实际显示的 URL 为准）。

### 3.2 方式二：不用 render.yaml，在控制台手动新建

在 Render 控制台点 **New > Web Service**，连接 GitHub 仓库 `VictorThirty/hoso-timetable`，按下面表格填写：

| 配置项 | 填写值 |
| --- | --- |
| Language / Runtime | Node |
| Branch | `main`（或你要部署的分支） |
| Plan | Free |
| Build Command | `npm ci --include=dev && HOSO_DATA_DIR=hoso-data npm run refresh && npm run build` |
| Start Command | `node server/index.js --host 0.0.0.0` |
| Health Check Path | `/api/health` |

Environment Variables 添加：

| Key | Value |
| --- | --- |
| `HOSO_HOST` | `0.0.0.0` |
| `HOSO_DATA_DIR` | `hoso-data` |
| `HOSO_ADMIN_TOKEN` | 自己生成的一串足够长的随机字符串（如 32 位随机十六进制） |

`PORT` 不需要手动设置（Render 会自动注入，服务已支持回退读取）。

### 3.3 部署后验证与使用说明

把下面的 `<你的域名>` 换成 Render 页面给的实际域名：

```bash
# 1. 健康检查：应返回 200，且 app 为 hoso-timetable
curl -s https://<你的域名>/api/health

# 2. 排期数据：应返回 200，包含本周 items 与当季 catalog
curl -s https://<你的域名>/api/schedule | head -c 300
```

浏览器打开 `https://<你的域名>` 即可访问。日常维护要点：

- **休眠与唤醒**：免费档 15 分钟没有外部 HTTP 请求就会休眠。网站页面展示、定时自动刷新都在唤醒后运行。每天 04:00 的服务端定时器只在进程唤醒期间触发；若 04:00 恰好处于休眠期，唤醒后的「启动补刷」逻辑会自动检查数据新鲜度并补刷（本地冷启动无缓存场景已实测约 26.4 秒拉取完成）。睡眠后第一次打开页面稍等几十秒即可。
- **手动刷新口令**：在 Render 服务左侧 **Environment** 标签页找到 `HOSO_ADMIN_TOKEN` 的值。网页右上角点「更新数据」提示输入管理口令时，把这个值粘贴进去即可。
- **查看与修改口令**：口令只存在 Render 环境变量里，不要写进代码或 `config.json`。
- **绑定自己的域名**：在 Render **Settings > Custom Domains** 添加域名后，额外在 Environment 里设置 `HOSO_ALLOWED_HOSTS=你的自定义域名`（多个用英文逗号分隔）并保存重启，否则自定义域名的 Host 头会被拦截（403）。
- **构建命令里保留 `npm ci --include=dev`**：前端构建依赖 `vite`、`typescript` 等 `devDependencies`，显式加 `--include=dev` 可避免云平台按 `NODE_ENV=production` 跳过开发依赖导致构建失败。
- **构建时预拉数据**：`buildCommand` 中的 `HOSO_DATA_DIR=hoso-data npm run refresh` 会在镜像里生成首份排期缓存，避免每次部署后第一个访客看到空页面；即使缓存因平台清理丢失，服务启动也会自动补拉。

## 4. 方案 B：部署到 GitHub Pages 免费静态托管

Pages 托管的是离线快照单文件，不跑后端进程。右上角「更新数据」按钮在离线快照模式下不显示是项目原本的设计，数据更新交给 GitHub Actions 定时重建页面完成。

### 4.1 推送工作流文件

按第 3.0 节把包含 `.github/workflows/pages.yml` 的代码推送到 `main` 分支。

### 4.2 把 Pages 来源设置为 GitHub Actions（二选一）

**网页操作：**

1. 打开 `https://github.com/VictorThirty/hoso-timetable/settings/pages`。
2. 在 **Build and deployment** 区域的 **Source** 下拉框选择 **GitHub Actions**（不要选 Deploy from a branch）。
3. 保存设置。

**或用 GitHub API 设置（需要个人访问令牌）：**

```bash
curl -X POST -H "Authorization: Bearer <你的GitHubToken>" \
  -H "Accept: application/vnd.github+json" \
  https://api.github.com/repos/VictorThirty/hoso-timetable/pages \
  -d '{"build_type":"workflow"}'
```

### 4.3 触发首次构建并获取网址

1. 打开仓库的 **Actions** 标签页，左侧选择工作流 **Deploy standalone timetable to Pages**。
2. 点右侧 **Run workflow**（分支选 `main`），手动跑一次首次发布。正常约 1 到 2 分钟完成。
3. 也可以在命令行用 API 触发：

   ```bash
   curl -X POST -H "Authorization: Bearer <你的GitHubToken>" \
     -H "Accept: application/vnd.github+json" \
     https://api.github.com/repos/VictorThirty/hoso-timetable/actions/workflows/pages.yml/dispatches \
     -d '{"ref":"main"}'
   ```

4. 部署成功后访问地址为（Pages 域名规则是 `<GitHub用户名全小写>.github.io`，项目页需带仓库名子路径）：

   ```text
   https://victorthirty.github.io/hoso-timetable/
   ```

   最准确的访问 URL 也可在仓库 **Settings > Pages** 页面顶部直接查看。

### 4.4 Pages 日常维护与限制

- **定时更新**：`.github/workflows/pages.yml` 默认在 UTC 20:17（北京时间次日 04:17）执行，每次从 AniList 和 bangumi-data 拉最新排期、重新构建快照并发布。想改频率就改文件里的 `cron`（Actions cron 用 UTC 时区）。
- **GitHub Actions 定时任务休眠规则**：GitHub 官方规定，公开仓库若连续 60 天没有任何活动，定时触发的 workflow 会被自动暂停。若发现每天快照不再更新，到 Actions 页面对该工作流重新启用或手动点一次 Run workflow 即可恢复。
- **手动立刻刷新数据**：Actions 页面手动 Run workflow 一次，约 1 至 2 分钟后网页快照即更新。
- **Pages 本身没有服务端**：离线快照不显示「更新数据」按钮，跨源调用 `/api/refresh` 也会被后端拒绝。在本机浏览器中打开 Pages 时，页面会优先尝试连接本机 `http://127.0.0.1:8787`（服务端已带齐 CORS 与 `Access-Control-Allow-Private-Network: true`）。注意本机 Edge 实测的 **Local Network Access（本地网络访问）权限**默认拦截公网 `https` 源访问回环地址，首次打开 Pages 时需在地址栏左侧网站设置/权限中把「本地网络访问」设为「允许」（本地 `file://` HTML、`8787`、`5173` 不需要此授权）。连上后，排期读取本机 SQLite 最新数据，追番与本机 `8787`、dev `5173`、本地 HTML 共享同一份并实时同步；未授权或后端没开时自动回退到内嵌/缓存排期，追番改动暂存 localStorage 队列，等权限允许且服务恢复后自动合并。换手机或其它电脑访问 Pages 时，它访问的是那台设备自己的 `127.0.0.1`，不会写入部署者电脑或 Render 的库。Pages 工作流的 `npm run refresh` 与 `build:standalone` 在 runner 中只通过 `HOSO_DATA_DIR=.pages-data` 读写该目录下的 `hoso.sqlite`，不依赖旧 `schedule.json`。
- **单文件体积**：当前快照 HTML 约 7.33 MB（主要是内嵌字体和快照 JSON），GitHub Pages 完全支持，但首次打开加载几秒属于正常现象。

## 5. 本次本地可行性验证记录（2026-12-24 实测）

验证时未推送代码、未创建任何云端资源，未触碰本机 8787 端口正在运行的常驻服务（它直接引用本仓库代码，所以验证刻意使用独立数据目录、`dist.next` 构建输出和临时目录副本，未执行会清空 `dist/` 的 `npm run build`）。

| 验证项 | 方法 | 实测结果 |
| --- | --- | --- |
| 配置单测 | `node --test server/__tests__/config.test.js` | 7 个用例全部通过（含新增 PORT 回退、域名白名单用例） |
| 全部离线测试 | `npm test` | 共 195 项：194 通过、1 项按预期跳过（本机已装真实服务的状态检查）、0 失败（含文档契约测试） |
| YAML 语法校验 | 用 PyYAML 解析 `render.yaml` 与 `.github/workflows/pages.yml` | 两者均解析成功，关键字段（`plan: free`、任务依赖等）符合预期 |
| 上游数据源连通 | 直连 AniList GraphQL 接口 | 正常返回 JSON（无需代理） |
| Pages 步骤 1：真实刷新 | `PORT=18799 HOSO_DATA_DIR=.pages-data npm run refresh` | 从 AniList 拉取成功，写入全新缓存目录：本周 92 条，耗时 19.5 秒；同时验证了 `PORT` 环境变量在 CLI 链路生效 |
| Pages 步骤 2：离线打包 | `HOSO_DATA_DIR=.pages-data npm run build:standalone` | 类型检查与 Vite 构建通过，产出 `番剧时间表.html`（7.33 MB，内嵌 92 条本周条目） |
| Pages 步骤 3：产物组装 | 逐行执行工作流中的 `mkdir -p _site && cp ... && touch _site/.nojekyll` | 生成 `_site/index.html` 与 `_site/.nojekyll` |
| Render 生产模式冷启动 | 在隔离临时目录复制 `server/`、`shared/`、`dist.next`，设 `PORT=18787`、`HOSO_HOST=0.0.0.0`、`HOSO_ADMIN_TOKEN`、`RENDER_EXTERNAL_HOSTNAME=hoso-timetable-demo.onrender.com`、空的 `HOSO_DATA_DIR` 启动 `node server/index.js` | 433 毫秒开始监听（`PORT` 回退生效）；初始缓存为 `missing` 时 `/api/health` 仍立即返回 200（Render 健康检查不会被启动拉数卡住） |
| Render 冷启动自动补数据 | 启动后持续轮询 `/api/schedule` | 服务端启动调度器自动补刷，26.4 秒后即可返回 200，含 92 条本周排期和 121 条当季目录（`catalog` 字段完整返回） |
| 外部域名与 Host 白名单 | 分别用不同 Host 头请求 `/api/health` | `Host: hoso-timetable-demo.onrender.com` 返回 200；`localhost:18787` 返回 200；伪造的 `evil.example.com` 返回 403 |
| 手动刷新鉴权与同源校验 | 外部域名 Host 加同源 Origin 调用 `POST /api/refresh` | 不带 Bearer 令牌返回 401；带正确 `Authorization: Bearer <token>` 返回 200 并刷新成功 |
| 前端页面与交互（Render 版） | 用 Playwright 驱动本机 Edge 浏览器访问 `http://127.0.0.1:18787/` | 正常渲染页面和排期行；搜索「女友」结果正确过滤为 2 条；页面 JS 异常数为 0 |
| 前端页面与交互（Pages 版） | 用本地静态服务器把 `_site` 挂在子路径 `http://127.0.0.1:18788/hoso-timetable/`（模拟 Pages 项目子路径）并用 Edge 打开 | `html[data-standalone]` 为 `true`（离线快照模式）；排期正常渲染；搜索过滤结果与后端版一致；点击「追番」成功写入 `localStorage['hoso-follows']`；页面 JS 异常数为 0 |

## 6. 常见问题速查

| 现象 | 原因 | 处理方法 |
| --- | --- | --- |
| 部署成功但访问返回 403，日志提示 Host 不允许 | 用了自定义域名或反向代理域名，但域名不在 Host 白名单 | Render 默认的 `xxx.onrender.com` 已由 `RENDER_EXTERNAL_HOSTNAME` 自动放行；自定义域名需在环境变量 `HOSO_ALLOWED_HOSTS` 中补上 |
| 启动即退出，退出码 2，报错提到 `HOSO_ADMIN_TOKEN` | 监听了非回环地址（如 `0.0.0.0`）却没设令牌 | 在 Render 环境变量中设置 `HOSO_ADMIN_TOKEN`（Blueprint 已配置自动生成） |
| 点击「更新数据」提示口令错误（401） | 输入的管理口令与服务端 `HOSO_ADMIN_TOKEN` 不一致 | 到 Render 控制台 Environment 页复制准确的 `HOSO_ADMIN_TOKEN` 值 |
| Render 构建阶段报找不到 `vite` 或 `tsc` | 构建时跳过了 `devDependencies` | 确认 `buildCommand` 使用的是 `npm ci --include=dev` 开头 |
| 本地想复现构建测试时误跑了 `npm run build`，导致本机 8787 常驻服务前端资源被清空或异常 | 本机常驻服务直接引用仓库目录下的 `server/index.js` 和 `dist/` | 先恢复完整构建产物：确认本地代码无误后在仓库根目录执行 `npm run build`，然后运行 `npm run service:stop` 和 `npm run service:start` 重启常驻服务。仅做云端可行性验证时请用 `npm run build:next` 与隔离目录 |
| GitHub Pages 首次访问 404 | Pages Source 未设为 GitHub Actions，或部署还没完成 | 检查 Settings > Pages 的 Source 为 GitHub Actions，并在 Actions 页手动运行一次部署工作流 |
| GitHub Pages 打开后搜索不到本季已完结作品 | 页面是旧版构建，未包含当季目录功能或旧缓存没有 `catalog` | 重新运行一次 Pages 工作流（新工作流会先执行 `npm run refresh` 拉取含 `catalog` 的新缓存再打包） |
