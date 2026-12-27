# 美国全量筛查：OpenAI 联网报表

选择报表资料截止日期、时间与时区，编辑 Skill 说明，点击“确认生成报表”。程序使用 OpenAI Responses API 的内置 web_search，生成可在网页查看和下载的 28 列台账，不需要单独配置其他搜索服务。

## 已实现

- 日期、时间和时区选择；一键使用当前时间。资料截止时间与实际资料整理日期分别记录。
- 可直接编辑 Skill、保存到此浏览器、恢复默认说明。每轮冻结本次说明，续跑和归档使用同一版本。
- 网页呈现完整 28 列与全部记录，支持全文搜索、行业/状态筛选。筛选不改变完整下载内容。
- 下载 Excel、CSV、摘要、ZIP。Excel 附“运行说明”工作表，记录截止时间、实际运行时间和本次 Skill；ZIP 中的 SKILL.md 也是本次版本。
- OpenAI 后台任务、状态查询、会话恢复与取消。成功批次不会重复追加。
- 云端任务记录、跨设备查看及下载，按报表日期删除并可在七天内撤销；默认打开最近已生成的报表。确认按钮旁始终显示“停止生成”。详见 [CLOUD-TASKS.md](CLOUD-TASKS.md)。
- 默认并行检索两个行业，可选 1–3 个；自适应轮询、查询退避重试、稳定去重顺序和分行业耗时日志。
- 表格与摘要按数据变化更新，缓存全文搜索索引；静态资源边缘直出，带内容指纹的文件安全长期缓存。
- 来源链接仅接受 OpenAI 网页工具的来源元数据或引用；不把普通模型文字中的 URL 当作检索证据。

## 配置

Cloudflare 服务端 Secrets：
- `OPENAI_API_KEY`：你的 OpenAI API Key。
- `SCREEN_TOKEN`：自行设置的网页访问口令，用户在首页输入。

可选 Variable：
- `OPENAI_MODEL`：默认 `gpt-6.3-astra`；需账户有权访问，并支持 Responses、web_search、后台任务和结构化输出。
- 行数、工具调用数和输出预算见 [DEPLOY.md](DEPLOY.md)。

不要在网页或 Skill 编辑框中填写 OpenAI API Key。首页输入的是 SCREEN_TOKEN。OpenAI API 和搜索工具单独计费，不使用 ChatGPT 会员额度。

## 开发与部署

Node.js 22 或更新版本，无第三方运行依赖：

```sh
npm test
npm run build
```

现有线上服务为 Cloudflare **Workers**，名称 `usa-construction-list`，由 GitHub `main` 自动部署。仓库包含 `wrangler.jsonc`：根目录 `_worker.js` 处理请求，构建后的 `dist` 通过 `ASSETS` 绑定提供网页。部署命令为 `npx wrangler deploy`，它会先执行 `npm run build`。详情见 DEPLOY.md。

本地调试：将 .dev.vars.example 复制为 .dev.vars 并填写自己的值，使用 `npx wrangler dev`。不要提交 .dev.vars。直接双击正式 index.html 不能调用 Worker；另附历史数据离线预览供查看界面。

## 使用边界

“确认生成”按新截点重新检索，不是只改 Excel 的文件名，也不是直接改写用户硬盘上的旧工作簿。重新生成会替换当前页面结果，请先下载需要保留的版本。

Skill 草稿保存在当前浏览器；它不自动修改服务器默认 SKILL.md，也不影响其他用户。若要更改全站默认说明，编辑 data/SKILL.md 后重新构建部署。

历史截止日期会进入检索指令，但来源日期与事实支持关系仍需复核；不能把联网搜索成功等同于已穷尽全美项目。停止会请求取消已取得编号的 OpenAI 任务；刚提交、网络异常或已经完成时，不能保证取消和停止计费。

部署后通过 `/api/health` 核对版本和必要配置；真实 API 需填入有效密钥后进行小批验收。

运行失败时，表格上方会直接显示具体错误，并提供“复制错误信息”。接口配置已填写只表示环境变量存在；程序会分别报告 API Key、模型访问权限、余额/限流、请求参数和后台任务失败，并遮蔽密钥。刷新页面会恢复上次失败原因，不会因此重新调用模型。
