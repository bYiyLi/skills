import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { get } from "node:http";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWebApp, parsePort } from "../dist/server/index.js";
import { serve } from "@hono/node-server";
import { streamSSE } from "hono/streaming";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const launch = (args, home) => {
  const child = spawn(process.execPath, [cli, ...args], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "", stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  const done = once(child, "close");
  return { child, done, output: () => ({ stdout, stderr }) };
};

test("Web port validation", () => {
  for (const input of ["-1", "abc", "12.3", "65536", "", "3e3"]) {
    assert.throws(() => parsePort(input), { code: "INVALID_PORT" });
  }
  for (const input of ["0", "3210", "65535"]) assert.equal(parsePort(input), Number(input));
});

test("built CLI serves only local Web assets and health without initializing experiment data", { timeout: 20000 }, async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), "codex-eval-web-test-"));
  const running = launch(["web", "--port", "0"], home);
  t.after(async () => {
    if (running.child.exitCode === null && running.child.signalCode === null) running.child.kill("SIGTERM");
    await running.done;
    await rm(home, { recursive: true, force: true });
  });
  let base;
  for (let i = 0; i < 100; i++) {
    const found = running.output().stdout.match(/http:\/\/127\.0\.0\.1:\d+/);
    if (found) { base = found[0]; break; }
    if (running.child.exitCode !== null) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(base, JSON.stringify(running.output()));
  const health = await fetch(base + "/api/health");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });
  assert.equal(health.headers.get("cache-control"), "no-store");
  assert.equal(health.headers.get("access-control-allow-origin"), null);
  const workspaces = await fetch(base + "/api/workspaces");
  assert.equal(workspaces.status, 200);
  assert.deepEqual(await workspaces.json(), []);
  assert.equal((await fetch(base + "/api/workspaces/missing/sessions")).status, 404);
  assert.equal((await fetch(base + "/api/workspaces/%2e%2e%2fproviders/sessions")).status, 400);
  const page = await fetch(base);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  const html = await page.text();
  assert.match(html, /<title>Codex Eval<\/title>/);
  const js = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  const css = html.match(/href="(\/assets\/[^"]+\.css)"/)?.[1];
  assert.ok(js && css, html);
  for (const asset of [js, css]) {
    const res = await fetch(base + asset);
    assert.equal(res.status, 200);
    assert.ok((await res.arrayBuffer()).byteLength > 0);
  }
  assert.equal((await fetch(base + "/api/health", { method: "POST" })).status, 405);
  assert.equal((await fetch(base + "/api/health", { headers: { Origin: "https://evil.example" } })).status, 403);
  const forged = await new Promise((resolve, reject) => {
    const req = get(base + "/api/health", { headers: { Host: "evil.example" } }, response => {
      response.resume(); resolve(response.statusCode);
    });
    req.once("error", reject);
  });
  assert.equal(forged, 403);
  for (const route of ["/api/missing", "/auth.json", "/assets/../cli.js", "/assets/%2e%2e%2fcli.js"]) {
    const response = await fetch(base + route);
    assert.ok(response.status >= 400, route + ": " + response.status);
  }
  const conflict = launch(["web", "--port", new URL(base).port], home);
  const [conflictCode] = await conflict.done;
  assert.equal(conflictCode, 1);
  assert.equal(JSON.parse(conflict.output().stdout).error.code, "WEB_PORT_IN_USE");
  await assert.rejects(stat(path.join(home, ".codex-eval")), { code: "ENOENT" });
});

test("Hono streaming adapter delivers real SSE over loopback (test-only route)", { timeout: 10000 }, async t => {
  let port = 0;
  const app = createWebApp(() => port);
  // No public session stream contract is introduced by the scaffold.
  app.get("/test/stream", c => streamSSE(c, async stream => {
    await stream.writeSSE({ event: "test", id: "1", data: "ready" });
  }));
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections?.();
  }));
  if (!server.listening) await once(server, "listening");
  port = server.address().port;
  const res = await fetch("http://127.0.0.1:" + port + "/test/stream");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /^text\/event-stream/);
  const body = await res.text();
  assert.match(body, /event: test/);
  assert.match(body, /data: ready/);
  assert.match(body, /id: 1/);
});
