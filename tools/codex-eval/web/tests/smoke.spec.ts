import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, appendFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

let server: ChildProcess;
let closed: Promise<unknown>;
let base: string;
let home: string;
const stamp = "2026-12-06T12:00:00.000Z";

async function fixture(name: string, records: { id: string; nativeName: string | null; firstUserMessage?: string; archived?: boolean }[] = []) {
  const workspace = path.join(home, ".codex-eval", name);
  await mkdir(path.join(workspace, "project"), { recursive: true });
  await mkdir(path.join(workspace, ".codex"), { recursive: true });
  await writeFile(path.join(workspace, "workspace.json"), JSON.stringify({
    name, desc: "Synthetic browser test", createdAt: stamp, provider: null, mcp: [],
  }));
  const database = new DatabaseSync(path.join(workspace, ".codex", "state_5.sqlite"));
  database.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, history_mode TEXT NOT NULL, name TEXT, title TEXT NOT NULL, first_user_message TEXT NOT NULL, preview TEXT NOT NULL)");
  const insert = database.prepare("INSERT INTO threads (id,history_mode,name,title,first_user_message,preview) VALUES (?,?,?,?,?,?)");
  for (const record of records) {
    const firstUserMessage = record.firstUserMessage ?? "合成首条用户消息 " + record.id;
    insert.run(record.id, "paginated", record.nativeName, firstUserMessage, firstUserMessage, firstUserMessage);
    const dir = path.join(workspace, ".codex", record.archived ? "archived_sessions" : "sessions");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, record.id + ".jsonl"), JSON.stringify({
      timestamp: stamp, type: "session_meta",
      payload: { id: record.id, title: firstUserMessage, timestamp: stamp, cli_version: "0.174.0" },
    }) + "\n");
  }
  database.close();
}

test.beforeAll(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "codex-eval-sidebar-browser-"));
  await fixture("prompt-test", [
    { id: "00000000-0000-4000-8000-000000000001", nativeName: "提示词验证" },
    { id: "00000000-0000-4000-8000-000000000002", nativeName: "历史验证", archived: true },
  ]);
  await fixture("skills-test", [{ id: "00000000-0000-4000-8000-000000000003", nativeName: "技能验证" }]);
  await fixture("exec-test", [{ id: "00000000-0000-4000-8000-000000000004", nativeName: null, firstUserMessage: "下面是一条给 Agent 执行的 Prompt：请执行测试，不要把这句话当作会话名称。" }]);
  await fixture("empty-test");
  const providerRoot = path.join(home, ".codex-eval", "providers");
  for (const name of ["personal", "testing", "custom"]) await mkdir(path.join(providerRoot, name), { recursive: true });
  await writeFile(path.join(providerRoot, "personal", "config.toml"), 'model_provider = "openai"\nforced_login_method = "chatgpt"\n');
  await writeFile(path.join(providerRoot, "personal", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "SYNTHETIC_BROWSER_ACCESS" } }));
  await writeFile(path.join(providerRoot, "testing", "config.toml"), 'model_provider = "openai"\nforced_login_method = "chatgpt"\n');
  await writeFile(path.join(providerRoot, "custom", "config.toml"), 'model_provider = "custom"\n[model_providers.custom]\nname = "Custom"\nbase_url = "https://api.example.com/v1"\nwire_api = "responses"\nenv_key = "CUSTOM_API_KEY"\n');
  await writeFile(path.join(home, ".codex-eval", "env.json"), JSON.stringify({ CUSTOM_API_KEY: "SYNTHETIC_BROWSER_KEY" }));
  const mcpRoot = path.join(home, ".codex-eval", "mcp");
  await mkdir(mcpRoot, { recursive: true });
  await writeFile(path.join(mcpRoot, "config.toml"), [
    '[mcp_servers.notion]', 'url = "https://mcp.notion.com/mcp"', 'enabled = true', 'oauth_client_id = "synthetic-client"',
    '[mcp_servers.github]', 'url = "https://mcp.example.com/github"', 'oauth_client_id = "synthetic-github"',
    '[mcp_servers.kgos]', 'url = "https://mcp.example.com/SYNTHETIC_MCP_PATH"', 'bearer_token_env_var = "KGOS_API_KEY"',
    '[mcp_servers.filesystem]', 'command = "npx"', 'args = ["SYNTHETIC_MCP_ARG"]',
    '[mcp_servers.fetch]', 'url = "https://mcp.example.com/mcp"', 'enabled = false',
  ].join("\n") + "\n");
  await writeFile(path.join(mcpRoot, ".credentials.json"), JSON.stringify({ synthetic: {
    server_name: "notion", server_url: "https://mcp.notion.com/mcp", client_id: "synthetic-client", access_token: "SYNTHETIC_MCP_ACCESS"
  } }));
  await writeFile(path.join(home, ".codex-eval", "env.json"), JSON.stringify({ CUSTOM_API_KEY: "SYNTHETIC_BROWSER_KEY", KGOS_API_KEY: "SYNTHETIC_MCP_KEY", LOG_LEVEL: "SYNTHETIC_LOG_VALUE", EMPTY_VALUE: "", BLANK_VALUE: "  ", VERY_LONG_ENVIRONMENT_VARIABLE_NAME_FOR_NARROW_SCREEN_VALIDATION: "SYNTHETIC_LONG_VALUE" }));
  const sample=path.join(home,".codex-eval","prompt-test");
  await writeFile(path.join(sample,".codex","config.toml"),'model = "gpt-demo"\nmodel_reasoning_effort = "high"\n[mcp_servers.mock-service]\ncommand = "node"\nargs = ["SYNTHETIC_ARG"]\n');
  await writeFile(path.join(sample,".codex","AGENTS.md"),"# Global browser instruction\nEvidence first.");
  for(const [n,body] of [["skill-one","# First skill\nFirst body."],["skill-two","# Second skill\nSecond body."]]){
    const dir=path.join(sample,".agents","skills",n);await mkdir(dir,{recursive:true});await writeFile(path.join(dir,"SKILL.md"),body);
  }
  await writeFile(path.join(sample,"env.json"),JSON.stringify({LOG_LEVEL:"SYNTHETIC_OVERRIDE",CUSTOM_API_KEY:null,LOCAL_ONLY:"SYNTHETIC_LOCAL"}));
  const activeSession=path.join(sample,".codex","sessions","00000000-0000-4000-8000-000000000001.jsonl");
  const sessionRows=[
    {type:"turn_context",payload:{model:"gpt-demo"}},
    {type:"response_item",payload:{type:"message",role:"user",content:[{type:"input_text",text:"请核对测试资料。"}]}},
    {type:"response_item",payload:{type:"reasoning",summary:[{type:"summary_text",text:"先核对原生记录。"}],encrypted_content:"HIDDEN_BROWSER_REASONING"}},
    {type:"response_item",payload:{type:"function_call",name:"read_file",call_id:"demo-call",arguments:'{"path":"example.txt"}'}},
    {type:"response_item",payload:{type:"function_call_output",call_id:"demo-call",output:"模拟工具结果"}},
    {type:"response_item",payload:{type:"message",role:"assistant",content:[{type:"output_text",text:"模拟资料核对完成。"}]}},
    {type:"event_msg",payload:{type:"task_complete"}},
  ];
  await appendFile(activeSession,sessionRows.map(r=>JSON.stringify({timestamp:stamp,...r})).join("\n")+"\n");
  const evidenceSession=path.join(home,".codex-eval","skills-test",".codex","sessions","00000000-0000-4000-8000-000000000003.jsonl");
  const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const completeLong="完整证据内容 ".repeat(6000)+"BROWSER_FULL_END";
  const use={input_tokens:300,output_tokens:80,total_tokens:380,cached_input_tokens:100,reasoning_output_tokens:15};
  const evidenceRows=[
    {type:"response_item",payload:{type:"message",role:"developer",content:[{type:"input_text",text:"SYNTHETIC_DEVELOPER_CONTEXT"}]}},
    {type:"response_item",payload:{type:"message",role:"user",content:[{type:"input_text",text:"SYNTHETIC_AGENTS_CONTEXT"}],internal_chat_message_metadata_passthrough:{content_item_kinds:["agents_md.instructions"],content_item_metadata:[{provenance:{type:"agents_md"}}]}}},
    {type:"turn_context",payload:{turn_id:"browser-turn",model:"gpt-evidence",effort:"high"}},
    {type:"response_item",payload:{type:"message",role:"user",content:[{type:"input_text",text:"演示内嵌图片"},{type:"input_image",image_url:png}]}},
    {type:"response_item",payload:{type:"function_call",name:"exec_command",call_id:"browser-long-call",arguments:JSON.stringify({payload:completeLong})}},
    {type:"event_msg",payload:{type:"exec_command_begin",call_id:"browser-long-call",started_at_ms:1796545800000}},
    {type:"event_msg",payload:{type:"exec_command_end",call_id:"browser-long-call",completed_at_ms:1796545801250,duration:{secs:1,nanos:250000000},exit_code:7,status:"failed"}},
    {type:"response_item",payload:{type:"function_call_output",call_id:"browser-long-call",output:completeLong}},
    {type:"token_usage_record",payload:{turn_id:"browser-turn",response_id:"browser-response",usage:use,turn_token_usage:use,thread_token_usage:use}},
    ...Array.from({length:30},(_,i)=>({type:"unknown_native_type",payload:{index:i,marker:"RAW_RECORD_"+i}})),
  ];
  await appendFile(evidenceSession,evidenceRows.map(r=>JSON.stringify({timestamp:stamp,...r})).join("\n")+"\n");

  const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
  server = spawn(process.execPath, [cli, "web", "--port", "0"], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
    stdio: ["ignore", "pipe", "pipe"],
  });
  closed = once(server, "close");
  let stdout = "", stderr = "";
  server.stdout!.on("data", chunk => { stdout += chunk; });
  server.stderr!.on("data", chunk => { stderr += chunk; });
  await expect.poll(() => stdout.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0] ?? "", {
    message: "Web service must start: " + stderr, timeout: 10000,
  }).not.toBe("");
  base = stdout.match(/http:\/\/127\.0\.0\.1:\d+/)![0];
});

test.afterAll(async () => {
  if (server && server.exitCode === null && server.signalCode === null) server.kill("SIGTERM");
  if (closed) await closed;
  if (home) await rm(home, { recursive: true, force: true });
});

test("real workspace navigation, independent expansion, session selection and empty content", async ({ page, request }) => {
  const names = await (await request.get(base + "/api/workspaces")).json();
  expect(names).toEqual([{ name: "empty-test" }, { name: "exec-test" }, { name: "prompt-test" }, { name: "skills-test" }]);
  const sessions = await (await request.get(base + "/api/workspaces/prompt-test/sessions")).json();
  expect(sessions).toHaveLength(2);
  expect(sessions).toEqual(expect.arrayContaining([
    { id: "00000000-0000-4000-8000-000000000001", title: "提示词验证", archived: false },
    { id: "00000000-0000-4000-8000-000000000002", title: "历史验证", archived: true },
  ]));
  await page.goto(base);
  await expect(page.getByRole("heading", { name: "Codex Eval" })).toBeVisible();
  await expect(page.getByRole("button", { name: "设置", exact: true })).toHaveCount(0);
  await expect(page.getByRole("main", { name: "内容区" })).toBeEmpty();
  await page.getByRole("button", { name: "prompt-test", exact: true }).click();
  await expect(page.getByRole("button", { name: "prompt-test", exact: true })).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: "展开 prompt-test" }).click();
  await expect(page.getByRole("button", { name: "提示词验证" })).toBeVisible();
  await expect(page.getByRole("button", { name: "历史验证 归档" })).toBeVisible();
  await page.getByRole("button", { name: "展开 skills-test" }).click();
  await expect(page.getByRole("button", { name: "技能验证" })).toBeVisible();
  await page.getByRole("button", { name: "提示词验证" }).click();
  await expect(page.getByRole("button", { name: "提示词验证" })).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: "收起 skills-test" }).click();
  await expect(page.getByRole("button", { name: "技能验证" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "提示词验证" })).toBeVisible();
  await page.getByRole("button", { name: "展开 empty-test" }).click();
  await expect(page.getByText("暂无会话")).toBeVisible();
  await expect(page.getByRole("main", { name: "内容区" }).getByRole("heading", {name:"提示词验证",exact:true})).toBeVisible();
});

test("exec sessions display the native preview when no generated name exists", async ({ page }) => {
  await page.goto(base);
  await page.getByRole("button", { name: "exec-test", exact: true }).click();
  await page.getByRole("button", { name: "展开 exec-test" }).click();
  const row = page.getByRole("button", { name: /下面是一条给 Agent 执行的 Prompt/ });
  await expect(row).toBeVisible();
  await expect(row.locator(".nav-label")).toContainText("下面是一条给 Agent 执行的 Prompt");
  await expect(page.getByRole("button", { name: /未命名会话 · 00000000/ })).toHaveCount(0);
  const title = await row.locator(".nav-label").innerText();
  await row.click();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
});

test("sidebar can collapse and reopen by keyboard, retains selection and theme", async ({ page }) => {
  await page.goto(base);
  await page.getByRole("button", { name: "模型认证" }).click();
  await page.getByRole("button", { name: "收起侧边栏" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("navigation", { name: "主导航" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "展开侧边栏" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "收起侧边栏" })).toBeFocused();
  await expect(page.getByRole("button", { name: "模型认证" })).toHaveAttribute("aria-current", "page");
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  await page.setViewportSize({ width: 375, height: 667 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.getByRole("button", { name: "收起侧边栏" }).click();
  await expect(page.getByRole("heading", { name: "模型认证", exact: true })).toBeVisible();
});

test("failed and empty data remain distinct; retry recovers and session errors stay local", async ({ page }) => {
  await page.route("**/api/workspaces", route => route.fulfill({ status: 503, body: "{}" }));
  await page.goto(base);
  await expect(page.getByRole("alert")).toContainText("实验读取失败");
  await page.route("**/api/workspaces", route => route.fulfill({ status: 200, json: [] }));
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByText("暂无实验")).toBeVisible();
  await page.unroute("**/api/workspaces");
  await page.getByRole("button", { name: "刷新实验列表" }).click();
  await expect(page.getByRole("button", { name: "prompt-test", exact: true })).toBeVisible();
  await page.route("**/api/workspaces/prompt-test/sessions", route => route.fulfill({ status: 503, body: "{}" }));
  await page.getByRole("button", { name: "展开 prompt-test" }).click();
  await expect(page.getByRole("alert")).toContainText("会话读取失败");
  await page.unroute("**/api/workspaces/prompt-test/sessions");
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByRole("button", { name: "提示词验证" })).toBeVisible();
});

test("model authentication page reads real safe metadata and returns to selected row", async ({ page }) => {
  await page.goto(base);
  await page.getByRole("button", { name: "模型认证", exact: true }).click();
  await expect(page.getByRole("heading", { name: "模型认证", exact: true })).toBeVisible();
  const custom = page.getByRole("button", { name: /custom.*API Key/ });
  await expect(custom).toContainText("变量已配置");
  await expect(page.getByRole("button", { name: /personal.*ChatGPT/ })).toContainText("凭据已配置");
  await expect(page.getByRole("button", { name: /testing.*ChatGPT/ })).toContainText("未发现凭据");
  await custom.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "custom", exact: true })).toBeVisible();
  await expect(page.getByText("https://api.example.com/v1", { exact: true })).toBeVisible();
  await expect(page.getByText("CUSTOM_API_KEY", { exact: true })).toBeVisible();
  await expect(page.getByText("未验证", { exact: true })).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText("SYNTHETIC_BROWSER");
  await expect(page.getByRole("main").getByRole("button", { name: "模型认证" })).toBeFocused();
  await page.getByRole("main").getByRole("button", { name: "模型认证" }).click();
  await expect(custom).toBeFocused();
  await page.getByRole("main").getByRole("button", { name: "刷新" }).click();
  await expect(custom).toBeVisible();
  await page.getByRole("button", { name: "共享 MCP", exact: true }).click();
  await expect(page.getByRole("heading", { name: "共享 MCP", exact: true })).toBeVisible();
});

test("model authentication errors, empty list, refresh and mobile navigation", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.route("**/api/providers", route => route.fulfill({ status: 503, body: "{}" }));
  await page.goto(base);
  await page.getByRole("button", { name: "模型认证", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("模型服务读取失败");
  await page.route("**/api/providers", route => route.fulfill({ status: 200, json: [] }));
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByRole("heading", { name: "暂无模型认证" })).toBeVisible();
  await page.unroute("**/api/providers");
  await page.getByRole("main").getByRole("button", { name: "刷新" }).click();
  await expect(page.getByRole("button", { name: /custom.*API Key/ })).toBeVisible();
  await page.route("**/api/providers/custom", route => route.fulfill({ status: 404, body: "{}" }));
  await page.getByRole("button", { name: /custom.*API Key/ }).click();
  await expect(page.getByRole("alert")).toContainText("该模型服务已不存在");
  await page.unroute("**/api/providers/custom");
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByText("https://api.example.com/v1", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
});

test("shared MCP page renders real configuration, conditional fields and return focus", async ({ page }) => {
  await page.goto(base);
  await page.getByRole("button", { name: "共享 MCP", exact: true }).click();
  await expect(page.getByRole("heading", { name: "共享 MCP", exact: true })).toBeVisible();
  await expect(page.getByText("5 个服务")).toBeVisible();
  const notion = page.getByRole("button", { name: /notion.*OAuth/ });
  await expect(notion).toContainText("凭据已配置");
  await expect(page.getByRole("button", { name: /github.*OAuth/ })).toContainText("未发现凭据");
  await expect(page.getByRole("button", { name: /kgos.*Bearer Token/ })).toContainText("变量已配置");
  await expect(page.getByRole("button", { name: /filesystem.*STDIO/ })).toContainText("OAuth 不适用");
  await expect(page.getByRole("button", { name: /fetch.*认证方式未确认/ })).toContainText("已禁用");
  await notion.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "notion", exact: true })).toBeVisible();
  await expect(page.getByText("https://mcp.notion.com/mcp", { exact: true })).toBeVisible();
  await expect(page.getByText("匹配凭据存在", { exact: true })).toBeVisible();
  await expect(page.getByText("~/.codex-eval/mcp/.credentials.json", { exact: true })).toBeVisible();
  await expect(page.getByRole("main").getByRole("button", { name: "共享 MCP" })).toBeFocused();
  await page.getByRole("main").getByRole("button", { name: "共享 MCP" }).click();
  await expect(notion).toBeFocused();
  await page.getByRole("button", { name: /kgos.*Bearer Token/ }).click();
  await expect(page.getByText("KGOS_API_KEY", { exact: true })).toBeVisible();
  await expect(page.getByText("https://mcp.example.com/…", { exact: true })).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText("SYNTHETIC_MCP");
  await page.getByRole("main").getByRole("button", { name: "共享 MCP" }).click();
  await page.getByRole("button", { name: /filesystem.*STDIO/ }).click();
  await expect(page.getByText("npx", { exact: true })).toBeVisible();
  await expect(page.getByText("服务地址", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("main")).not.toContainText("SYNTHETIC_MCP");
  await page.getByRole("button", { name: "模型认证", exact: true }).click();
  await expect(page.getByRole("heading", { name: "模型认证", exact: true })).toBeVisible();
});

test("shared MCP empty and failure states, retry and mobile layout", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.route("**/api/mcp", route => route.fulfill({ status: 503, body: "{}" }));
  await page.goto(base);
  await page.getByRole("button", { name: "共享 MCP", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("MCP 服务读取失败");
  await page.route("**/api/mcp", route => route.fulfill({ status: 200, json: [] }));
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByRole("heading", { name: "暂无共享 MCP" })).toBeVisible();
  await page.unroute("**/api/mcp");
  await page.getByRole("main").getByRole("button", { name: "刷新" }).click();
  const notion = page.getByRole("button", { name: /notion.*OAuth/ });
  await expect(notion).toBeVisible();
  await page.route("**/api/mcp/notion", route => route.fulfill({ status: 404, body: "{}" }));
  await notion.click();
  await expect(page.getByRole("alert")).toContainText("该 MCP 服务已不存在");
  await page.unroute("**/api/mcp/notion");
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByText("https://mcp.notion.com/mcp", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
});

test("global environment page shows real safe names and distinguishes empty or blank values", async ({ page }) => {
  await page.goto(base);
  await page.getByRole("button", { name: "环境变量", exact: true }).click();
  await expect(page.getByRole("heading", { name: "环境变量", exact: true })).toBeVisible();
  const list = page.getByRole("main").getByLabel("环境变量列表");
  await expect(list.getByText("CUSTOM_API_KEY", { exact: true })).toBeVisible();
  await expect(list.getByText("KGOS_API_KEY", { exact: true })).toBeVisible();
  await expect(list.getByText("LOG_LEVEL", { exact: true })).toBeVisible();
  await expect(list.getByText("空字符串", { exact: true })).toBeVisible();
  await expect(list.getByText("仅空白", { exact: true })).toBeVisible();
  await expect(list.getByText("已配置", { exact: true })).toHaveCount(4);
  await expect(page.getByText("~/.codex-eval/env.json", { exact: true })).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText("SYNTHETIC_");
  await page.getByRole("main").getByRole("button", { name: "刷新" }).click();
  await expect(list.getByText("CUSTOM_API_KEY", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "共享 MCP", exact: true }).click();
  await expect(page.getByRole("heading", { name: "共享 MCP", exact: true })).toBeVisible();
});

test("environment page handles errors, empty state and long names on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.route("**/api/environment", route => route.fulfill({ status: 503, body: "{}" }));
  await page.goto(base);
  await page.getByRole("button", { name: "环境变量", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("环境变量读取失败");
  await page.route("**/api/environment", route => route.fulfill({ status: 200, json: [] }));
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByRole("heading", { name: "暂无全局环境变量" })).toBeVisible();
  await page.unroute("**/api/environment");
  await page.getByRole("main").getByRole("button", { name: "刷新" }).click();
  await expect(page.getByText("VERY_LONG_ENVIRONMENT_VARIABLE_NAME_FOR_NARROW_SCREEN_VALIDATION", { exact: true })).toBeVisible();
  expect(await page.getByRole("main").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
});


test("workspace detail shows scoped configuration, distinct skill files, and returns to the correct row",async ({page})=>{
  await page.goto(base);
  const requests:string[]=[];page.on("request",r=>{if(r.url().includes("/instructions/"))requests.push(r.url())});
  await page.getByRole("button",{name:"prompt-test",exact:true}).click();
  const main=page.getByRole("main",{name:"内容区"});
  await expect(main.getByRole("heading",{name:"prompt-test",exact:true})).toBeVisible();
  await expect(main.getByText("gpt-demo",{exact:true})).toBeVisible();
  expect(requests).toEqual([]);
  const global=main.getByRole("region",{name:"全局配置",exact:true});
  const agents=global.getByRole("button",{name:/AGENTS.md/});
  await agents.focus();await page.keyboard.press("Enter");
  await expect(main.getByText("# Global browser instruction\nEvidence first.",{exact:true})).toBeVisible();
  await main.getByRole("button",{name:"prompt-test",exact:true}).click();
  await expect(agents).toBeFocused();
  await global.getByRole("button",{name:/Skills/}).click();
  const first=main.getByRole("button",{name:/skill-one/});await first.focus();await page.keyboard.press("Enter");
  await expect(main.getByText("# First skill\nFirst body.",{exact:true})).toBeVisible();
  await main.getByRole("button",{name:"Skills",exact:true}).click();await expect(first).toBeFocused();
  await main.getByRole("button",{name:/skill-two/}).click();
  await expect(main.getByText("# Second skill\nSecond body.",{exact:true})).toBeVisible();
  await main.getByRole("button",{name:"Skills",exact:true}).click();await main.getByRole("button",{name:"prompt-test",exact:true}).click();
  await main.getByRole("button",{name:/MCP 服务/}).click();
  await expect(main.getByText("mock-service",{exact:true})).toBeVisible();
  await main.getByRole("button",{name:"prompt-test",exact:true}).click();
  await main.getByRole("button",{name:/环境变量/}).click();
  for(const label of ["全局继承","实验覆盖","实验新增","取消继承"])await expect(main.getByText(label,{exact:true}).first()).toBeVisible();
  await expect(main).not.toContainText("SYNTHETIC_");
  await page.getByRole("button",{name:"empty-test",exact:true}).click();
  await expect(main.getByRole("heading",{name:"empty-test",exact:true})).toBeVisible();
  await main.getByRole("region",{name:"项目配置",exact:true}).getByRole("button",{name:/config.toml/}).click();
  await expect(main.getByText("未发现该级 config.toml。",{exact:true})).toBeVisible();
});
test("workspace details recover from fetch failure and show narrow-screen instructions",async({page})=>{
  await page.setViewportSize({width:375,height:667});
  await page.route("**/api/workspaces/prompt-test",r=>r.fulfill({status:503,body:"{}"}));
  await page.goto(base);await page.getByRole("button",{name:"prompt-test",exact:true}).click();
  await expect(page.getByRole("alert")).toContainText("实验环境读取失败");
  await page.unroute("**/api/workspaces/prompt-test");
  await page.getByRole("button",{name:"重试",exact:true}).click();
  const main=page.getByRole("main");await expect(main.getByText("gpt-demo",{exact:true})).toBeVisible();
  await main.getByRole("region",{name:"全局配置",exact:true}).getByRole("button",{name:/AGENTS.md/}).click();
  await expect(main.getByText("# Global browser instruction\nEvidence first.",{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  expect(await main.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
});


test("session reader shows native messages, collapsible tool results, details, and live appends",async({page})=>{
  await page.goto(base);
  await page.getByRole("button",{name:"展开 prompt-test"}).click();
  await page.getByRole("button",{name:"提示词验证",exact:true}).click();
  const main=page.getByRole("main",{name:"内容区"});
  await expect(main.getByRole("heading",{name:"提示词验证",exact:true})).toBeVisible();
  await expect(main.getByText("请核对测试资料。",{exact:true})).toBeVisible();
  await expect(main.getByText("模拟资料核对完成。",{exact:true})).toBeVisible();
  await expect(main.getByText("模拟工具结果",{exact:true})).not.toBeVisible();
  await main.locator("summary").filter({hasText:"read_file"}).click();
  await expect(main.getByText("模拟工具结果",{exact:true})).toBeVisible();
  await main.getByRole("button",{name:"会话详情",exact:true}).click();
  await expect(main.getByRole("region",{name:"会话详情",exact:true})).toBeVisible();
  await expect(main.getByText("gpt-demo",{exact:true}).first()).toBeVisible();
  await expect(main).not.toContainText("HIDDEN_BROWSER_REASONING");
  await expect(main.getByText("实时观察",{exact:true})).toBeVisible();
  const active=path.join(home,".codex-eval","prompt-test",".codex","sessions","00000000-0000-4000-8000-000000000001.jsonl");
  const next=JSON.stringify({timestamp:"2026-12-06T12:01:00Z",type:"response_item",payload:{type:"message",role:"assistant",content:[{type:"output_text",text:"实时新增的模拟消息。"}]}});
  await appendFile(active,next.slice(0,45));
  await expect(main.getByText("末尾记录尚未完整写入，等待下一次更新。",{exact:true})).toBeVisible();
  await expect(main.getByText("实时新增的模拟消息。",{exact:true})).toHaveCount(0);
  await appendFile(active,next.slice(45)+"\n");
  await expect(main.getByText("实时新增的模拟消息。",{exact:true})).toBeVisible();
  await main.getByRole("button",{name:"最新消息",exact:true}).click();
  await expect(main.getByRole("button",{name:"暂停跟随",exact:true})).toHaveAttribute("aria-pressed","true");
  await page.getByRole("button",{name:"历史验证 归档"}).click();
  await expect(main.getByText("历史会话",{exact:true})).toBeVisible();
  await expect(main.getByRole("heading",{name:"暂无可展示的会话内容"})).toBeVisible();
  await expect(main.getByText("实时新增的模拟消息。",{exact:true})).toHaveCount(0);
});
test("session reader handles mobile, network failure and retry without showing a stale session",async({page})=>{
  await page.setViewportSize({width:375,height:667});
  await page.route("**/api/workspaces/prompt-test/sessions/00000000-0000-4000-8000-000000000001",r=>r.fulfill({status:503,body:"{}"}));
  await page.goto(base);
  await page.getByRole("button",{name:"展开 prompt-test"}).click();
  await page.getByRole("button",{name:"提示词验证",exact:true}).click();
  const main=page.getByRole("main");await expect(main.getByRole("alert")).toContainText("无法读取会话记录");
  await page.unroute("**/api/workspaces/prompt-test/sessions/00000000-0000-4000-8000-000000000001");
  await main.getByRole("button",{name:"重试",exact:true}).click();
  await expect(main.getByText("模拟资料核对完成。",{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await main.getByRole("button",{name:"会话详情",exact:true}).click();
  await expect(main.getByRole("region",{name:"会话详情",exact:true})).toBeVisible();
  expect(await main.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
});


test("session evidence reader exposes complete long output, native call fields, turn usage, images and raw pages",async({page})=>{
  await page.goto(base);
  const requests:string[]=[];page.on("request",r=>{if(r.url().includes("/records?"))requests.push(r.url())});
  await page.getByRole("button",{name:"展开 skills-test"}).click();
  await page.getByRole("button",{name:"技能验证",exact:true}).click();
  const main=page.getByRole("main");
  await expect(main.getByRole("heading",{name:"技能验证",exact:true})).toBeVisible();
  const img=main.getByAltText("原生记录中的内嵌图片 1",{exact:true});
  await expect(img).toBeVisible();
  await expect.poll(()=>img.evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const summary=main.locator("details.session-tool > summary").filter({hasText:"exec_command"});
  await summary.click();
  const tool=summary.locator("..");
  await expect(tool.getByText("browser-long-call",{exact:true})).toBeVisible();
  await expect(tool.getByText("1250 ms",{exact:true})).toBeVisible();
  await expect(tool.getByText("7",{exact:true})).toBeVisible();
  const completeLong="完整证据内容 ".repeat(6000)+"BROWSER_FULL_END";
  const codes=tool.locator(":scope > .session-tool-content > pre");
  await expect(codes).toHaveCount(2);
  expect(await codes.nth(0).textContent()).toBe(JSON.stringify({payload:completeLong}));
  expect(await codes.nth(1).textContent()).toBe(completeLong);
  await expect(main).not.toContainText("SYNTHETIC_DEVELOPER_CONTEXT");
  expect(requests).toHaveLength(0);
  await main.getByRole("button",{name:"会话详情",exact:true}).click();
  await main.locator(".session-turns > summary").click();
  await expect(main.getByText("browser-turn",{exact:true}).first()).toBeVisible();
  await expect(main.getByText("轮次累计 Token",{exact:true})).toBeVisible();
  await main.getByRole("button",{name:/查看注入上下文/}).click();
  const evidence=main.getByRole("region",{name:"原生记录阅读器",exact:true});
  await expect(evidence.locator("summary").filter({hasText:"开发者指令"})).toBeVisible();
  await evidence.locator("summary").filter({hasText:"开发者指令"}).click();
  await expect(evidence.getByText("SYNTHETIC_DEVELOPER_CONTEXT",{exact:true})).toBeVisible();
  await evidence.locator("summary").filter({hasText:"注入 AGENTS.md"}).click();
  await expect(evidence.getByText("SYNTHETIC_AGENTS_CONTEXT",{exact:true})).toBeVisible();
  await evidence.getByRole("button",{name:"全部原生记录",exact:true}).click();
  await expect(evidence.getByRole("button",{name:"下一页",exact:true})).toBeEnabled();
  await evidence.getByRole("button",{name:"下一页",exact:true}).click();
  const last=evidence.locator("details.session-evidence-record").last();
  await last.locator("summary").click();
  await expect(last.locator("pre")).toContainText("RAW_RECORD_29");
  await evidence.getByRole("button",{name:"上一页",exact:true}).click();
  await expect(evidence.getByRole("button",{name:"上一页",exact:true})).toBeDisabled();
  await main.getByRole("button",{name:"返回会话",exact:true}).click();
  await expect(main.getByRole("heading",{name:"技能验证",exact:true})).toBeVisible();
  await expect(main.getByText("演示内嵌图片",{exact:true})).toBeVisible();
});


test("session viewer reads beyond the former file and timeline caps",async({page})=>{
  const id="00000000-0000-4000-8000-000000000099";
  await fixture("large-session-test",[{id,nativeName:"大型会话测试",archived:true}]);
  const file=path.join(home,".codex-eval","large-session-test",".codex","archived_sessions",id+".jsonl");
  const full="x".repeat(8*1024*1024+1024)+"BROWSER_LARGE_END";
  const records=[
    {timestamp:stamp,type:"synthetic_large_record",payload:{text:full}},
    ...Array.from({length:2105},(_,i)=>({timestamp:stamp,type:"response_item",payload:{type:"message",role:"assistant",content:[{type:"output_text",text:"大型会话消息 "+(i+1)}]}})),
  ];
  await appendFile(file,records.map(r=>JSON.stringify(r)).join("\n")+"\n");
  await page.goto(base);
  await page.getByRole("button",{name:"展开 large-session-test"}).click();
  await page.getByRole("button",{name:/大型会话测试/}).click();
  const main=page.getByRole("main");
  await expect(main.getByRole("heading",{name:"大型会话测试",exact:true})).toBeVisible({timeout:15000});
  await expect(main.locator(".session-timeline article")).toHaveCount(2105);
  await expect(main.getByText("大型会话消息 2105",{exact:true})).toBeVisible();
  await main.getByRole("button",{name:"原生记录",exact:true}).click();
  const evidence=main.getByRole("region",{name:"原生记录阅读器",exact:true});
  const record=evidence.locator("details.session-evidence-record").filter({hasText:"synthetic_large_record"});
  await expect(record).toHaveCount(1);
  const text=await record.locator("pre").textContent();
  expect(JSON.parse(text??"").payload.text).toBe(full);
  await main.getByRole("button",{name:"返回会话",exact:true}).click();
  await expect(main.locator(".session-timeline article")).toHaveCount(2105);
});


test("empty credentials, damaged sibling sessions and namespaced MCP calls remain accurately visible",async({page})=>{
  const id="00000000-0000-4000-8000-000000000097";
  const badId="00000000-0000-4000-8000-000000000098";
  await fixture("review-accuracy-test",[{id,nativeName:"正常会话验收"},{id:badId,nativeName:"损坏会话验收"}]);
  const dir=path.join(home,".codex-eval","review-accuracy-test",".codex","sessions");
  const rows=[
    {type:"response_item",payload:{type:"message",role:"user",content:[{type:"input_text",text:"检查正常会话"}]}},
    {type:"response_item",payload:{type:"function_call",namespace:"mcp__kgos",name:"search",call_id:"review-kgos",arguments:"{}"}},
    {type:"response_item",payload:{type:"function_call_output",call_id:"review-kgos",output:"REVIEW_KGOS_RESULT"}},
    {type:"response_item",payload:{type:"function_call",namespace:"mcp__notion",name:"search",call_id:"review-notion",arguments:"{}"}},
    {type:"response_item",payload:{type:"function_call_output",call_id:"review-notion",output:"REVIEW_NOTION_RESULT"}},
    {type:"response_item",payload:{type:"message",role:"assistant",content:[{type:"output_text",text:"正常会话读取成功"}]}},
  ];
  await appendFile(path.join(dir,id+".jsonl"),rows.map(r=>JSON.stringify({timestamp:stamp,...r})).join("\n")+"\n");
  await appendFile(path.join(dir,badId+".jsonl"),"{bad}\n");
  const provider=path.join(home,".codex-eval","providers","empty-auth-review");
  await mkdir(provider,{recursive:true});await writeFile(path.join(provider,"config.toml"),'model_provider="openai"\nforced_login_method="chatgpt"\n');await writeFile(path.join(provider,"auth.json"),"{}");
  await page.goto(base);
  await page.getByRole("button",{name:"模型认证",exact:true}).click();
  const main=page.getByRole("main");
  const auth=main.getByRole("button",{name:/empty-auth-review/});
  await expect(auth).toContainText("配置异常");
  await expect(auth).not.toContainText("凭据已配置");
  await auth.click();await expect(main.getByText("凭据文件异常",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"展开 review-accuracy-test"}).click();
  const bad=page.getByRole("button",{name:/损坏会话验收.*读取异常/});await expect(bad).toBeVisible();await expect(bad).toBeDisabled();
  await page.getByRole("button",{name:"正常会话验收",exact:true}).click();
  await expect(main.getByText("正常会话读取成功",{exact:true})).toBeVisible();
  await expect(main.getByText("实时观察",{exact:true})).toBeVisible();
  for(const [name,result] of [["mcp__kgos__search","REVIEW_KGOS_RESULT"],["mcp__notion__search","REVIEW_NOTION_RESULT"]]){
    const summary=main.locator("details.session-tool > summary").filter({hasText:name});
    await expect(summary).toBeVisible();await summary.click();await expect(summary.locator("..").getByText(result,{exact:true})).toBeVisible();
  }
  await main.getByRole("button",{name:"原生记录",exact:true}).click();
  await expect(main.getByRole("region",{name:"原生记录阅读器",exact:true}).getByText(/1–7 \/ 7 条/)).toBeVisible();
  await main.getByRole("button",{name:"返回会话",exact:true}).click();
  await expect(main.getByText("正常会话读取成功",{exact:true})).toBeVisible();
});
