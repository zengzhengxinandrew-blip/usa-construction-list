# OpenAI 版部署与使用

## 当前项目：Cloudflare Workers

已存在的 `usa-construction-list` 是 **Workers** 服务，关联本 GitHub 仓库的 `main`，不是 Pages。使用仓库中的 `wrangler.jsonc` 部署：

- 构建命令：`npm run build`（Wrangler 部署前也会自动执行）。
- 部署命令：`npx wrangler deploy`。
- Worker 入口：根目录 `_worker.js`。
- 网页资源：`dist/`，绑定名 `ASSETS`；只有 `/api/*` 优先进入 Worker，静态文件由边缘资源服务直接响应。
- `keep_vars: true` 保留控制台设置的普通环境变量；已有 Secret 不会被发布代码覆盖。
- `/api/health` 中的 `version` 用于确认线上是否更新。

本版还包含 SQLite Durable Object 云端任务记录；绑定和迁移由 Wrangler 配置随 Worker 发布。详见 [CLOUD-TASKS.md](CLOUD-TASKS.md)。下面的 Pages 内容仅是旧版静态功能的参考，不能用于本版完整云端任务功能。

## 1. 最少配置

在 Cloudflare 对应 Worker 的 Settings → Variables and Secrets 中添加：

| 名称 | 类型 | 填什么 |
|---|---|---|
| OPENAI_API_KEY | Secret | 你的 OpenAI 项目 API Key |
| SCREEN_TOKEN | Secret | 自行设置的网页访问口令；首页输入这个值 |
| OPENAI_MODEL | Variable，可选 | 默认 gpt-6.3-astra；可改为账户可用、支持下述功能的模型 |

模型必须同时支持 **Responses API、web_search、background、结构化 JSON 输出**。本版仅调用官方 https://api.openai.com/v1/responses。无需 SEARCH_PROVIDER、SEARCH_API_KEY、AI_BASE_URL 或 Workers AI binding；旧的第三方搜索配置不再参与执行。

OPENAI_API_KEY 不放进源码、网页或 Skill；后端通过 Authorization 请求头调用 OpenAI。SCREEN_TOKEN 是应用口令，不是 OpenAI Key 或 ChatGPT 登录密码。配置变更后重新部署。

/api/health 的 ready 只检查配置存在，不会收费验证密钥、账户余额、模型权限和额度。真实运行前需要小批验收。

## 2. 构建发布

Node.js 22 或更新版本，无第三方运行依赖：

```sh
npm test
npm run build
```

Cloudflare Pages Git 集成设置：

| 项目 | 值 |
|---|---|
| Framework preset | None |
| Production branch | main |
| Build command | npm run build |
| Build output directory | dist |
| Root directory | 仓库根 |

构建脚本只发布静态页面、资源、Skill 与 Worker，测试、开发脚本和本地密钥文件不发布。_worker.js 位于 dist 根目录，所有 /api/* 由它处理，静态资源通过 env.ASSETS.fetch 转发。

若使用提供的部署包.zip，先解压，再通过 Wrangler 部署解压目录。打开 file:// 或使用纯静态 GitHub Pages 无法执行正式 API。

## 3. 用户操作

1. 访问部署后的 HTTPS 首页，输入 SCREEN_TOKEN。
2. 选择资料截止日期、时间和时区，或点击“使用当前时间”。可选本机时区、北京时间、UTC。不存在的日历日期、夏令时跳过的本机时间和未来截点会被拒绝。
3. 打开“编辑 Skill 说明”，修改筛查口径。可保存草稿到此浏览器，也可恢复默认。即使没有点保存，本轮仍使用编辑框中的当前说明。
4. 在更多设置中选行业、州、最多行数和补充检索词。默认同时检索两个行业；接口限额较低时选一个，有充足限额时可选三个。续跑也可调低并行数，原日期和 Skill 保持冻结。
5. 点击“确认生成报表”，本轮冻结截止时间和 Skill，按行业执行后台任务。
6. 在网页查看完整台账，完成后下载 Excel、CSV 或 ZIP。
7. 如页面关闭，重新打开同一标签页会话后可继续未完成批次；程序先查询保存的原任务编号，不会因为轮询而新建模型任务。
8. 输入同一访问口令后可跨设备读取云端任务记录，默认显示最近已有生成结果的报表并支持下载。可按报表日期筛选、删除和撤销删除。

当前版本每次确认从空结果重新检索；没有实现把新记录自动合并到硬盘旧 Excel 的增量更新。日期指研究资料的截止点，不是预约定时运行。

## 4. 时间与 Skill 如何进入文件

- 文件名：美国全量筛查_YYYYMMDD_HHMM.xlsx，使用用户选择的报表日期和分钟；部分结果另加标记。
- 主工作表“美国全量筛查”：固定 28 列，与网页和 CSV 共用数据。
- 第二工作表“运行说明”：资料截止时间（含 UTC 偏移）、报表日期/时间、实际运行开始/结束、完成状态、本次 Skill。
- 资料整理日：由服务端记录实际处理日期（UTC），不伪装成用户选择的历史日期。
- ZIP：CSV、Excel、摘要、SKILL.md、覆盖日志.json、说明.txt。SKILL.md 是本轮实际发送给 OpenAI 的版本，不随之后编辑框修改而变化。
- 默认 Skill 来源：data/SKILL.md；本地草稿不会写回这个文件。

修改 Skill 不能改变固定 28 列和来源约束；若需要更改全站结构，还要修改程序。编辑器上限 30000 字符。

## 5. OpenAI 调用方式与预算

每个行业通过 Responses API 创建后台任务，设置 web_search、来源元数据、严格 28 列 JSON Schema；OpenAI 执行搜索、打开页面及整理。程序使用工具来源和引用检查 URL，不把模型单独写出的地址当成已检索证据。

客户端以短请求查询同一个 responseId。后台任务与日期、范围、Skill 的指纹绑定；参数变更不能冒用旧任务。正在运行时这些设置锁定。点击停止会验证任务归属并请求 OpenAI 取消；无法确认取消时保留编号，供后续查询。

独立行业采用有上限的并行队列。单个行业的数据错误不会阻断其他行业；应用鉴权、权限或限流错误会暂停后续排队行业。查询已有任务发生短暂网络、429 或 5xx 错误时最多退避重试三次；不会自动重试初次创建。轮询随等待时间从 2.5 秒逐步延长到最多 10 秒，同一编号不重复保存整份报表。每个行业日志记录实际耗时。存在待取回的任务时，清空与重新生成会提示先取回或停止，防止遗忘正在收费的任务。

构建会清理本项目 dist，生成带内容指纹的 JS/CSS；这些文件长期缓存，HTML 与兼容旧资源路径重新校验。发布后新页面会引用新资源，不再靠手动清浏览器缓存来更新脚本。

可选服务端配置：

| 名称 | 默认 | 含义 |
|---|---|---|
| AI_MAX_ROWS | 100 | 每个行业最大记录数；首页默认 40 |
| OPENAI_MAX_TOOL_CALLS | 12 | 每个行业的内置工具调用次数上限，范围 1–50 |
| OPENAI_MAX_OUTPUT_TOKENS | 24000 | 每个行业输出 token 上限，范围 2000–100000，仍受模型限制 |
| SCREEN_KV | 不绑定 | 可选 KV 计数，按 UTC 日统计新建任务 |
| SCREEN_DAILY_LIMIT | 60 | 绑定 KV 时每日新建行业任务上限；查询旧任务不计数 |

输出 incomplete 时，程序会明确提示失败；可减少行数、提高允许的输出预算或调整模型后重新生成，不能把截断结果当作完整报表。提高上限可能增加费用。KV get/put 计数非原子，不能作为强一致的费用封顶。

API 调用与网页搜索按 OpenAI 规则计费，和 ChatGPT 会员分开。后台模式会在 OpenAI 保存任务以供查询；需确认账户及数据政策允许这种模式。关闭浏览器不会自动取消后台任务。

## 6. 接口

- GET /api/health：只检查配置存在性，不返回密钥。
- POST /api/screen：请求头 x-screen-token；body 包含 batch、tiers、states、extraTerms、maxRows、cutoff、skillInstructions。
- 新任务：返回 202、pending:true、responseId 时，继续以同一配置和 responseId 查询。
- 查询任务：同一 endpoint，body 加 responseId；完成后返回 rows、coverage、实际工具动作、来源和 token 使用信息。
- 取消任务：同一配置加 responseId、action:"cancel"。
- 400 参数错误；401 应用访问口令错误；403 任务与配置不匹配；429 日配额或 OpenAI 限流；502 上游调用/输出错误；503 必要配置缺失。

OpenAI 单次 HTTP 请求 30 秒超时；浏览器本轮单批等待上限 20 分钟。页面刷新或超时之后，只要已保存 responseId，就可以继续查询。初次提交若在取得编号前网络中断，无法保证后台没有创建任务，不会偷偷自动重试创建。

## 7. 发布前验收与限制

先在 Preview 配置真实密钥，选一个行业、小行数与少量补充词，完成一次真实运行。检查来源链接、指定截止点、编辑的 Skill、Excel 两个工作表、ZIP 快照、继续任务与取消。

本地自动检查使用模拟 OpenAI 响应验证请求和处理逻辑；未配置真实密钥前，不宣称真实 API 联调通过。网页搜索的来源日期、主体关系、投资口径、联络身份、独立交叉核验与全美覆盖仍需复核。历史截点进入模型指令，但程序没有独立读取全部来源日期并自动证明历史合规。

官方依据：
- [OpenAI Web search](https://developers.openai.com/api/docs/guides/tools-web-search)
- [Background mode](https://developers.openai.com/api/docs/guides/background)
- [Structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs)
- [API 计费](https://developers.openai.com/api/docs/pricing)
- [ChatGPT 与 API 分别计费](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform)
- [Cloudflare Advanced Mode](https://developers.cloudflare.com/pages/functions/advanced-mode/)
