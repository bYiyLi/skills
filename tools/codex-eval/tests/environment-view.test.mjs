import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createWebApp } from "../dist/server/index.js";

const request = (app, options = {}) => app.request("http://127.0.0.1:3210/api/environment", {
  ...options, headers: { host: "127.0.0.1:3210", ...options.headers },
});
async function setup(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), "codex-eval-environment-view-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = path.join(home, ".codex-eval");
  return { home, root, file: path.join(root, "env.json"), app: createWebApp(() => 3210, root) };
}
test("global environment projection is read-only and never serializes values or local overrides", async t => {
  const { root, file, app } = await setup(t);
  assert.deepEqual(await (await request(app)).json(), []);
  await assert.rejects(stat(root), { code: "ENOENT" });
  await mkdir(path.join(root, "test-workspace"), { recursive: true });
  await writeFile(file, JSON.stringify({ SERVICE_URL: "https://SYNTHETIC_SECRET", API_KEY: "SYNTHETIC_TOKEN", EMPTY: "", BLANK: " \t", LOG_LEVEL: "SYNTHETIC_INFO" }));
  await writeFile(path.join(root, "test-workspace", "env.json"), JSON.stringify({ API_KEY: null, LOCAL_ONLY: "SYNTHETIC_LOCAL" }));
  const before = await readFile(file);
  const response = await request(app);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const raw = await response.text();
  assert.deepEqual(JSON.parse(raw), [
    { name: "API_KEY", state: "configured" }, { name: "BLANK", state: "blank" },
    { name: "EMPTY", state: "empty" }, { name: "LOG_LEVEL", state: "configured" },
    { name: "SERVICE_URL", state: "configured" },
  ]);
  assert.doesNotMatch(raw, /SYNTHETIC_|LOCAL_ONLY/);
  assert.deepEqual(await readFile(file), before);
  assert.equal((await request(app, { method: "POST" })).status, 405);
  assert.equal((await request(app, { headers: { origin: "https://evil.example" } })).status, 403);
});
test("malformed, reserved, conflicting and unsafe environment files fail without disclosing values", async t => {
  const { home, root, file, app } = await setup(t);
  await mkdir(root);
  for (const body of ["{", '{"SECRET":"SYNTHETIC_TOKEN","PATH":"SYNTHETIC_PATH"}', '{"KEY":"SYNTHETIC_TOKEN","key":"SYNTHETIC_TOKEN"}', '{"KEY":null}', '{"KEY":42}']) {
    await writeFile(file, body);
    const response = await request(app);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: { code: "ENVIRONMENT_READ_FAILED", message: "Unable to read global environment." } });
    assert.equal(await readFile(file, "utf8"), body);
  }
  if (process.platform !== "win32") {
    await rm(file);
    const outside = path.join(home, "outside.json");
    await writeFile(outside, '{"PRIVATE":"SYNTHETIC_PRIVATE"}');
    await symlink(outside, file);
    const response = await request(app);
    assert.equal(response.status, 500);
    assert.doesNotMatch(await response.text(), /SYNTHETIC_PRIVATE|PRIVATE/);
  }
});
