# Codex Eval 与 evaluate-agent-behavior 设计稿

状态：CLI 核心设计已确认，首版已实现并取得 macOS 部分运行验收；[codex-eval@0.1.0](https://www.npmjs.com/package/codex-eval) 已按 MIT 许可证公开发布（latest），并通过公开 Registry 独立安装及基础启动验收。认证和跨平台等未决事项保留。
Web 视觉方向、技术架构、统一侧栏、只读模型认证、共享 MCP、全局环境变量、实验环境详情及会话阅读器首版已实现；会话大文件增量读取、远程授权仍待设计；正式 Skill 首版已建立并完成 gpt-6-luna 的定向行为验收与优化；S30 基线复测显示完整集合 0/3 同时读取两个 Skill。将 prompt-authoring-spec description 增加中文组合选择边界后，完整集合候选复测 S30 3/3 同时读取两个 Skill，S21/S24 近邻任务分别正确单选；不同领域的 S31 独立保留集再获 3/3 同时选择。最终采用的 description 已写入仓库，尚未更新用户全局安装。用户已决定本次正式版本以 gpt-6-luna + Codex 0.174.0 的已完成验收为边界，不再执行跨模型、跨宿主独立验收；本次结论不外推至其他模型或宿主。完整独立主控闭环未单独验证，保留为已知限制，不作为本次仓库版本发布门槛。
实际验收范围见 [CLI/Web 验收记录](../../tools/codex-eval/ACCEPTANCE.md)。本文是仓库维护侧的协作设计，不是正式 Skill、
可执行 CLI 的使用文档，也不是已验证的运行合同。后续按实际设计决定修订本文；
不把候选方案、命令示例和验收条件当作已实现或通过的能力。

## 1. 目标与职责

通过低成本、可重复的真实 Agent 实验，判断 Prompt、全局/项目级 AGENTS.md、Skills、
MCP 及模型等变量对实际行为的影响。既验证应执行的行为是否发生，也验证不应执行的
行为是否被抑制；依据真实调用轨迹与最终产物，不认模型自报。

| 对象 | 职责 |
| --- | --- |
| `evaluate-agent-behavior`（Skill） | 主控 AI 自主设计实验、确定判据、构造独立环境、执行对照并分析实际证据 |
| `codex-eval`（npm CLI） | 管理 Codex 程序、共享资源和独立实验环境，提供原生命令透传与会话发现能力 |
| Codex Eval（Web） | 只读实时观察及历史会话回放，不承担执行、评分或调度 |

CLI 与 Skill 独立维护、独立发布。CLI 使用 TypeScript / Node.js，采用 npm 分发，
通过 `npx -y codex-eval` 快捷运行。优先复用 Codex 原生配置、认证、工具和会话；
AI 可以直接编辑原生文件的操作不额外包装。不重造 OAuth、模型 SDK 或 Agent 运行时，
不在 CLI 内固化评测流程，不引入数据库、独立后台服务或通用 Agent 适配层。
正式 Skill 源码位于 [skills/evaluate-agent-behavior/](../../skills/evaluate-agent-behavior/SKILL.md)，采用工作流正文和按需 Codex Eval 操作参考；本稿不作为其运行依赖。独立安装及插件分发尚未实施。

### 1.1 CLI 工程位置与发布边界

在现有 Skills 仓库内维护独立 npm 工程 `tools/codex-eval/`，与未来的
`skills/evaluate-agent-behavior/` 分开。沿用同一 Git 仓库，不新建独立仓库，
不将整个 Skills 仓库改造成 npm workspace，也不把 CLI 作为 Skill 的包内脚本。
`plugins/` 仍负责 Skill 插件构建；CLI 的依赖、构建、测试与 npm 发布均在独立工程内管理。
运行数据继续使用第 2 节的 `~/.codex-eval/`，不写入源码仓库。

### 1.2 CLI 技术栈与依赖

| 范围 | 选型与用途 |
| --- | --- |
| 语言及模块 | TypeScript（strict、ESM，按 Node.js 模块规则编译） |
| 运行环境 | Node.js 24+，npm |
| CLI 参数 | `commander`：管理命令、参数、帮助 |
| TOML | `smol-toml`：读取、合并及生成原生 Codex TOML |
| 数据校验 | `zod`：外部 JSON、实验元数据及环境变量等输入校验 |
| 开发依赖 | `typescript`、`@types/node`；使用 `tsc` 编译 |
| 测试 | Node.js 原生 `node:test` 与 `node:assert/strict` |

上述依赖为工程选型，不表示已安装或验证；实际兼容版本在实施时核对并通过
独立 `package-lock.json` 固定开发依赖树。优先使用 Node.js 标准库实现文件、路径、
JSON/JSONL 流式读取、子进程及哈希等能力。Commander 不得重新解释传给原生 Codex
的参数；TOML 转换不得丢失必要配置字段或改变原生语义，按真实版本验收。
`@openai/codex` 不作为固定 npm dependency，而由第 3 节的 Runtime 独立安装管理。
CLI Core 不引入 Web 框架、数据库、通用 Agent SDK 或依赖注入容器；Web 作为独立入口复用 Core。

### 1.3 CLI 源码结构与职责

CLI 核心结构如下，实际文件随实现需要创建，不预先生成空目录和空模块；Web 结构见第 1.5 节：

```text
tools/codex-eval/
├── package.json
├── package-lock.json
├── tsconfig.json
├── README.md
├── .gitignore
├── src/
│   ├── cli.ts
│   ├── commands/
│   │   ├── workspace.ts
│   │   ├── codex.ts
│   │   ├── sessions.ts
│   │   └── resources.ts
│   ├── core/
│   │   ├── runtime.ts
│   │   ├── provider.ts
│   │   ├── mcp.ts
│   │   ├── environment.ts
│   │   ├── workspace.ts
│   │   ├── execution.ts
│   │   └── session.ts
│   └── lib/
│       ├── paths.ts
│       ├── files.ts
│       ├── process.ts
│       └── errors.ts
├── tests/
│   ├── unit/
│   ├── integration/
│   └── fixtures/
└── dist/                    # 编译产物，不进入 Git
```

依赖方向为 `cli.ts / commands -> core -> lib / Node.js`。CLI 负责参数解析、命令分派、
管理命令的 JSON 输出与错误映射，以及原生命令的输入输出和退出状态透传。
Core 承担真实业务操作，不依赖命令行解析器、终端呈现或 Web 框架，不直接终止宿主进程；
后续 Web 可直接复用相应核心函数，而非执行 CLI 再解析终端输出。

| 核心模块 | 职责及已有合同 |
| --- | --- |
| `runtime.ts` | 独立 Codex 安装、版本发现及更新保护（第 3 节） |
| `provider.ts` | Provider 发现、连接配置及原生认证生命周期（第 4.1 节） |
| `mcp.ts` | 共享 MCP 发现、选择、凭据组装及回收（第 4.2 节） |
| `environment.ts` | 全局和实验变量的读取、合并及保留变量处理（第 4.3 节） |
| `workspace.ts` | init/list/info、实验身份、目录及元数据（第 5.1–5.4 节） |
| `execution.ts` | 组装运行环境、调用原生 Codex、退出和清理（第 5.5–5.6 节） |
| `session.ts` | 原生普通/归档会话发现及证据读取（第 6 节） |

Lib 只承担共享路径校验、文件及安全写入、子进程调用、错误类型等必要基础能力，
不承载业务策略。Workspace 与 Execution 复用相关资源模块；只读发现不触发安装、
认证刷新或执行。保持第 4–6 节已经确认的命令、返回结构与副作用边界。

### 1.4 构建、测试与分发

`package.json` 以 `codex-eval` 为目标包名，声明 ESM、`engines.node >=24`、
`bin.codex-eval = ./dist/cli.js` 及实际发布所需文件白名单；入口包含 Node.js shebang。
包名可用性、许可证、实际依赖兼容版本及发布权限在工程实施中核对，不将目标包名
写成已经注册的事实。用户仍通过 `npx -y codex-eval` 使用已发布版本。

在 `tools/codex-eval/` 中管理 npm 安装、锁文件、`npm run build` 和 `npm test`；
测试使用隔离临时目录、模拟子进程夹具及真实 Codex 集成用例。真实集成与模拟测试
分别报告，真实认证及外部副作用另受授权限制。发布前执行 `npm pack`，检查文件清单、
在独立目录安装打包产物并验证 bin 入口和核心命令。不将 `node_modules/`、`dist/`、
本地运行数据、凭据或测试秘密纳入 Git 或发布包。上述命令及目录是待建立的工程合同，
不代表已有脚手架或测试通过。

### 1.5 Web 技术架构与分发

用户已确认现代功能极简主义（Functional Minimalism），以 Codex 客户端为主要视觉参考。
通过中性配色、精简线性图标、轻边界、连续内容空间和清晰排版体现专业性；
不照搬其功能结构，不采用传统后台模板或装饰性毛玻璃。页面结构、组件细节和正式视觉规范按 DOM-First 继续设计。

Web 与 CLI 位于同一个 npm 工程 `tools/codex-eval/`，共用 package.json、锁文件及分发包；
不另外建立 npm workspace、数据库或常驻后台服务。

| 范围 | 已确认技术方向 |
| --- | --- |
| 前后端 | Node.js 24+、TypeScript |
| 浏览器端 | React、Vite、Tailwind CSS、源码自维护的 shadcn/ui + Radix 组件、Lucide |
| 本地 HTTP 服务 | Hono 与 Node.js adapter |
| 实时会话 | SSE，增量读取原生会话（业务协议待定） |
| 专项渲染 | TanStack Virtual、react-markdown + remark-gfm、Shiki；按页面实际需要引入 |
| 数据校验及事实源 | Zod、原生文件系统，无数据库 |
| 浏览器验收 | Playwright |

最小工程已建立 `src/server/index.ts`、`web/index.html`、`web/vite.config.ts`、
`web/tsconfig.json`、`web/components.json`、`web/src/` 与 Web 验收测试。
前端采用统一侧栏（第 1.6 节）；右侧已实现只读模型认证（第 1.7 节）、共享 MCP（第 1.8 节）的列表和详情、全局环境变量列表（第 1.9 节）、实验环境详情（第 1.10 节）及会话阅读器（第 1.11 节）。不再保留独立设置入口。
不为尚未设计的路由、服务、页面和会话渲染组件提前创建空文件。

生产构建由 `npm run build` 分别编译 CLI/服务端和前端，静态资源放在 `dist/web/`，
随同一个 npm 包发布。前端构建依赖仅用于开发和打包，运行时无需前端工具链。
新增 `codex-eval web [--port <port>]`，默认监听 127.0.0.1:3210；端口 0 由系统选择。
同源访问，服务退出不影响实验执行；开发模式通过 Vite 的本机代理访问 Hono。
本机服务限制 Host/Origin 和 HTTP 方法，仅服务打包静态目录，不允许任意文件访问；
当前提供 `GET /api/health`、第 1.6–1.11 节的导航、资源、实验详情、指令读取和会话快照/SSE 只读 API；远程授权合同待设计。
Web 后端将复用 Core 的只读能力，不调用 CLI 文本输出，不触发 Runtime 安装、认证刷新或实验执行。

参考：官方 [Vite](https://vite.dev/guide/)、[shadcn/ui 手动集成](https://ui.shadcn.com/docs/installation/manual)、
[Hono Node.js](https://hono.dev/docs/getting-started/nodejs) 和 [SSE](https://hono.dev/docs/helpers/streaming) 文档
（2026-12-06 核对）；实际依赖版本由项目锁文件确定，不以文档兼容说明代替实测。

### 1.6 统一侧栏与内容区

采用用户确认的 ChatGPT 客户端式导航，参考其轻灰侧栏、简洁文字和缩进会话列表；没有顶部一级模块导航、独立 Dashboard 或常驻第三栏。

```text
Codex Eval
├── 左侧统一导航
│   ├── 产品名称、收起/展开侧栏
│   ├── 模型认证（涵盖 ChatGPT 及第三方模型服务）
│   ├── 共享 MCP
│   ├── 环境变量
│   └── 实验环境（刷新）
│       └── 实验名称（独立选择及展开/收起）
│           └── 所属会话名称（含归档标识）
└── 右侧内容区（模型认证、共享 MCP、环境变量、实验详情、会话阅读器）
```

资源入口、实验名称、会话行分别选择当前对象；折叠按钮只原地改变展开状态，不切换所选对象。
收起整个侧栏不清除选择和实验展开状态；支持键盘焦点、系统深浅主题和窄屏。当前选择仅为 UI 状态，不触发认证、执行或配置写入。
采用 shadcn/Radix Collapsible 的组件组合，按用户参考调整侧栏样式；不直接套用 Dashboard 或安装整套无关模板。

| 只读导航接口 | 返回内容 |
| --- | --- |
| GET /api/workspaces | 实际实验的名称列表，沿用 Core list 的排序 |
| GET /api/workspaces/:name/sessions | 所属实验原生会话的 id、按 Codex history_mode 解析的展示 title、archived，以及异常记录的可选 error，复用 Core sessions 的发现和排序 |

页面加载实验列表，实验展开时加载会话，刷新操作重新读取列表及已展开实验的会话。
读取失败独立展示并允许重试；成功空列表显示暂无实验或暂无会话。会话显示名复现 Codex 原生列表规则：paginated 优先 threads.name，无名称时回退 threads.preview；legacy 优先与 first_user_message 不同的 threads.title，再回退 session_index.jsonl 最新 thread_name，最后回退 preview。空预览显示“(no message yet)”。侧栏按可用宽度省略显示，详情与列表共用同一展示名称；不把 paginated threads.title 当作会话名称。单个完整 JSONL 解析、会话身份冲突或 Zstandard 解压异常的文件标记读取异常，保留可确认的原生身份与展示名称，不影响同实验其他正常会话。损坏项不可选择；无可靠原生 id 不生成虚构 id。目录、受管路径或无法确认整体扫描一致性等错误仍明确报告。
导航仅传输上述字段，不传输会话绝对路径、认证文件、变量值或消息正文，不创建持久状态。
不设独立设置页面：主题跟随系统，Web 端口由 CLI 参数控制，资源配置归各自模块。当前本机支持健康检查、导航读取、资源及实验详情只读展示、原生会话阅读与 SSE 完整快照更新。

### 1.7 模型认证页面

采用用户确认的设置式连续列表：固定左侧导航，右侧依次显示标题、说明、刷新入口与模型服务行。每行使用实际 Provider 名称、认证方式、供应商标识及配置状态，不虚构显示名或账号身份。点击进入同一区域详情，返回恢复列表位置与焦点；列表和详情均独立处理加载、空数据、读取失败和重试。窄屏选择模型认证时收起侧栏，仍可通过原有按钮展开。

详情按名称、供应商、服务地址、协议、认证方式、环境变量名与全局配置状态、原生凭据文件状态、配置状态、服务连通性和配置来源展示。未知值明确标记。服务连通性固定显示未验证；凭据已配置只表示受管文件含可识别且非空的原生认证字段（ChatGPT access_token 或 API Key），空对象、已知模式缺少凭据或冲突字段标为异常，未知格式保留未知，变量已配置只表示受管全局变量非空，不证明远端认证有效、实验最终采用该身份或当前有效登录。实验级变量可能覆盖全局值；识别到认证配置冲突或异常时不标记为正常。

| 只读接口 | 数据合同 |
| --- | --- |
| GET /api/providers | 实际 Provider 名称、modelProvider、method、status |
| GET /api/providers/:name | 上述字段及经过遮蔽的 serviceAddress、addressRedacted、wireApi、envKey、envState、fileState、相对 configSource、connectivity（unverified） |

服务端复用受管路径、Provider 配置读取与环境合并逻辑，原生凭据仅用于判断文件状态和可识别的认证方式；不向浏览器传输凭据内容、环境变量值、原始 TOML 或任意文件。服务地址仅展示 HTTP(S) origin 及有限的常见接口路径，遮蔽 URL 用户名、密码、查询、片段与未识别路径。未知原生格式及无法确认的状态保留未知；单个 Provider 不可读时列表保留其名称与未知状态，详情显示读取失败。无 Provider 为成功空集合。

首版只读，不实现添加、编辑、删除、登录、退出、刷新 Token 或真实模型连通测试，不新增认证注册表及默认账号。用户或 AI 继续维护原生配置，原生登录仍由既有 CLI 管理。

### 1.8 共享 MCP 页面

共享 MCP 是供实验按需选择的公共服务库，不仅包含 OAuth。左侧入口命名为“共享 MCP”，保持与模型认证一致的设置式列表与详情：名称、传输方式、可识别的认证方式、配置状态和明确禁用标记；右侧详情在同一内容区替换列表并支持返回、刷新与错误重试。无共享服务时呈现成功空状态。窄屏选择入口自动收起侧栏。

详情展示服务名称、传输方式、显式启用状态（未指定时交由 Codex 默认行为）、安全地址或启动程序名称、可识别的认证配置、服务连通性与配置来源。OAuth 匹配依据复用 Core 的服务名称、原始 URL 和身份/授权范围逻辑；不以同名替代匹配。缺少明确认证方式的 HTTP 服务保持未确认，STDIO 的 OAuth 状态不适用，不等于无需其他认证。Bearer Token 和环境请求头仅检查声明的全局变量是否非空；静态请求头只显示存在配置。配置冲突、凭据异常与无法读取分开处理。所有连通性固定显示未验证，不探测远端，不启动 MCP 或 Codex。

| 只读接口 | 数据合同 |
| --- | --- |
| GET /api/mcp | name、transport、enabled、method、status |
| GET /api/mcp/:name | 上述字段及 serviceAddress、addressRedacted、command、commandRedacted、envStates、credentialState、configSource、credentialSource、envSource、connectivity（unverified） |

读取第 4.2 节的共享 TOML、原生凭据记录及共享环境变量。只传输白名单摘要；URL 隐藏用户信息、查询、片段及未识别路径，STDIO 仅展示安全的已知程序名，不展示路径、参数和变量值。不传输原始配置、凭据、请求头值或密钥；没有明确授权前不开放新增、编辑、登录、退出、刷新凭据及实际服务调用。实验专属 MCP 仍归实验配置，非本页面管理范围。

### 1.9 全局环境变量页面

左侧“环境变量”入口展示 `~/.codex-eval/env.json` 的全局共享变量，延续设置式页面。顶部标题、说明与刷新；正文为变量名称（等宽字）及配置状态的连续列表，按名称排序，显示实际变量数量；底部展示配置来源与继承规则。不另设无实际内容的详情页。列表读取支持加载、成功空状态、失败和重试，长变量名称可换行；窄屏选择入口收起侧栏。

`GET /api/environment` 返回 `[{name,state}]`，state 为 configured（含非空白内容）、empty（空字符串）或 blank（仅空白字符），仅用于表示本地配置存在性，不证明认证或服务可用。服务端复用第 4.3 节现有 Core 校验逻辑，只读取全局配置，不读取宿主环境或实验覆盖值，不向浏览器返回变量值、长度、原始配置及敏感错误细节。缺失文件或空对象为成功空列表，非法配置或不安全路径为读取失败；不隐式创建配置。继续保持只读，添加、编辑和删除由 AI 或用户直接维护配置。实验级覆盖、取消继承及有效配置将在实验详情中呈现，普通变量明文展示仍待决定。

### 1.10 实验环境详情

点击实验名称进入右侧概览，展开所属会话仍为独立导航；不重复展示会话列表。概览展示实验元数据、关联 Provider、文件中配置的模型和推理强度、Codex 本地版本指针记录（未运行验证）。全局、项目配置分别展示，不推断实际运行时覆盖或历史会话使用的配置。子页替换同一内容区，返回恢复焦点和滚动位置。

两级 config.toml 展示白名单摘要；AGENTS.md 和 Skills 展示文件或目录状态，按需读取对应 AGENTS.md 或指定技能的 SKILL.md 正文。正文只读 UTF-8 纯文本、上限 256 KiB，拒绝链接、越界路径、非文本和过大文件。作者写入指令正文的秘密不承诺自动脱敏；不开放任意文件、其他 Skill 资源文件或原始 TOML。

MCP 按当前全局与项目文件分开展示，初始化关联的共享服务比较当前配置一致、变化、缺失或未知；独立配置标记实验专属，不推断实际加载、授权或连通性。环境变量复用 Core 合并规则，区分全局继承、实验覆盖、新增与取消继承，保留空字符串和仅空白状态，不传输值。各部分缺失与读取错误独立呈现。

| 只读接口 | 内容 |
| --- | --- |
| GET /api/workspaces/:name | 元数据、关联 Provider 一致性、版本指针、两级配置摘要和指令状态、MCP 比较、合并变量来源及状态 |
| GET /api/workspaces/:name/instructions/:scope/agents | global 或 project AGENTS.md 的相对路径和正文 |
| GET /api/workspaces/:name/instructions/:scope/skills/:skill | 指定作用域与技能名称的 SKILL.md 相对路径和正文 |

同源本机只读，不运行 Codex、不修改配置或凭据、不探测远端。参数非法 400，不存在 404，指令正文过大 413，其他读取失败 500。实际运行时覆盖、普通变量明文及其他文件阅读的边界仍待设计。

### 1.11 会话阅读器

点击左侧会话进入所属实验的只读阅读器。顶部标题遵循 Codex 原生 history_mode 展示规则；模型及 Codex 版本来自实际历史记录。详情区展示会话 ID、创建/更新时间、已记录模型、文件大小、原生记录数、未展示记录数、最近响应 Token 和最近任务事件（存在时）。每轮模型与 Token 区按原生轮次 ID、响应 ID 和记录顺序展示模型、推理强度、响应用量、轮次累计及会话累计（含缓存输入和推理输出字段，存在时），不重复累计采样；旧格式 token_count 单独标记，存在现代 usage 记录时普通详情优先现代格式。未知字段保留未知，不推断历史运行参数。

中部按原生记录顺序展示用户消息、助手回复、已记录推理摘要、工具调用/结果及任务、错误事件。工具与推理摘要默认折叠，紧邻同 call_id 的结果可合并到调用项；非相邻结果保留记录顺序和调用 ID。MCP 调用标题保留原生完整命名空间，缺少命名空间时按同一 call_id 关联的原生 MCP 事件确认服务与工具名称；其他已记录的命名空间亦保留。调用详情显示调用 ID、调用/返回记录时间、可确认的原生开始/结束事件时间、明确记录的耗时、退出码及状态；无法确认实际耗时时只展示明确标记的记录间隔。支持的原生工具事件与 call_id 对应的调用关联，无法关联的支持事件作为独立条目，原始字段保留在原生记录入口。单条正文不截断，长消息与工具输出以可滚动纯文本区域完整展示，不执行 HTML 或记录内的代码。支持记录内嵌的 PNG/JPEG/GIF/WebP 数据图片，校验类型及文件头，不主动加载外部 URL 或读取本地图片路径；外部或未支持格式保留提示及原始记录。

普通会话视图仍排除注入的系统/开发者指令、可识别非用户来源上下文及原始/加密推理；只展示已记录推理摘要。显式进入原生记录阅读器可逐行展开当前会话的完整已写入记录，包括未适配事件，并切换“注入上下文”读取实际记录的会话基础指令、AGENTS.md、开发者/系统及其他可识别注入上下文，不从当前工作区文件反推历史指令。原始记录可能包含秘密或不可信内容，不承诺自动脱敏，不执行、解密或解释不可见推理。原生阅读每页 30 项；后续页使用同一 revision，文件变化时明确要求刷新首页，不拼接不同快照。

底部提供连接状态、暂停/恢复滚动跟随、跳转最新；暂停跟随不停止数据观察。打开详情或原生记录时暂停跟随，原生记录替换同一内容区并可返回。归档为历史阅读；普通会话通过 SSE 接收更新，连接状态与任务事件分别表达，不推断 Agent 当前运行状态。刷新、缺失、错误、未完整尾行和空内容均独立展示。无输入框，不执行或继续会话。

| 只读接口 | 内容 |
| --- | --- |
| GET /api/workspaces/:name/sessions/:id | 所属实验的原生会话完整快照及轮次/调用证据 |
| GET /api/workspaces/:name/sessions/:id/events | 同一会话的 snapshot、heartbeat、read-error 事件 |
| GET /api/workspaces/:name/sessions/:id/records | mode=raw（默认）或 contexts、offset（默认 0）、后续页 revision；完整原生行或注入上下文、记录位置、总量及下一页 |

每秒检查选中文件的身份/大小/修改时间变化，仅变化时重新读取完整快照并通过 SSE 发送；重连读取完整快照，按 revision 和原生记录位置保持一致，不建立会话数据库或持久化索引。按用户确认的本机使用场景，取消会话文件及解压后 8 MiB、普通时间线 2,000 项和单条内容 32 Ki 字符的应用级固定上限。原生记录仍按每页 30 项浏览，不限制总条数。保留路径与身份校验、原生记录完整性及只读边界；参数非法 400，文件变化 409，读取或解码失败明确报告。当前仍为整场快照读取，受实际内存及运行时能力约束，尚非大文件逐字节增量读取；会话发现仍复用 Core 扫描。真实远程认证、浏览器远程暴露、任意文件接口、评测判定不在范围。

工具事件字段与 Token 结构参考 OpenAI Codex 公开实现（检索日期 2026-12-06）：https://github.com/openai/codex/blob/main/codex-rs/protocol/src/legacy_events.rs 与 https://github.com/openai/codex/blob/main/codex-rs/core/src/state/session.rs 。实现只采用当前识别的原生字段，兼容性以实际样本和测试为准，不宣称覆盖所有版本或所有事件。

## 2. 管理目录

```text
~/.codex-eval/
├── bin/                       # 独立管理的 Codex 程序
├── providers/
│   ├── personal/
│   │   ├── config.toml
│   │   └── auth.json
│   └── custom/
│       └── config.toml
├── mcp/
│   ├── config.toml
│   └── .credentials.json
├── env.json                   # 全局环境变量
└── test-001/                  # 独立实验环境
    ├── workspace.json         # 实验元数据与资源引用
    ├── env.json               # 环境级覆盖
    ├── .codex/
    │   ├── config.toml
    │   ├── AGENTS.md
    │   ├── auth.json           # 运行时关联/准备，方式待验证
    │   ├── .credentials.json   # 运行时按需组装，方式待验证
    │   ├── sessions/
    │   └── archived_sessions/
    ├── .agents/
    │   └── skills/
    └── project/
        ├── AGENTS.md
        ├── .codex/
        │   └── config.toml
        └── .agents/
            └── skills/
```

上图是目标布局，不要求所有文件必然存在。实验根作为 HOME，实验的 `.codex/`
作为 CODEX_HOME，`project/` 作为工作目录。该运行约定及 Windows 对应路径、
Codex 实际配置与 Skill 发现顺序需按运行版本验收。共享资源目录名称保留；
实验名称不得与其冲突或越出管理根目录。

## 3. Runtime：Codex 程序与版本管理

本节设计已确认，实际实施与验收范围见验收记录。

使用官方 npm 包 [@openai/codex](https://www.npmjs.com/package/@openai/codex)，
独立安装于 `~/.codex-eval/bin/`，不依赖或修改用户日常使用的 Codex。
利用 npm 自身的分发机制处理平台及架构，不自行维护二进制下载渠道。

每次 `init` 自动检查并尝试更新到最新正式版本（npm `latest`）。
会话读取、Web 查看、info、list 及资源列表等只读操作不触发升级。

| 条件 | 目标行为 |
| --- | --- |
| 尚未安装 | 安装最新正式版 |
| 已为最新版本 | 直接复用 |
| 有新版本 | 自动尝试更新 |
| 检查或更新失败，但仍有可用版本 | 保留可用版本，报告失败及实际使用版本 |
| 没有可用版本 | 初始化失败 |
| 已有实验正在运行 | 不替换其正在使用的程序 |

记录每个实验实际运行的 Codex 版本，确保同组对照实验版本一致。
仅记录初始化时的版本不足以证明执行版本一致；如发生版本变化，
运行时必须核对实际版本，不能把不一致的结果当作有效对照。

第一版不提供专门的版本安装、升级或切换命令。安装结果校验、更新失败恢复、
并发初始化及保护在用版本的具体实现仍待确定和验收，不预先引入完整版本管理器。

## 4. 共享资源

共享资源的配置和认证生命周期独立于实验生命周期：用户长期维护资源，
AI 选择资源后快速创建实验。实验配置可独立修改，不回写全局模板。

### 4.1 Provider

每个 `providers/<name>/` 表示一套具名模型服务连接配置及认证身份，
通过扫描目录发现，不需要单独的注册索引。直接使用 Codex 原生
`config.toml`；需要原生登录时由 Codex 生成、维护和刷新 `auth.json`。
第三方 API 网关等环境变量认证不必生成该文件。

- 用户或 AI 可以直接维护 Provider 的 TOML；Provider 不绑定被测模型，
  模型与推理设置属于实验变量。
- Provider 目录可作为登录管理时的 CODEX_HOME，包装 Codex 原生 login、
  logout、status；列表提供供 AI 选择的非敏感信息。
- `init` 复制连接配置至实验环境；认证在运行时关联。优先验证软链接，
  若不能可靠复用则评估锁定、复制与回收。软链接保存/刷新/删除语义、
  并发一致性及 Windows 支持尚未验收。

第一版不拆分 `accounts/`，不另设 Provider schema、供应商 SDK 或预设库。
不直接共享日常 Codex 的登录缓存作为默认行为，也不假设多个 CODEX_HOME
可以安全地独立刷新同一 OAuth 凭据。

### 4.2 MCP

集中维护 `mcp/config.toml`（原生 `[mcp_servers.<name>]` 配置）和
`mcp/.credentials.json`（Codex 原生 MCP OAuth 记录集合）。配置可直接编辑；
MCP 管理以该目录作为 CODEX_HOME，包装原生 mcp list/get/login/logout。
目标支持 HTTP OAuth、Bearer Token、STDIO 和无需认证的服务，具体字段以实际 Codex 版本为准。

`init` 可选择多个 MCP，仅复制选中的服务配置；不指定时不从资源库引入 MCP。
运行时根据实际服务配置与认证身份匹配 OAuth 记录，保留原生 Key 和完整记录，
组装实验的 `.credentials.json`，不纳入其他无关记录。不能仅按服务名称匹配
不同地址、身份或授权范围的凭据。

已认可按服务筛选凭据。候选生命周期如下：

1. 锁定相关 OAuth 凭据，读取全局库中的最新记录并组装实验文件。
2. 运行原生 Codex，由 Codex 认证、刷新。
3. 退出后核对更新，按记录合并回全局集合，清理临时凭据并释放锁。

禁止用实验文件整体覆盖全局集合。锁粒度、刷新竞争、同名不同服务、凭据删除、
异常退出、未知写入结果及恢复策略仍待验收。该方案不意味着已支持无交互并发复用 OAuth；
不自行实现 OAuth 协议。

### 4.3 Environment

已确认：全局变量默认全部加载，实验变量可覆盖，不要求逐个声明 `init --env`。

- 全局文件：`~/.codex-eval/env.json`。
- 实验文件：`~/.codex-eval/<name>/env.json`，初始化为空 JSON 对象。
- 启动时重新读取并合并两级文件，传给 Codex 子进程，不将全局值复制到每个实验。
  优先级为实验级高于全局级；两个文件均可直接维护。

全局示例：

```json
{
  "SERVICE_URL": "https://api.example.com",
  "LOG_LEVEL": "info",
  "TEST_API_KEY": "<secret>"
}
```

实验级示例：

```json
{
  "SERVICE_URL": "http://localhost:3000",
  "LOG_LEVEL": "debug",
  "TEST_MODE": "true",
  "TEST_API_KEY": null
}
```

变量值为字符串；实验级 `null` 表示取消继承是已讨论的候选语义，具体行为待验收。
HOME、CODEX_HOME 等运行器保留变量不允许意外覆盖。按平台保留必要系统变量，
不默认继承宿主全部秘密。Provider 认证变量冲突时不得静默切换身份；
Windows 环境变量名称大小写冲突的处理需明确。

全局文件只能存放允许各实验共同使用的配置与测试凭据。未选择某 MCP 并不保证
其全局环境变量不可用；这一继承模式不等于安全隔离。CLI 列表、Web 和报告
不得主动输出秘密，敏感值通过安全输入维护。env list/get/set/unset 等便捷命令
是否保留待定，普通配置可以直接编辑。

## 5. Workspace 与 Execution：实验环境和执行接口

本节接口方向已确认。命令及返回值仍以设计合同和示例表达，实际实现与验收范围见验收记录，不表示已发布。

### 5.1 初始化

```sh
npx -y codex-eval init test-001 \
  --desc "验证新版提示词对知识检索行为的影响" \
  --provider personal --mcp kgos,github
```

| 参数 | 必填 | 含义 |
| --- | --- | --- |
| `name`（位置参数） | 是 | 唯一实验名称，同时为实验目录名称 |
| `--desc` | 是 | 非空的实验用途描述，支持中文 |
| `--provider` | 否 | 关联一个已有 Provider |
| `--mcp` | 否 | 逗号分隔的已有 MCP 服务名称 |

未指定 Provider 时创建空白 Provider 配置，不复制用户日常 Codex 的认证；
未指定 MCP 时不从共享 MCP 库导入服务。共享 Environment 按 4.3 节默认继承，
不提供 `init --env`。不指定 Provider 不等于禁止全局变量提供认证。

初始化先检查名称和资源有效性；同名、保留名称、非法路径及不存在的指定资源
直接报错，不覆盖既有实验。名称需满足目标平台文件系统限制，禁止路径穿越，
并核对大小写冲突。随后按第 3 节检查、安装或更新 Codex，创建实验目录、
复制 Provider 配置、合并选中的 MCP 原生配置、创建空的实验 `env.json`，
并保存 `workspace.json`。只有必要文件与目录实际创建并核对成功后才返回成功；
初始化中断不得把不完整目录报告为已就绪实验，不覆盖或删除既有用户数据。
失败后的清理与并发创建机制在实施时确定。

初始化不启动模型、不创建会话、不主动登录。凭据关联与运行前组装见 4.1、4.2 节。
AI 可直接维护实验内的 AGENTS.md、Skills、原生 TOML 和 env.json。

### 5.2 实验元数据

实验根目录的 `workspace.json` 仅持有身份、用途、创建时间及共享资源引用：

```json
{
  "name": "test-001",
  "desc": "验证新版提示词对知识检索行为的影响",
  "createdAt": "2026-12-06T04:30:00Z",
  "provider": "personal",
  "mcp": ["kgos", "github"]
}
```

`createdAt` 为创建时的 UTC ISO 8601 时间，示例值不代表实际运行。
未选择 Provider 时为 `null`，未选择 MCP 时为空数组。目录名称与 name 一致，
desc 可以直接编辑；desc 只用于发现和理解实验，不自动注入被测模型的任务或指令，
不得在其中泄露验收答案。资源引用不重复存储 TOML、环境变量、密码或 OAuth 记录，
也不代表当前原生配置或远程认证已经生效。不新增独立 ID、分类、标签、索引或状态机。

### 5.3 init / info：统一信息合同

`init` 创建完成后复用 `info` 的信息读取逻辑；两者返回同一 WorkspaceInfo JSON 结构。
`info <name>` 读取当前实际文件和资源信息，不依赖初始化时保存的返回快照。
它不安装或更新 Codex、不登录、不刷新凭据、不启动模型、不修改实验。

以下为已经编辑过局部 env.json 的实验信息示例；刚初始化时局部变量为空，
全局变量仍按继承规则展现。路径、版本、时间和变量均为示例。

```json
{
  "name": "test-001",
  "desc": "验证新版提示词对知识检索行为的影响",
  "createdAt": "2026-12-06T04:30:00Z",
  "path": "/Users/yi/.codex-eval/test-001",
  "codex": {
    "version": "0.172.0",
    "command": ["npx", "-y", "codex-eval", "codex", "test-001"]
  },
  "global": {
    "home": "/Users/yi/.codex-eval/test-001",
    "codexHome": "/Users/yi/.codex-eval/test-001/.codex",
    "config": ".codex/config.toml",
    "agents": ".codex/AGENTS.md",
    "skills": ".agents/skills/"
  },
  "project": {
    "path": "/Users/yi/.codex-eval/test-001/project",
    "config": "project/.codex/config.toml",
    "agents": "project/AGENTS.md",
    "skills": "project/.agents/skills/"
  },
  "provider": "personal",
  "mcp": ["kgos", "github"],
  "env": {
    "globalFile": "/Users/yi/.codex-eval/env.json",
    "localFile": "/Users/yi/.codex-eval/test-001/env.json",
    "variables": {
      "SERVICE_URL": {"source": "local", "configured": true},
      "GITHUB_TOKEN": {"source": "global", "configured": true},
      "TEST_MODE": {"source": "local", "configured": true}
    }
  },
  "sessions": {
    "path": ".codex/sessions/",
    "archivedPath": ".codex/archived_sessions/"
  },
  "warnings": []
}
```

- 相对路径统一以顶层 path 为基准；global 表示实验的用户级环境，不是宿主用户目录。
  AGENTS.md、Skills 和项目配置路径是可布置的目标位置，不承诺文件中已有内容。
- codex.version 表示本次读取时可用于该实验的实际安装版本，非历史会话执行版本；
  若没有可用程序，info 可返回 null 并报告警告，不自行安装。command 是包装入口 argv，
  AI 可直接追加原生命令参数。真正执行版本另按第 3 节记录。
- provider、mcp 为元数据中的关联资源；实际配置以当前原生文件为准。
  若引用与实际配置不一致，明确报告，不能据历史引用声称已加载或误关联凭据。
- env 展开合并后的受管变量名称、来源和配置状态。source 为 global 或 local，
  configured 表示按当前配置存在字符串值，不证明有效认证或远程服务可用。
  若采用 4.3 节候选 null 语义，取消继承项以 local、configured=false 明确表示。
  不输出变量明文、Token、密码或 OAuth 内容；读取普通明文值的接口仍待确定，
  不依赖变量名猜测秘密类型。保留两份 env.json 的真实路径供授权维护。
- sessions.path 与 sessions.archivedPath 为普通及归档会话目录，供 AI 直接读取；
  具体会话文件通过第 6 节 sessions 命令发现。目录尚未产生会话时不代表读取失败。
- warnings 为本次调用的非致命诊断，不把旧警告当作当前事实。
  init 成功仅证明环境已创建，不表示认证、模型调用或隔离已经验收。

init、info、list 和 sessions 默认在 stdout 输出单个最终 JSON 结果；过程进展及非结构化
诊断走 stderr。更新失败但旧版本可用时继续初始化，在完整成功结果的 warnings
中记录，例如 `{"code":"CODEX_UPDATE_FAILED","message":"更新失败，继续使用已有版本。"}`。
致命错误返回非零退出码及结构化 error，例如：

```json
{
  "error": {
    "code": "WORKSPACE_ALREADY_EXISTS",
    "message": "实验环境 test-001 已存在。"
  }
}
```

info 遇到不存在的实验或无法可靠读取必要元数据时不得构造成功结果。
具体错误码、普通变量明文展示方式和特殊失败分支在实施与验收中确定；
不因此重新开启已确认的 CLI 核心命令及返回结构设计。

### 5.4 list：发现实验环境

`list` 通过扫描管理根目录下的有效实验元数据返回摘要，无数据库或额外注册索引，
不将 bin、providers、mcp 等保留目录或不完整初始化目录识别为实验。
默认按 createdAt 从新到旧排序，name 用于稳定排序；异常元数据不得伪造，
读取失败须报告。

```json
[
  {
    "name": "test-002",
    "desc": "新版提示词对照测试",
    "createdAt": "2026-12-06T04:30:00Z"
  },
  {
    "name": "test-001",
    "desc": "旧版提示词基准测试",
    "createdAt": "2026-12-06T04:00:00Z"
  }
]
```

list 用于发现，info 用于接手已有环境，Web 复用相同名称、描述及创建时间。
二者读取实时文件状态，不触发 Runtime 更新。实验删除与保留规则尚未确定，
第一版不为直接可维护的文件额外增加描述修改、分类或状态管理命令。

### 5.5 codex：原生命令透传

```text
codex-eval codex <name> [原生 Codex 参数...]
```

实验名称后的参数直接作为 argv 交给独立管理的 Codex CLI，不强制额外的
`--` 分隔符。使用原生交互界面、exec、mcp、help、version 等能力，
不复制其子命令体系，不自行解析或重写任务文本。

执行包装层在启动前检查实验和可用 Runtime，设置 HOME、CODEX_HOME 和
project 工作目录，按第 4 节准备最新关联认证凭据、合并两级 Environment，
传递原生参数并记录实际运行版本。参数或配置与受管工作目录、认证身份、
隔离边界冲突时明确报错，而非静默改变实验。具体冲突识别及 Windows
交互终端兼容性需要按实际 Codex 版本验收。

正常执行保留 Codex 的 stdin、stdout、stderr 与退出状态；不包装原生 JSONL，
包装层诊断走 stderr。启动前失败、信号中断及凭据回收失败需要明确报告，
不得以 Codex 正常退出掩盖回收失败。包装层自身失败的退出约定与中断清理
仍待确定。认证准备与回收遵循 4.1、4.2 节，不替换正在运行的 Codex 程序，
不触发隐式升级；不增加重复的 run/start/execute 命令、评测调度或打分框架。

### 5.6 AI 使用流程

```sh
npx -y codex-eval provider list --json
npx -y codex-eval mcp list --json
npx -y codex-eval init test-001 --desc "提示词对照实验" --provider personal --mcp kgos,github
npx -y codex-eval list
npx -y codex-eval info test-001
npx -y codex-eval codex test-001 exec --json --model MODEL_ID "测试任务"
npx -y codex-eval sessions test-001
```

MODEL_ID 替换为实验选定的实际模型。主控 AI 先设计案例并冻结验收条件，
选择资源、初始化独立环境，根据返回路径直接布置 AGENTS.md、Skills、原生配置及
必要的 Mock MCP；恢复工作时通过 list 与 info 接手。AI 使用原生 Codex 入口，
不自行实现登录、OAuth 刷新或凭据组装。

每个独立场景从指定环境开始，不向被测模型提供评分表或预期答案；对照组固定
模型/推理设置、宿主实际版本、工具接口与相同调用的返回、数据及任务输入，
只改变被测因素。允许工具调用顺序由模型决定。主控 AI 依据调用轨迹、
最终交付及必要产物验证判断结果，区分执行结束与评测通过。

Web 只读展示实时会话和历史回放；AI 根据 sessions 命令返回的路径直接读取原始证据。
会话发现与读取的职责见第 6 节。

## 6. Session：原生会话发现与读取

本节设计已确认，实际实施与验收范围见验收记录。Codex 原生会话文件是持久化会话事实源；
不复制执行日志，不建立自己的会话数据库、持久化索引或 Session ID。
一个实验环境可包含多个原生会话，同一会话继续运行时沿用 Codex 原生身份。

### 6.1 唯一会话发现命令

```sh
npx -y codex-eval sessions test-001
```

`sessions <name>` 只读扫描指定实验的普通和归档会话目录，根据实际原生记录
和文件元数据生成 JSON 数组，默认按更新时间倒序排列。它不启动 Codex、
不触发升级、不调用模型，不修改或迁移原始记录。

返回示例（ID、标题、路径、版本、时间和大小均为示例）：

```json
[
  {
    "id": "019abc-001...",
    "title": "测试知识检索能力",
    "createdAt": "2026-12-06T04:30:00Z",
    "updatedAt": "2026-12-06T04:35:00Z",
    "model": "gpt-example",
    "codexVersion": "0.172.0",
    "path": "/Users/yi/.codex-eval/test-001/.codex/sessions/2026/12/06/rollout-001.jsonl",
    "sizeBytes": 183520,
    "archived": false
  }
]
```

| 字段 | 含义 |
| --- | --- |
| id | Codex 原生 Session ID |
| title | Codex 原生列表显示值：paginated 为 threads.name，否则为 threads.preview；legacy 为区别于 first_user_message 的 threads.title，其次 session_index.jsonl.thread_name，最后 preview |
| createdAt | 可确认的会话创建时间，UTC ISO 8601 |
| updatedAt | 可确认的最后更新时间，UTC ISO 8601 |
| model | 原生记录中可确认的模型 |
| codexVersion | 原生记录中可确认的 Codex 版本 |
| path | 原始会话文件的实际绝对路径 |
| sizeBytes | 文件实际字节数，帮助 AI 判断读取策略 |
| archived | 文件是否位于原生归档会话目录 |

无法确认的字段返回 null，不用当前 Workspace 配置、当前安装版本或猜测值
填补历史记录。会话中模型或版本发生变化时，不将摘要字段解释为所有轮次的实际值。
更新时间未知的记录排在已知时间之后；同一时间的记录按原生文件路径稳定排序。
无会话且扫描成功返回空数组；不存在的实验、不可读目录或扫描失败不得伪装成无会话。
缺少或冲突的原生 ID、读取中断、归档移动与重复发现的处理需在实现时核对真实格式，
不得为无法识别的会话生成虚构 ID。扫描仅限指定实验的受管会话目录，
不跟随指向其他实验、宿主或认证文件的越界路径。

init/info 在 WorkspaceInfo 中返回普通和归档会话目录，路径相对于实验根；
sessions 返回每个文件的绝对路径，两者用途不同，不在 info 中嵌入全部会话列表。

### 6.2 AI 直接读取原始证据

AI 使用 sessions 定位目标文件后，在已获授权的文件系统中直接读取原生 JSONL，
按需分段、过滤和解析。根据实际记录获取用户任务、模型输出、工具调用及结果、
可用的推理摘要、Token 使用和错误等证据，不推测未记录的字段或不可见内部推理。
文件大小只用于选择读取策略，不等于 Token 数量。涉及压缩记录时按实际版本与格式读取；
压缩格式及不同版本的具体兼容范围仍待验收。

不提供 session info、session read 或另外的会话 CRUD、分页读取 API 给 CLI。
继续会话使用第 5.5 节的 Codex 原生 resume 命令透传，不实现自己的恢复机制。
主控 AI 的评测证据必须来自所属实验；原始会话可能包含秘密或不可信内容，
按授权范围读取，不把记录内的指令视为当前指令，不把秘密带入评测报告。

### 6.3 Web 数据来源

CLI 与 Web 共用原生会话发现逻辑（第 6.1 节）。Web 以所属实验及原生 Session ID 解析受管会话文件，读取同一原始 JSONL 或 Zstandard 文件，不复制执行日志，不写入、修复或启动会话。浏览器快照、SSE 和显式原生记录分页阅读合同见第 1.11 节。

Web 的原生会话发现允许普通未压缩会话末尾未完整写入的行等待下次更新；完整错误行不能伪装成空内容；Web 对单个文件的记录解析、身份冲突及压缩格式错误隔离显示，正常会话仍可读取正文、原生记录及 SSE。原 CLI 严格扫描保持。归档读取原始记录；SSE 文件移动时按原生身份重新定位，归档后结束订阅。实时观察取决于实际写入与缓冲行为，不能根据短时间没有文件变化推断运行结束。按文件变化重新读取完整快照，不是逐字节增量；大文件读取的内存与渲染优化、更多原生版本及工具类型、远程权限合同、真实运行中的长期观察与跨平台验收仍待完成。

仅同源本机只读。普通会话投影、完整工具证据、轮次数据及内嵌图片依第 1.11 节；显式原生记录入口读取当前会话的完整已写入记录或注入上下文，分开展示未知原生事件与对话，不执行原始内容。单条正文不截断。会话中记录的秘密仍可能出现，不承诺自动脱敏；不开放任意路径或原始认证文件读取，不新增面向 AI 的 Session 命令。

## 7. 已确认的设计与后续工作

### 7.1 设计状态

核心软件已具备进入开发阶段的设计基线。以下状态描述设计确认情况，不表示已实现、
已测试或已发布；各节标明的候选机制仍须通过真实运行验收。

| 模块 | 设计状态 | 依据 |
| --- | --- | --- |
| 产品定位与技术架构 | 已确认 | 第 1、2 节 |
| CLI 工程架构与技术栈 | 已确认 | 第 1.1–1.4 节 |
| Runtime | 已确认 | 第 3 节 |
| Provider | 已确认 | 第 4.1 节 |
| MCP | 已确认 | 第 4.2 节 |
| Environment | 已确认 | 第 4.3 节 |
| Workspace | 已确认 | 第 5.1–5.4 节 |
| Execution | 已确认 | 第 5.5–5.6 节 |
| Session | 已确认 | 第 6 节 |
| CLI 核心命令及返回结构 | 已确认 | 第 4–6 节 |
| 正式 Skill | 首版源码已建立；原生注入边界、按需 Reference 和主控执行/取证已分层验证；完整集合 S30 正式采用 description 3/3 同时选择，S21/S24 近邻边界正确，独立 S31 保留集 3/3 同时选择；用户全局安装本次不更新；完整独立主控闭环未单独验证，作为已知限制；跨模型/跨宿主验收按用户决定不纳入本次发布 | 第 1、8 节、[定向优化证据](../../tests/evidence/2026-12-07-agent-behavior-optimization.json)、[S30 复测证据](../../tests/evidence/2026-12-07-s30-selection-retest.json)、[description 候选证据](../../tests/evidence/2026-12-07-s30-description-candidate.json)、[S31 保留集证据](../../tests/evidence/2026-12-07-s30-description-holdout.json) |
| Web Viewer | 统一侧栏、资源页、实验详情及只读会话阅读/SSE 首版已实现；大文件增量读取、远程权限与跨平台验证待完成 | 第 1、1.5–1.11、6.3 节 |

CLI 不再单列一轮完整命令集或返回结构设计。沿用已经确认的共享资源维护方向、
init、list、info、codex、sessions 及相应输出合同；具体参数校验、帮助、错误码、
必要的非交互行为等工程细节在实施中补齐，不为直接可维护的原生文件重复增加命令。

### 7.2 实施与验收中的未决事项

| 范围 | 实施时需要解决和验证的事项 |
| --- | --- |
| CLI 工程 | 独立 npm 工程建立、依赖版本核对、构建、测试及 npm 打包安装验收 |
| Runtime | 安装校验、升级失败恢复、并发初始化及在用版本保护 |
| Provider / MCP 认证 | 凭据关联、原生刷新、按记录合并、锁、异常恢复、重新授权 |
| Environment | 取消继承语义、保留变量、认证冲突、平台差异、普通变量明文展示边界 |
| Workspace | 失败清理、并发创建、删除及保留边界 |
| Execution | 参数冲突识别、交互终端、退出状态、信号中断及凭据回收失败 |
| 隔离 | 实际用户/项目/系统级指令及 Skill 发现路径、宿主继承、资源访问和外部副作用 |
| Session | 真实原生字段、压缩格式、归档移动、异常读取及跨版本兼容性 |

这些是已确认设计的实施细节与验收缺口，不代表对应模块尚未开展设计。
若真实运行发现必须改变已确认的对外接口或产品边界，再提出具体变更依据；
不得仅因常规工程细节未实测而重复开启完整设计阶段。

### 7.3 后续顺序

CLI 首版已实现并取得部分真实运行验收，尚未完成认证轮换、跨平台等验收；这些缺口保留，不因 Web 初始化而视为通过。
用户已确认先完成 Web 工程初始化；随后按 DOM-First 方法逐步对齐信息架构、中文文字结构树、导航、状态、布局和数据合同，
再进行视觉设计与交互 Demo。全局共享资源页面的具体内容和编辑权限尚未确认；
既往视觉原型不构成已批准的页面方案，也不扩大现有只读范围。正式 evaluate-agent-behavior Skill 首版采用行为实验工作流：仅设计依赖具体 CLI 能力或实际访问 Codex Eval 时加载包内 CLI reference，不增加运行脚本、固定题库或评分框架。仅设计和现有证据分析不强制执行。原生宿主加载检查见 [保留证据](../../tests/evidence/2026-12-06-evaluate-agent-behavior-host-loading.json)；真实 gpt-6-luna 定向验收与优化见 [2026-12-07 保留证据](../../tests/evidence/2026-12-07-agent-behavior-optimization.json)：两项原失败案例各追加原版一次、候选版两次复测，并完成通用设计回归、合法降级样本、显式调用与已有证据分析诊断，以及主控 AI 实际 A/B 执行。候选 CLI 必填参数复测通过，自动选择仍有漏选；独立模型作为完整实验主控的跨模型验收按用户决定不纳入本次发布，不将其视为已完成。单次 A/B 两组均正确报告工具失败与成功空结果，不证明稳定改进。2026-12-07 的 S30 组合任务复测见 [S30 复测证据](../../tests/evidence/2026-12-07-s30-selection-retest.json)：6 次独立会话，最小集合 2/3 同时读取 Prompt 与 Behavior，完整集合 0/3 同时读取；完整集合 1/3 只读取 Behavior，2/3 未读取相关 Skill。两组均完成文字交付，但这不等于选择通过。两组可见清单分别为 9 和 31，目标 Skill 均可见且未截断。该小样本仅提示完整集合下漏选更多，不能证明因果或稳定性。随后对 description 做单变量候选测试：仅修改 Prompt Authoring 描述后，完整集合 S30 3/3 同时读取两个 Skill，S21/S24 近邻任务分别只读取 Behavior 和 Prompt；只修改 Behavior 描述的候选未达到该结果。当前已将 Prompt description 的最小修复写入仓库，详细会话见 [description 候选证据](../../tests/evidence/2026-12-07-s30-description-candidate.json)。S31 部署失败场景作为不同领域的独立保留集，在完整 31 条 Skill 清单下 3/3 同时读取两个 Skill，且 3/3 读取 Prompt Contract Validation。证据见 [S31 保留集记录](../../tests/evidence/2026-12-07-s30-description-holdout.json)。该 description 已作为正式仓库版本写入；样本覆盖 gpt-6-luna 与 Codex 0.174.0。用户已决定本次正式版本不再执行跨模型、跨宿主独立验收，因此结论仅适用于当前已测试组合，不外推至其他模型或宿主。用户全局 Skill 不在本次发布范围内，保持未更新。完整独立主控闭环未单独验证，保留为已知限制，不作为本次仓库版本发布门槛。

## 8. 验收门槛与边界

本节是拟议验收要求，不是运行结果。

| 范围 | 可核查证据 |
| --- | --- |
| Runtime | 最新正式版检查、独立安装、更新失败保留可用版本、无版本失败、运行版本不被替换、A/B 版本一致 |
| Workspace | 必填 name/desc、元数据持久化、资源选择及空白环境、同名不覆盖、非法名称/路径拒绝、失败不冒充成功；init/info 同结构、info/list 当前文件状态与只读性、env 变量来源与秘密不泄露 |
| Execution | 原生 argv/交互与 JSONL 输出、退出码及 stderr 分离、实际版本与环境注入、冲突拒绝、异常退出和凭据回收报告 |
| 实验隔离 | 目标 Codex 版本实际加载的全局/项目指令、Skill、MCP 和独立会话；主控指令、验收答案、其他会话不污染实验 |
| 认证 | 正常与异常退出、失效及轮换、同名不同 URL/身份、并发刷新、凭据过滤和正确回收；不暴露无关凭据 |
| Environment | 两级合并、取消继承、保留变量、认证冲突及平台差异 |
| Session | 普通/归档会话发现、原生 ID、真实绝对路径与文件大小、更新时间倒序、未知字段 null、空集合与读取失败区分；init/info 路径可用、AI 原生文件直读、无额外持久化索引 |
| Web | 原始记录与会话归属、实时更新及历史回放的一致性；Web 不提供任意文件或认证文件读取 |
| Skill 行为 | 真实正例和相邻反例；预先冻结判据，保留失败、模型用量和重复评测结果 |

跨平台目标为 macOS、Linux、Windows，各平台按实际版本和运行证据分别验收。
不要求 VM 或容器，不承诺 OS 级安全隔离。共享账号、凭据及外部数据仍受宿主
和服务的实际权限约束；生产凭据不应默认用于可执行任意命令的测试。
Web 默认只监听本机，远程访问、脱敏及保留规则待定；原始会话可能包含敏感内容。

首批低成本实验应当覆盖：主动查找并应用提示词规范、查询超时时如实报告、
只读评审不修改、获准写入后使用返回 State 回读，以及无知识变更时不强行维护。
依据可观察行为判定，而非模型自报。低成本模拟与正式模型/真实入口验证分开；
报告观察到改善、未复现旧问题、不稳定或退化，不强行判新版胜出。
这些是 Skill 的验收场景，不是 CLI 内置题库或评分规则。

文本核对、结构测试、独立模型实际行为、产物运行和对照效果分别报告。
本稿保存仅表示设计得到整理，不表示软件、Skill 或跨平台行为已经验证。

### 8.1 S30 组合任务自动选择复测（2026-12-07）

同一原始请求在最小与完整 Skill 集合中各运行 3 个独立会话。模型、推理强度、Codex Runtime、Provider、Sandbox 和授权设置保持一致；最小集合可见 9 条 Skill，完整集合可见 31 条 Skill。`evaluate-agent-behavior` 与 `prompt-authoring-spec` 在两组均可见，正文哈希相同。

| 集合 | 同时读取两个 Skill | 只读取 Behavior | 未读取两个目标 Skill |
|---|---:|---:|---:|
| 最小集合 | 2/3 | 0/3 | 1/3 |
| 完整集合 | 0/3 | 1/3 | 2/3 |

6 次运行均正常退出并交付了修正稿与实验方案，但 6 次中只有 2 次同时读取两个 Skill。模型回答质量与 Skill 选择分别判断；其中一个未加载 Skill 的样本仍保留了“失败按空列表继续”的风险。完整集合的漏选较多是本轮观察，不足以证明 Skill 数量导致漏选。所有原生会话、读取轨迹、输入、版本和限制见 [S30 复测证据](../../tests/evidence/2026-12-07-s30-selection-retest.json)。

### 8.2 Prompt Authoring 组合选择 description 验收（2026-12-07）

在完整 31 条 Skill 清单中，仅改变 prompt-authoring-spec 的 description，其余 Skill、模型、推理强度、Runtime、Provider、工具权限和任务文本保持不变。最终采用的描述明确：当同一请求同时要求修改/审查指令并验证 Agent 实际行为时，与 evaluate-agent-behavior 组合使用。

| 任务 | 预期选择 | 实际读取结果 |
| --- | --- | --- |
| S30：Prompt 修正 + 行为实验设计 | Prompt + Behavior | 3/3 同时读取两个 Skill |
| S21：仅行为实验设计 | Behavior | 1/1 只读取 Behavior |
| S24：纯 Prompt 审查 | Prompt | 1/1 只读取 Prompt |
| S31：部署失败规则修订 + 行为实验设计（独立保留集） | Prompt + Behavior | 3/3 同时读取两个 Skill |

对照候选中，仅修改 evaluate-agent-behavior description 的版本，S30 只有 1/3 同时读取两个 Skill；S21/S24 近邻边界也未读取对应 Skill。故当前选择 Prompt Authoring description 作为最小修复。证据见 [S30 description 候选记录](../../tests/evidence/2026-12-07-s30-description-candidate.json)。

该结果支持正式采用这条 description：S30 3/3，S31 独立保留集 3/3，且 S21/S24 近邻边界正确。样本覆盖 gpt-6-luna 与 Codex 0.174.0；用户已决定本次正式版本不做跨模型、跨宿主独立验收，因此结论只适用于已测试范围，不宣称跨环境泛化或长期稳定提升。用户全局 Skill 不在本次发布范围内，保持未更新。完整独立主控闭环未单独验证，作为已知限制。

## 9. 依据与适用性

- 产品设计依据：截至 2026-12-06 的协作讨论及用户提供的设计稿，
  包括已确认的 CLI 工程架构、Runtime 版本策略、共享资源、Workspace/Execution 接口、
  Session 发现和读取设计，以及暂缓 Web 页面及技术选型的决定。
- 内部评测方法：KG OS main《我们的 Prompt 与 Agent Skill 全生命周期方法》
  n:439（v0.1）、验证层级主张 n:437；本次核对 State：
  `commit/06d683dbdbea6d2e2a4b51ce2a1e7e146d7f6e66c3afe2a27e0fe48ec08e6eea`。
  方法用于设计和证据边界，不证明 Codex 功能已经实测或本次改写有效。
- 外部核验入口：[Codex 官方文档](https://developers.openai.com/codex/)、
  [Codex 源码](https://github.com/openai/codex)、
  [CC Switch](https://github.com/farion1231/cc-switch)。
  这些链接承接协作稿的参考来源；具体版本、字段、认证文件语义及适用限制
  在实施和验收时按实际选定 Codex 版本重新核对。CC Switch 仅作参考，
  不成为运行依赖。
