import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createWebApp } from "../dist/server/index.js";

const request = (app, route, options = {}) => app.request("http://127.0.0.1:3210" + route, {
  ...options, headers: { host: "127.0.0.1:3210", ...options.headers },
});
const sample = (extra = "") => 'model_provider = "custom"\n[model_providers.custom]\nwire_api = "responses"\nenv_key = "CUSTOM_API_KEY"\n' + extra;
async function create(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), "codex-eval-provider-view-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = path.join(home, ".codex-eval");
  const put = async (name, config, auth) => {
    const dir = path.join(root, "providers", name);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "config.toml"), config);
    if (auth !== undefined) await writeFile(path.join(dir, "auth.json"), auth);
  };
  return { home, root, put, app: createWebApp(() => 3210, root) };
}

test("provider view reads only managed local configuration and projects safe fields", async t => {
  const { root, put, app } = await create(t);
  await put("personal", 'model_provider = "openai"\nforced_login_method = "chatgpt"\n', JSON.stringify({
    auth_mode: "chatgpt", tokens: { access_token: "SYNTHETIC_ACCESS", refresh_token: "SYNTHETIC_REFRESH" },
  }));
  await put("testing", 'model_provider = "openai"\nforced_login_method = "chatgpt"\n');
  await put("custom", sample('base_url = "https://secret-user:secret-password@api.example.com/v1?token=SYNTHETIC_QUERY#SYNTHETIC_HASH"\n'));
  await put("native-key", 'model_provider = "openai"\n', JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "SYNTHETIC_NATIVE_KEY" }));
  await put("path-key", 'model_provider = "custom"\n[model_providers.custom]\nbase_url = "https://api.example.com/SYNTHETIC_PATH/v1"\nexperimental_bearer_token = "SYNTHETIC_BEARER"\n');
  await writeFile(path.join(root, "env.json"), JSON.stringify({ CUSTOM_API_KEY: "SYNTHETIC_ENV_KEY", OTHER: "SYNTHETIC_OTHER" }));
  const authFile = path.join(root, "providers", "personal", "auth.json");
  const envFile = path.join(root, "env.json");
  const configFile = path.join(root, "providers", "custom", "config.toml");
  const before = await Promise.all([authFile, envFile, configFile].map(f => readFile(f)));
  const response = await request(app, "/api/providers");
  assert.equal(response.status, 200);
  const raw = await response.text();
  const list = JSON.parse(raw);
  assert.equal(list.length, 5);
  assert.deepEqual(list.find(x => x.name === "custom"), { name: "custom", modelProvider: "custom", method: "api_key", status: "variable" });
  assert.deepEqual(list.find(x => x.name === "personal"), { name: "personal", modelProvider: "openai", method: "chatgpt", status: "file" });
  assert.equal(list.find(x => x.name === "testing").status, "missing");
  assert.equal(list.find(x => x.name === "native-key").method, "api_key");
  let all = raw;
  for (const item of list) {
    const detail = await request(app, "/api/providers/" + item.name);
    assert.equal(detail.status, 200);
    const text = await detail.text();
    all += text;
    const view = JSON.parse(text);
    assert.equal(view.connectivity, "unverified");
    assert.equal(view.configSource, "~/.codex-eval/providers/" + item.name + "/config.toml");
    if (item.name === "custom") {
      assert.equal(view.serviceAddress, "https://api.example.com/v1");
      assert.equal(view.addressRedacted, true);
      assert.equal(view.wireApi, "responses");
      assert.equal(view.envKey, "CUSTOM_API_KEY");
      assert.equal(view.envState, "configured");
    }
    if (item.name === "path-key") {
      assert.equal(view.serviceAddress, "https://api.example.com/…");
      assert.equal(view.addressRedacted, true);
    }
  }
  assert.doesNotMatch(all, /SYNTHETIC_|secret-user|secret-password|access_token|refresh_token|experimental_bearer_token/);
  for (const [i, f] of [authFile, envFile, configFile].entries()) assert.deepEqual(await readFile(f), before[i]);
  assert.equal((await request(app, "/api/providers/custom", { method: "POST" })).status, 405);
  assert.equal((await request(app, "/api/providers", { headers: { origin: "https://evil.example" } })).status, 403);
  assert.equal((await request(app, "/api/providers/nonexistent")).status, 404);
  assert.equal((await request(app, "/api/providers/%2e%2e%2fproviders")).status, 400);
});

test("empty, missing, malformed, unreadable and conflicting provider states are not reported as authenticated", async t => {
  const { root, put, app } = await create(t);
  assert.deepEqual(await (await request(app, "/api/providers")).json(), []);
  await assert.rejects(stat(root), { code: "ENOENT" });
  await put("missing", sample());
  await put("invalid-auth", 'model_provider = "openai"\n', "{");
  await put("invalid-config", 'model_provider = [');
  await put("conflict", sample(), JSON.stringify({ tokens: { access_token: "SYNTHETIC_CONFLICT" } }));
  await writeFile(path.join(root, "env.json"), JSON.stringify({ CUSTOM_API_KEY: "SYNTHETIC_ENV" }));
  const list = await (await request(app, "/api/providers")).json();
  assert.equal(list.find(x => x.name === "conflict").status, "conflict");
  assert.equal(list.find(x => x.name === "invalid-auth").status, "invalid");
  assert.equal(list.find(x => x.name === "invalid-config").status, "unknown");
  assert.equal((await request(app, "/api/providers/invalid-config")).status, 500);
  assert.equal(list.find(x => x.name === "missing").status, "variable");
  await writeFile(path.join(root, "env.json"), "{");
  const unknown = await (await request(app, "/api/providers/missing")).json();
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.envState, "unknown");
});


test("auth.json requires recognizable nonempty credential fields and never exposes them", async t => {
  const { root, put, app } = await create(t);
  const config='model_provider="openai"\nforced_login_method="chatgpt"\n';
  const cases=[
    ["empty-object",{}, "invalid","invalid"],
    ["empty-chatgpt",{auth_mode:"chatgpt",tokens:{}}, "invalid","invalid"],
    ["id-only",{auth_mode:"chatgpt",tokens:{id_token:"SYNTHETIC_ID_ONLY"}}, "invalid","invalid"],
    ["empty-key",{auth_mode:"apikey",OPENAI_API_KEY:"   "}, "invalid","invalid"],
    ["mixed",{tokens:{access_token:"SYNTHETIC_ACCESS"},OPENAI_API_KEY:"SYNTHETIC_KEY"}, "invalid","invalid"],
    ["future",{auth_mode:"future_auth",opaque:"SYNTHETIC_FUTURE"}, "unknown","unknown"],
    ["unrecognized",{opaque:"SYNTHETIC_UNKNOWN"}, "unknown","unknown"],
    ["legacy-chatgpt",{tokens:{access_token:"SYNTHETIC_LEGACY_ACCESS"}}, "file","present"],
    ["legacy-key",{OPENAI_API_KEY:"SYNTHETIC_LEGACY_KEY"}, "file","present"],
    ["native-chatgpt",{auth_mode:"chatgptAuthTokens",tokens:{access_token:"SYNTHETIC_NATIVE_ACCESS"}}, "file","present"],
    ["native-key",{auth_mode:"apikey",OPENAI_API_KEY:"SYNTHETIC_NATIVE_KEY"}, "file","present"],
  ];
  for(const [name,auth] of cases)await put(name,config,JSON.stringify(auth));
  const listResponse=await request(app,"/api/providers");assert.equal(listResponse.status,200);
  const list=await listResponse.json();
  for(const [name,auth,status,fileState] of cases){
    const file=path.join(root,"providers",name,"auth.json");
    const bytes=await readFile(file);
    const response=await request(app,"/api/providers/"+name);assert.equal(response.status,200);
    const raw=await response.text();assert.doesNotMatch(raw,/SYNTHETIC_/);
    const d=JSON.parse(raw);assert.equal(d.status,status,name);assert.equal(d.fileState,fileState,name);assert.equal(d.connectivity,"unverified");
    assert.equal(list.find(x=>x.name===name).status,status,name);
    assert.deepEqual(await readFile(file),bytes);
  }
});
