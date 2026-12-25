# 部署说明 · us-construction-list-site

Cloudflare Pages 项目，使用 **Advanced Mode**（根目录 `_worker.js` 接管全部请求，静态资源由 `env.ASSETS.fetch()` 回退）。前端是纯静态页面，密钥只存在于 Worker 的 `env` 中。

**页面结构**：首页 `index.html` 是简化版单页（填口令 → 点「开始运行」→ 生成台账 → 下载 28 列 CSV / 筛查摘要），逻辑在 `assets/simple.js`，样式 `assets/simple.css`。原来的 7 视图「交付文件浏览器」完整保留在 `full.html`（点首页右上角「完整版说明」进入），继续用 `assets/{bundle,app,screen}.js` + `style.css`。

## 一、部署方式

| 方式 | 命令 / 操作 | 备注 |
|---|---|---|
| **Git 集成（推荐）** | GitHub 仓库 → Pages「Import an existing Git repository」 | Advanced Mode 官方推荐；push 自动部署、可回滚、有 preview 环境 |
| Dashboard 拖拽上传 | Workers & Pages → Create → Drag and drop your files → 上传本 zip | 也支持 `_worker.js`；不支持 `/functions` 目录 |
| Wrangler | `npx wrangler pages deploy <解压目录>` | Wrangler 接收**文件夹**，不接收 zip |

拖拽上传限制：1,000 文件 / 25 MiB。本包 14 个文件、约 68 KB，远低于限制。

### Git 集成的关键设置（推荐路径）

把 14 个文件提交到仓库根目录（私有仓库即可，Cloudflare 支持 public / private），然后在 **Set up builds and deployments** 里这样填：

| 配置项 | 值 | 为什么 |
|---|---|---|
| Production branch | `main` | 必须先 push 过至少一个分支才能选 |
| Framework preset | None（不选框架） | 本包是预构建产物，无框架 |
| **Build command** | **`exit 0`** | **不能留空**。Cloudflare 官方明确：无构建步骤时用 `exit 0` 才能启用 Pages Functions（含 advanced mode `_worker.js`）。留空可能导致 `/api/*` 全部 404 |
| Build output directory | 留空（默认仓库根）或 `/` | 内容就在仓库根；`_worker.js` 必须在输出目录根才会生效 |
| Root directory (advanced) | 留空 | 非 monorepo，仓库根即站点根 |

**单向选择，不可反悔**：Direct Upload 项目**不能**切换成 Git 集成，Git 集成项目也**不能**切回 Direct Upload。若已用 zip 建过项目，需新建一个 Pages 项目（旧项目可删除）。Git 集成项目若不想每次 push 都触发部署，可在 Settings 里关闭 automatic deployments，之后仍可用 Wrangler 直接部署。

**密钥不要放进 GitHub 仓库**：所有 Secrets、变量与 `AI` / `SCREEN_KV` bindings 仍在 Cloudflare 项目的 Settings 里配置（见第二节）。Git 集成的好处是配置改完后，push 一次或在 Deployments 里点 **Retry deployment** 就能让新配置生效，不必重新上传 zip。

**Advanced Mode 注意**：`/functions` 目录会被完全忽略；`_worker.js` 必须是 Module Worker 语法（`export default { fetch }`）；`_headers` 中定义的头**不会应用到 Pages Functions 生成的响应**，因此 `/api/*` 的安全头已由 `_worker.js` 内的 `json()` / `withSecurityHeaders()` 显式附加，`_headers` 只保留给静态资源与缓存策略。

## 二、必需配置

在 **Workers & Pages → 项目 → Settings → Variables and Secrets**（旧界面叫 Environment variables）中配置，Production 与 Preview 环境分别设置。环境变量/Secret 变更**在下一次部署才生效**：Git 集成下 push 一次或点 Retry deployment 即可；拖拽上传项目需重新上传一次 zip。

| 名称 | 类型 | 必需 | 说明 |
|---|---|---|---|
| `SCREEN_TOKEN` | Secret | ✅ | 调用 `/api/screen` 的访问口令，请求头 `x-screen-token`。前端只把它存在 sessionStorage，不下发明文到页面 |
| `SEARCH_PROVIDER` | 变量 | ✅ | `brave` / `tavily` / `serper` 三选一（小写） |
| `SEARCH_API_KEY` | Secret | ✅ | 对应搜索服务的 API Key。**不配置将直接拒绝产出** |
| `AI_API_KEY` | Secret | 二选一 | OpenAI 兼容接口密钥 |
| `AI_BASE_URL` | 变量 | 二选一 | 如 `https://api.openai.com/v1`；也接受已带 `/chat/completions` 的完整地址 |
| `AI_MODEL` | 变量 | 二选一 | 模型名，默认 `gpt-4o-mini`；Workers AI 时默认 `@cf/meta/llama-3.3-70b-instruct-fp8-fast` |

LLM 二选一：要么 `AI_API_KEY` + `AI_BASE_URL`（+ 可选 `AI_MODEL`），要么绑定 Workers AI（见下）。**搜索接口现在是硬必需**：没有检索证据就不会调用模型，避免模型凭记忆编造「事实 1–5」的 URL。

### Bindings（不是环境变量）

在 **Settings → Functions** 里绑定，绑定名必须完全一致：

| 绑定名 | 类型 | 说明 |
|---|---|---|
| `AI` | Workers AI | 不使用外部 LLM 时绑定此项 |
| `SCREEN_KV` | KV namespace | 可选，启用每日调用限流 |

### 可选变量

| 名称 | 默认 | 说明 |
|---|---|---|
| `AI_MAX_ROWS` | `40` | 每批最多输出行数（1–100） |
| `SCREEN_DAILY_LIMIT` | `60` | 每日 `/api/screen` 调用上限，仅在绑定 `SCREEN_KV` 时生效；按 **UTC 日界**计算 |

## 三、上线自检

1. 打开 `https://<项目>.pages.dev/api/health`，应返回 JSON 且 `ready: true`。
   - `tokenConfigured` / `llm` / `search` 任一为 false 时，首页顶部状态条会列出缺哪些配置。
   - 该端点不返回任何密钥值。
2. 首页顶部状态条应显示「后端就绪」。
3. 填入 `SCREEN_TOKEN`，选择 P0 / P1 / P2 批次，点「开始运行」；跑完在第 3 区下载 CSV 与摘要。

### 常见错误码

| HTTP | 含义 |
|---|---|
| 401 | `x-screen-token` 不正确 |
| 400 | `batch` 不是 P0/P1/P2，或不在所选行业范围内；请求体不是 JSON |
| 429 | 当日调用达上限（需绑定 `SCREEN_KV`） |
| 502 | LLM 未返回可解析 JSON；或本批所有检索词都无结果 |
| 503 | 缺 `SCREEN_TOKEN`；或缺 `SEARCH_PROVIDER` + `SEARCH_API_KEY` |

## 四、接口行为

- `GET /api/health` — 配置自检，无鉴权（仅返回配置状态，不含密钥）。
- `POST /api/screen` — 执行一个行业批次。body：`batch`、`tiers`、`cutoff`、`timezone`、`states`、`extraTerms`、`maxRows`。
- 其余路径转发给静态资源。

**证据约束**：每批先执行全部检索词（4 个基础词 + 最多 4 个补充词 + 1 个州词，最多 9 组），只有出现在本批检索结果中的 URL 才允许写入「事实 1–5」；不匹配的事实 URL 会被清除，无剩余证据的行直接丢弃。`coverage.queries` 与 `coverage.sources` 如实反映实际执行结果。产出仍是**候选线索**，须按 `data/SKILL.md` 第 4/9 节人工复核。

## 五、已知限制

- `SCREEN_KV` 限流用 `get` → `put` 非原子递增，KV 最终一致下并发可小幅超出上限；需要强一致请改用 Durable Objects。
- 每日上限按 UTC 日界重置，对应北京时间早上 8:00。
- `/api/health` 无鉴权，会暴露模型类型、模型名与搜索供应商等后端画像（不含密钥）。
- 台账数据仅存浏览器 sessionStorage，关闭标签页即丢失；请及时用「导出 28 列 CSV」和「导出筛查摘要」保存。
