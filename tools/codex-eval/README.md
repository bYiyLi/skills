# codex-eval

Codex Eval 的独立实验管理 CLI 与本地 Web 观察器。要求 Node.js 24+ 和 npm。本包 0.1.0 为首个公开试用版本，采用 MIT 许可证；第三方组件保留各自许可证，详见 [LICENSE](LICENSE) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 安装

```sh
npm install --global codex-eval@0.1.0
codex-eval --help
```

无需全局安装也可以运行：

```sh
npx -y codex-eval@0.1.0 --help
npx -y codex-eval@0.1.0 web
```

## 本地开发和打包

```sh
cd tools/codex-eval
npm ci
npm test
npm pack
npm install --global ./codex-eval-0.1.0.tgz
```

首次有效 init 会从 npm 获取官方 @openai/codex 的 latest 版本；新版本校验通过才更新当前指针，失败时继续使用已验证版本并返回警告。旧版本目录保留，以免影响已经运行的实验。

## 使用

```sh
codex-eval init baseline --desc "基线实验"
codex-eval list
codex-eval info baseline
codex-eval codex baseline --version
codex-eval codex baseline exec --json --skip-git-repo-check "你的提示词"
codex-eval sessions baseline
codex-eval codex baseline exec resume <session-id> --json "继续"
```

实验根目录默认为用户 HOME 下的 `.codex-eval/`。init、info、list、sessions 和资源查询返回 JSON；codex 透传原生参数、终端流和退出状态。包装器诊断走 stderr。实验目录中的 `workspace.json` 表示初始化完成。实验的 `project/` 是默认工作目录，`.codex/` 是 CODEX_HOME，`.agents/skills/` 是用户级 Skills 目录，项目级指令与 Skills 置于 `project/` 中。原生 Codex 自己管理项目的信任设置；未经信任的项目局部配置可能不会加载。交互运行可显式使用原生 `--no-daemon`。

## Web 工程

当前 Web 已实现统一左侧导航栏：模型认证、共享 MCP、环境变量、真实实验与所属会话。右侧已实现模型认证及共享 MCP 的只读列表和详情、全局环境变量列表；实验环境详情已实现，会话阅读器首版已实现。不设独立设置页面；主题跟随系统，Web 端口由 CLI 参数控制。点击模型认证可查看现有 Provider、认证方式、配置状态与经过遮蔽的连接信息，支持刷新、进入详情和返回。无 Provider 显示“暂无模型认证”。凭据已配置表示识别到非空原生认证字段，空或异常文件不会误报已配置，未知格式保留未知；凭据存在或变量配置不等于远端认证有效；添加、编辑、登录、退出仍不由 Web 执行。共享 MCP 展示实际共享服务、传输方式、认证配置、显式启用状态和经过遮蔽的详情；无服务显示“暂无共享 MCP”。服务按需选用，不会自动注入所有实验。无明确证据的认证方式保持未确认，不测试远端连接、不启动服务。环境变量展示全局变量名称、实际数量和配置状态（已配置、空字符串、仅空白），支持刷新和失败重试，无变量时显示“暂无全局环境变量”。页面不返回变量明文、不修改配置。点击实验名称查看当前模型配置、版本记录、两级配置摘要、AGENTS.md、SKILL.md、MCP 配置一致性及变量继承关系。指令正文仅按需读取 UTF-8 纯文本（上限 256 KiB），可能包含作者写入的敏感内容；不开放任意文件或原始 TOML。版本记录未运行验证，当前配置不代表历史会话实际使用配置。展开实验并点击会话，会话显示名遵循 Codex 原生列表规则：paginated 优先 threads.name，无名称时回退 threads.preview；legacy 优先与首条用户消息不同的 threads.title，再回退 session_index.jsonl 最新 thread_name，最后回退 preview。空预览显示“(no message yet)”。侧栏按可用宽度省略显示，详情与列表使用同一名称；不把 paginated threads.title 当作会话名称；单个损坏记录标记读取异常，不影响其他正常会话的阅读；查看实际记录的用户与助手消息、折叠推理摘要、工具参数/结果、任务和错误事件；工具详情展示完整参数、返回结果、原生工具命名空间、调用 ID、记录时间、原生执行耗时/退出码（存在时）及原生执行事件；会话详情展示轮次模型、响应及轮次/会话累计 Token，原生记录入口支持按需分页查看完整记录或注入上下文，支持安全的内嵌 PNG/JPEG/GIF/WebP 图片。底部支持实时观察、暂停滚动跟随及最新消息。归档会话只读回看。正文可能含作者记录的敏感信息，不保证自动脱敏；不执行或续接会话。大文件增量读取优化仍待实现。没有已创建的实验时显示“暂无实验”；在 CLI 创建实验后可刷新左侧实验列表。

从本目录构建并启动：

```sh
npm run build
node dist/cli.js web
```

终端输出本机访问地址，默认 http://127.0.0.1:3210 。在浏览器打开即可，Ctrl-C 结束 Web 服务，不影响独立运行的实验。已安装 npm 包时直接执行 `codex-eval web`。可使用 `--port 8080` 自定义端口；`--port 0` 由操作系统分配可用端口。端口冲突返回错误，不接管其他服务。

开发时先运行上述本机服务，再在另一个终端执行：

```sh
npm run dev:web
```

访问 http://127.0.0.1:5173 ，使用 Vite 开发模式与同源 API 代理（后端使用默认 3210 端口）。
`npm run build:server` 编译 CLI/服务端，`npm run build:web` 检查并打包浏览器端。
源码组件和中性主题位于 `web/src/`；shadcn/ui 采用手动初始化、源码自维护方式，组件 CLI 自动添加流程尚未验收。

```sh
npm test
npm run test:web
```

前者覆盖原 CLI 和本地 HTTP/SSE 框架验收，后者使用已安装的 Playwright Chromium。macOS 如已有 Chrome，可使用 `CODEX_EVAL_TEST_BROWSER=chrome npm run test:web`；没有浏览器时按 Playwright 安装文档准备浏览器。测试启动临时 Web 服务并结束自己的进程。

Web 仅监听本机；当前提供静态资源、`GET /api/health`、`GET /api/workspaces`、`GET /api/workspaces/:name/sessions`、`GET /api/providers`、`GET /api/providers/:name`、`GET /api/mcp`、`GET /api/mcp/:name`、`GET /api/environment`、`GET /api/workspaces/:name` 及限定作用域的 `GET /api/workspaces/:name/instructions/:scope/agents`、`GET /api/workspaces/:name/instructions/:scope/skills/:skill`。只读展示配置摘要与按需指令正文，不传输认证文件内容、环境变量值、原始 TOML 或任意文件，不启动 Codex。
会话正文读取通过 `GET /api/workspaces/:name/sessions/:id`，同源 SSE 通过 `GET /api/workspaces/:name/sessions/:id/events`；检查实际文件变化后返回完整快照，不设置会话文件大小、解压后大小或时间线条数的应用级固定上限，也不截断单条消息、工具参数或返回结果。原生证据通过 `GET /api/workspaces/:name/sessions/:id/records?mode=raw|contexts&offset=0` 按 30 项分页读取，后续页携带 revision 防止不同文件快照混读；不限制原生记录总条数。处理普通会话未写完的末行和归档移动，不把订阅状态解释为运行状态。原生记录及注入上下文可能包含敏感信息，仅显式进入时读取；不会执行正文、加载外部图片或读取任意文件。该实现仍为完整快照读取，资源消耗随实际会话大小增长，受本机内存与运行时能力约束，并非大文件逐字节增量读取。远程访问、域名部署及远程授权不在当前范围。
## 共享资源

- Provider 配置：`~/.codex-eval/providers/<name>/config.toml`，由使用者维护原生 TOML。
- MCP 配置：`~/.codex-eval/mcp/config.toml`，使用原生 `[mcp_servers.<name>]`。
- 全局环境：`~/.codex-eval/env.json`（字符串值）；实验环境：`~/.codex-eval/<name>/env.json`（字符串或 null，null 取消继承）。启动时读取合并，info 仅报告键名、来源及配置状态。

```sh
codex-eval provider list --json
codex-eval provider login <name>
codex-eval provider status <name>
codex-eval provider logout <name>
codex-eval mcp list --json
codex-eval mcp get <name> --json
codex-eval mcp login <name>
codex-eval mcp logout <name>
codex-eval init candidate --desc "候选实验" --provider <name> --mcp <name1>,<name2>
```

Provider 与 MCP 凭据使用受管文件，不调用原生 MCP logout。实验启动前复制匹配的共享凭据，退出后校验并回收；Provider 与 MCP 凭据库各自串行。未知或冲突状态保留凭据和 `bin/locks/*/owner.json`，返回错误；明确的已准备/已回收状态可在下一次运行时依据原记录与文件哈希恢复。不要在状态不明时删除锁或覆盖凭据。未完成的初始化目录也不会被自动删除。

## 边界与验收

本工具提供实验工作目录、配置和凭据生命周期管理，不是操作系统级安全沙箱；仍需使用受信任的指令、Skills、MCP 和原生 Codex sandbox。部分可能更改受管认证或生命周期的原生参数（例如 profile、远程控制、update、ignore-user-config）首版保守拒绝。共享凭据的 OAuth 自动刷新、不同平台的真实终端和路径行为须分别验收，不能仅凭模拟测试认定通过。首版已知限制：实验中的认证文件异常丢失、空对象覆盖及 MCP 身份歧义可能影响共享凭据；本机首版按用户决定暂缓该生命周期修复。建议使用专用、可恢复的测试凭据，不用不可替代的日常认证文件开展实验。

`npm test` 运行独立模拟测试；`node tests/real-smoke.mjs` 使用临时 HOME、本地模拟 Responses 服务与实际官方 Codex 验证原生执行、上下文隔离、续跑和归档。模拟服务不代表实际模型供应商调用或真实 OAuth 登录。详见仓库中的 ACCEPTANCE.md。
