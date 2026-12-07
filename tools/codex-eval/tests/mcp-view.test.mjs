import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createWebApp } from "../dist/server/index.js";

const request = (app, route, options = {}) => app.request("http://127.0.0.1:3210" + route, {
  ...options, headers: { host: "127.0.0.1:3210", ...options.headers },
});
async function setup(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), "codex-eval-mcp-view-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = path.join(home, ".codex-eval");
  const dir = path.join(root, "mcp");
  const configFile = path.join(dir, "config.toml"), credentialFile = path.join(dir, ".credentials.json"), envFile = path.join(root, "env.json");
  return { root, dir, configFile, credentialFile, envFile, app: createWebApp(() => 3210, root) };
}
const record = (name, url, client = "client") => ({ server_name: name, server_url: url, client_id: client, access_token: "SYNTHETIC_ACCESS", refresh_token: "SYNTHETIC_REFRESH" });
const listOf = async app => {
  const res = await request(app, "/api/mcp"); assert.equal(res.status, 200); return res.json();
};
const detailOf = async (app, name) => {
  const res = await request(app, "/api/mcp/" + name); assert.equal(res.status, 200); return res.json();
};

test("shared MCP view reads actual native configuration without exposing secrets or running services", async t => {
  const { root, dir, configFile, credentialFile, envFile, app } = await setup(t);
  await mkdir(dir, { recursive: true });
  await writeFile(configFile, [
    '[mcp_servers.notion]', 'url = "https://mcp.notion.com/mcp"', 'enabled = true', 'oauth_client_id = "client"', 'scopes = ["read"]',
    '[mcp_servers.github]', 'url = "https://mcp.example.com/github"', 'oauth_client_id = "github-client"',
    '[mcp_servers.kgos]', 'url = "https://private-user:private-password@mcp.example.com/SYNTHETIC_PATH?key=SYNTHETIC_QUERY#SYNTHETIC_FRAGMENT"', 'bearer_token_env_var = "KGOS_API_KEY"',
    '[mcp_servers.filesystem]', 'command = "/SYNTHETIC_HOME/bin/npx"', 'args = ["SYNTHETIC_ARG"]', 'env = { KEY = "SYNTHETIC_STDIO_ENV" }',
    '[mcp_servers.unknown-command]', 'command = "/SYNTHETIC_HOME/custom-launcher"',
    '[mcp_servers.fetch]', 'url = "https://mcp.example.com/mcp"', 'enabled = false',
    '[mcp_servers.headers]', 'url = "https://mcp.example.com/mcp"', 'http_headers = { Authorization = "SYNTHETIC_HEADER" }', 'env_http_headers = { "X-Api-Key" = "HEADER_KEY" }',
    '[mcp_servers.static-headers]', 'url = "https://mcp.example.com/mcp"', 'http_headers = { Authorization = "SYNTHETIC_STATIC" }',
    '[mcp_servers.missing-var]', 'url = "https://mcp.example.com/mcp"', 'bearer_token_env_var = "MISSING_KEY"',
  ].join("\n") + "\n");
  await writeFile(credentialFile, JSON.stringify({ match: { ...record("notion", "https://mcp.notion.com/mcp"), scopes: ["read"] }, unrelated: record("other", "https://example.com/mcp") }));
  await writeFile(envFile, JSON.stringify({ KGOS_API_KEY: "SYNTHETIC_ENV", HEADER_KEY: "SYNTHETIC_HEADER_ENV" }));
  const before = await Promise.all([configFile, credentialFile, envFile].map(f => readFile(f)));
  const list = await listOf(app);
  assert.equal(list.length, 9);
  const get = name => list.find(x => x.name === name);
  assert.deepEqual(get("notion"), { name: "notion", transport: "http", enabled: true, method: "oauth", status: "file" });
  assert.equal(get("github").status, "missing");
  assert.equal(get("kgos").status, "variable");
  assert.equal(get("filesystem").status, "not_applicable");
  assert.equal(get("fetch").enabled, false);
  assert.equal(get("fetch").method, "unknown");
  assert.equal(get("headers").status, "variable");
  assert.equal(get("static-headers").status, "headers");
  assert.equal(get("missing-var").status, "missing");
  let all = JSON.stringify(list);
  for (const item of list) {
    const d = await detailOf(app, item.name); all += JSON.stringify(d);
    assert.equal(d.connectivity, "unverified");
    assert.equal(d.configSource, "~/.codex-eval/mcp/config.toml");
    if (item.name === "notion") { assert.equal(d.credentialState, "matched"); assert.equal(d.credentialSource, "~/.codex-eval/mcp/.credentials.json"); assert.equal(d.serviceAddress, "https://mcp.notion.com/mcp"); }
    if (item.name === "kgos") { assert.equal(d.serviceAddress, "https://mcp.example.com/…"); assert.equal(d.addressRedacted, true); assert.deepEqual(d.envStates, [{ name: "KGOS_API_KEY", state: "configured" }]); }
    if (item.name === "filesystem") { assert.equal(d.command, "npx"); assert.equal(d.commandRedacted, true); assert.equal(d.credentialSource, null); }
    if (item.name === "unknown-command") assert.equal(d.command, null);
  }
  assert.doesNotMatch(all, /SYNTHETIC_|private-user|private-password|access_token|refresh_token|Authorization|server_url|custom-launcher/);
  for (const [i, f] of [configFile, credentialFile, envFile].entries()) assert.deepEqual(await readFile(f), before[i]);
  await assert.rejects(stat(path.join(root, "bin")), { code: "ENOENT" });
  assert.equal((await request(app, "/api/mcp/notion", { method: "POST" })).status, 405);
  assert.equal((await request(app, "/api/mcp", { headers: { origin: "https://evil.example" } })).status, 403);
  assert.equal((await request(app, "/api/mcp/absent")).status, 404);
  assert.equal((await request(app, "/api/mcp/%2e%2e%2fproviders")).status, 400);
});

test("empty, malformed, stale and ambiguous MCP records retain correct unknown or conflict states", async t => {
  const { root, dir, configFile, credentialFile, envFile, app } = await setup(t);
  assert.deepEqual(await listOf(app), []);
  await assert.rejects(stat(root), { code: "ENOENT" });
  await mkdir(dir, { recursive: true });
  await writeFile(configFile, [
    '[mcp_servers.stale]', 'url = "https://new.example.com/mcp"',
    '[mcp_servers.conflict]', 'url = "https://same.example.com/mcp"', 'oauth_client_id = "new-client"',
    '[mcp_servers.ambiguous]', 'url = "https://same.example.com/mcp"',
    '[mcp_servers.empty-token]', 'url = "https://same.example.com/mcp"',
    '[mcp_servers.bearer]', 'url = "https://same.example.com/mcp"', 'bearer_token_env_var = "BEARER_KEY"',
    '[mcp_servers.stdio]', 'command = "node"',
    '[mcp_servers.invalid]', 'command = "node"', 'url = "https://same.example.com/mcp"',
  ].join("\n"));
  await writeFile(credentialFile, JSON.stringify({
    a: record("stale", "https://old.example.com/mcp"),
    b: record("conflict", "https://same.example.com/mcp", "old-client"),
    c: record("ambiguous", "https://same.example.com/mcp"),
    d: record("local:ambiguous", "https://same.example.com/mcp"),
    e: { ...record("empty-token", "https://same.example.com/mcp"), access_token: "" },
  }));
  await writeFile(envFile, JSON.stringify({ BEARER_KEY: " " }));
  const list = await listOf(app);
  for (const n of ["stale", "conflict", "ambiguous", "empty-token"]) assert.equal(list.find(x => x.name === n).status, "conflict");
  assert.equal(list.find(x => x.name === "invalid").status, "invalid");
  assert.equal(list.find(x => x.name === "bearer").status, "missing");
  await writeFile(credentialFile, "{");
  assert.equal((await detailOf(app, "stale")).status, "unknown");
  assert.equal((await detailOf(app, "stdio")).status, "not_applicable");
  await writeFile(credentialFile, "{}");
  await writeFile(envFile, "{");
  assert.equal((await detailOf(app, "bearer")).status, "unknown");
  await writeFile(configFile, "[mcp_servers");
  assert.equal((await request(app, "/api/mcp")).status, 500);
});
