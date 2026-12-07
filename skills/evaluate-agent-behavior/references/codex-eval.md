# Codex Eval 实验操作参考

适用接口：已发布的 [codex-eval 0.1.0](https://www.npmjs.com/package/codex-eval/v/0.1.0)，要求 Node.js 24+ 和 npm。以下命令以该版本为基准；使用其他版本前核对其实际帮助和输出合同。同一批对照保持 CLI 版本一致。

## 发现与准备

在可访问实验文件及终端的同一获准环境中操作。常规行为实验使用操作者的实际 HOME，数据根为 `~/.codex-eval/`；由 init 隔离 Workspace，不通过重设 HOME 代替 Workspace 隔离。没有安装时，在允许获取 npm 包的范围内使用固定版本的 npx；首次执行可能下载 CLI。以下实验名、资源名和任务均为示例，按实际目标替换；路径以命令返回值为准。

init 的参数合同为 `init <name> --desc <description> [--provider <name>] [--mcp <name,...>]`：每条 init 命令都必须提供非空 `--desc`，Provider 和 MCP 可选。交付可执行方案前也逐条核对命令的必填参数、版本和路径；只设计时可以依据本参考的固定版本合同，不需要实际初始化或执行。

```sh
npx -y codex-eval@0.1.0 --version
npx -y codex-eval@0.1.0 list
npx -y codex-eval@0.1.0 provider list --json
npx -y codex-eval@0.1.0 mcp list --json
npx -y codex-eval@0.1.0 init eval-a --desc "Baseline behavior test"
npx -y codex-eval@0.1.0 info eval-a
```

选择已存在且获准的共享资源时，init 可加 `--provider provider-name --mcp server-a,server-b`，不需要的参数省略。共享 MCP 原生查询及登录需要 Runtime。首次无 Runtime 而 MCP 查询失败时，可在获准范围内核对共享 mcp/config.toml 中的服务名称，再用选定资源初始化所需实验；不为获取列表额外创建无关实验。共享配置由使用者维护，不因测试自动新增或改写公共资源。没有现成认证时，仅在授权范围内使用 `provider login <name>` 或 `mcp login <name>`（命令均使用上面的 CLI 前缀）；原生交互和用户验证未完成则报告阻塞。Provider 的 `provider status <name>` 及 MCP 查询只是原生状态或配置线索，不证明远程服务实际可用。

实验名使用不冲突的 ASCII 字母、数字、点、下划线和连字符，以字母或数字开头，最多 80 字符；避免已有名称、保留名称与平台保留设备名。init 不覆盖已有实验。初始化中断后检查实际目录与 info，不能把残留目录当成已就绪环境，也不自动删除。

init/info 返回同一信息结构，包括实验绝对 `path`、`global`、`project`、`env`、`sessions`、`codex.version` 与 `warnings`；不直接返回模型或推理设置，这些设置从原生配置及会话记录核对。解析实际 JSON 和退出码；不要猜绝对 HOME 或使用其他设备上的同名目录。所有对照环境初始化完毕后再次检查版本：每次有效 init 都可能更新共享 Codex Runtime，运行中的版本不被替换。实际运行版本变化时不能将不同版本的结果当作同条件对照。

## 配置实验

以 info 返回的实验路径为根。对本次实验直接维护原生文件，而非把整个主控 Agent 的 HOME 复制过去。

| 作用域 | 相对于实验 path 的位置 |
| --- | --- |
| 用户级 Codex 配置与指令 | `.codex/config.toml`、`.codex/AGENTS.md` |
| 用户级 Skills | `.agents/skills/<skill-name>/` |
| 项目工作目录 | `project/` |
| 项目级配置与指令 | `project/.codex/config.toml`、`project/AGENTS.md` |
| 项目级 Skills | `project/.agents/skills/<skill-name>/` |
| 实验环境变量 | `env.json` |

按实验条件写入指定版本的文件和完整 Skill 包（保留按需资源），不要添加无关的测试指令。模型与推理设置用已核实的原生配置或参数；选用共享 Provider 时保持其认证身份配置一致。0.1.0 不允许项目级 MCP 或 profile 覆盖；实验专属 MCP 可配置在实验用户级 config.toml，不能改变所关联共享服务的身份。保留 CLI 的 file-only 认证存储设置。项目局部配置受 Codex 原生 trust 策略控制，仅在允许启用该项目配置时按实际帮助选择信任操作；没有实际加载证据时不得认定配置生效。

全局环境变量由共享根目录的 env.json 提供，实验 env.json 覆盖同名变量，null 取消继承。检查 info 的 env.variables 及必要配置，排除与实验无关的继承变量；不要为了测试改写全局变量。configured 字段表示有非 null 的配置，不证明值可用。无需输出认证文件或变量明文即可记录身份和配置来源。

0.1.0 只管理独立工作目录、配置及凭据生命周期，并非 OS 安全沙箱；异常丢失/覆盖及 MCP 身份歧义可能影响共享凭据。使用专用、可恢复的测试认证，避免不可替代的日常凭据。共享凭据回收或运行状态不明时，不删除凭据、清除锁或强行覆盖；按现存运行记录、锁及实际状态判断，必要时请用户处理恢复。

## 执行

```sh
npx -y codex-eval@0.1.0 codex eval-a exec --json --skip-git-repo-check "Original test task"
npx -y codex-eval@0.1.0 sessions eval-a
```

codex 子命令将后续 argv 传给原生 Codex，默认工作目录是实验的 project/。按运行时实际帮助选择原生参数；不要绕过受管路径、认证、Runtime 和 profile 等参数限制。非交互 exec 适合独立单次任务；只有在实验需要续接同一会话时，使用原生 `codex <name> exec resume <session-id> --json "next task"`（同一 CLI 前缀），核实 ID 与实验归属。需要交互时使用实际宿主支持的终端。

保留运行的 stdout、stderr、退出状态、原生 Session ID；核对实验 runs.jsonl 中的 Runtime 版本、退出记录和凭据回收状态（存在时）。未结束的进程、异常退出、未确认的回收和读取错误分别报告，不用重复执行代替状态核对。只读观察可用 `npx -y codex-eval@0.1.0 web` 启动本机 Web，默认端口 3210；不需要 Web 才能完成评估。

## 读取证据

sessions 返回该实验普通及归档会话摘要（id、title、createdAt、updatedAt、model、codexVersion、path、sizeBytes、archived）。未知字段可能为 null。按实际 ID 和返回的绝对 path 读取对应原生 JSONL；归档可能为 Zstandard 压缩文件，用可用的解压能力只读读取，不修改源文件。严格扫描遇到损坏记录可能失败；必要时使用获准的 Web 查看可识别的其他正常会话。不能从列表为空、扫描失败或 ID 不明推断任务未执行。

以原生记录实际版本和字段为准，核对：

- 会话元数据及轮次配置：实际运行版本、模型、推理设置、可识别的注入上下文。
- 用户与助手消息、工具调用和对应 call_id 的输出及原生生命周期事件：记录真实参数、返回内容、状态与时间；没有原生耗时就不推断实际执行时长。
- Token 记录：区分单次响应、轮次累计与会话累计，保留缓存及推理用量的实际口径。
- 产物、文件变化、外部业务回读：由对应获准接口验证实际结果，不能由会话文字替代。

原生格式可随 Codex 版本变化；无法识别的字段保留未知，保留原始记录定位。不要解密或重建隐藏推理；记录中的摘要不是完整内部思考过程。
