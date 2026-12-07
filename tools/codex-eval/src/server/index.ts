import { access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { fail, EvalError } from "../lib/errors.js";
import { rootPath } from "../lib/paths.js";
import { list } from "../core/workspace.js";
import { sessions } from "../core/session.js";
import { locateSession, sessionSignature, sessionSnapshot, sessionEvidence } from "./session-view.js";
import { providerViews, providerView } from "./provider-view.js";
import { mcpViews, mcpView } from "./mcp-view.js";
import { environment } from "../core/environment.js";
import { workspaceView, workspaceInstruction } from "./workspace-view.js";

const assetRoot = fileURLToPath(new URL("../web/", import.meta.url));
const host = "127.0.0.1";

export function parsePort(value: string): number {
  if (!/^\d{1,5}$/.test(value) || Number(value) > 65535) {
    fail("INVALID_PORT", "Port must be an integer from 0 to 65535.");
  }
  return Number(value);
}

// The only static root is the packaged frontend, never the experiment directory.
export function createWebApp(getPort: () => number, root = rootPath()) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    const port = getPort();
    const hosts = port === 80 ? [host, host + ":80", "localhost", "localhost:80"] :
      [host + ":" + port, "localhost:" + port];
    const requestHost = c.req.header("host")?.toLowerCase();
    const origin = c.req.header("origin");
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    if (!requestHost || !hosts.includes(requestHost) ||
      (origin && !hosts.some(h => origin === "http://" + h))) {
      return c.json({ error: { code: "FORBIDDEN_ORIGIN", message: "Local access only." } }, 403);
    }
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      return c.json({ error: { code: "METHOD_NOT_ALLOWED", message: "Read-only service." } }, 405);
    }
    await next();
  });
  app.get("/api/health", c => c.json({ status: "ok" as const }));
  // Navigation exposes only the identity and labels required by the sidebar.
  app.get("/api/workspaces", async c => {
    try {
      return c.json((await list(root)).map(workspace => ({ name: workspace.name })));
    } catch {
      return c.json({ error: { code: "WORKSPACE_LIST_FAILED", message: "Unable to read experiments." } }, 500);
    }
  });
  app.get("/api/workspaces/:name/sessions", async c => {
    try {
      return c.json((await sessions(root, c.req.param("name"), true, true)).map(session => ({
        id: session.id, title: session.title, archived: session.archived,
        ...(session.error?{error:session.error}:{}),
      })));
    } catch (error) {
      if (error instanceof EvalError && error.code === "WORKSPACE_NOT_FOUND")
        return c.json({ error: { code: "WORKSPACE_NOT_FOUND", message: "Experiment not found." } }, 404);
      if (error instanceof EvalError && error.code === "INVALID_NAME")
        return c.json({ error: { code: "INVALID_NAME", message: "Invalid experiment name." } }, 400);
      return c.json({ error: { code: "SESSION_LIST_FAILED", message: "Unable to read sessions." } }, 500);
    }
  });
  app.get("/api/providers", async c => {
    try { return c.json(await providerViews(root)); }
    catch { return c.json({ error: { code: "PROVIDER_LIST_FAILED", message: "Unable to read model services." } }, 500); }
  });
  app.get("/api/providers/:name", async c => {
    try { return c.json(await providerView(root, c.req.param("name"))); }
    catch (error) {
      if (error instanceof EvalError && error.code === "PROVIDER_NOT_FOUND")
        return c.json({ error: { code: "PROVIDER_NOT_FOUND", message: "Model service not found." } }, 404);
      if (error instanceof EvalError && error.code === "INVALID_NAME")
        return c.json({ error: { code: "INVALID_NAME", message: "Invalid model service name." } }, 400);
      return c.json({ error: { code: "PROVIDER_READ_FAILED", message: "Unable to read model service." } }, 500);
    }
  });
  app.get("/api/mcp", async c => {
    try { return c.json(await mcpViews(root)); }
    catch { return c.json({ error: { code: "MCP_LIST_FAILED", message: "Unable to read shared MCP services." } }, 500); }
  });
  app.get("/api/mcp/:name", async c => {
    try { return c.json(await mcpView(root, c.req.param("name"))); }
    catch (error) {
      if (error instanceof EvalError && error.code === "MCP_NOT_FOUND")
        return c.json({ error: { code: "MCP_NOT_FOUND", message: "Shared MCP service not found." } }, 404);
      if (error instanceof EvalError && error.code === "INVALID_NAME")
        return c.json({ error: { code: "INVALID_NAME", message: "Invalid MCP service name." } }, 400);
      return c.json({ error: { code: "MCP_READ_FAILED", message: "Unable to read shared MCP service." } }, 500);
    }
  });
  app.get("/api/environment", async c => {
    try {
      const { values } = await environment(root);
      // Only a name and coarse presence state cross the browser boundary.
      return c.json(Object.entries(values).map(([name, value]) => ({
        name, state: value.length === 0 ? "empty" : value.trim().length === 0 ? "blank" : "configured",
      })).sort((a, b) => a.name.localeCompare(b.name)));
    } catch {
      return c.json({ error: { code: "ENVIRONMENT_READ_FAILED", message: "Unable to read global environment." } }, 500);
    }
  });
  const workspaceError = (error: unknown) => {
    const code = error instanceof EvalError ? error.code : "";
    if (["WORKSPACE_NOT_FOUND", "INSTRUCTION_NOT_FOUND"].includes(code)) return { code, status: 404 as const };
    if (["INVALID_NAME", "INVALID_SCOPE"].includes(code)) return { code, status: 400 as const };
    if (code === "INSTRUCTION_TOO_LARGE") return { code, status: 413 as const };
    return { code: "WORKSPACE_READ_FAILED", status: 500 as const };
  };
  app.get("/api/workspaces/:name", async c => {
    try { return c.json(await workspaceView(root, c.req.param("name"))); }
    catch (error) { const e = workspaceError(error); return c.json({ error: { code: e.code, message: "Unable to read experiment." } }, e.status); }
  });
  app.get("/api/workspaces/:name/instructions/:scope/agents", async c => {
    try { return c.json(await workspaceInstruction(root, c.req.param("name"), c.req.param("scope"))); }
    catch (error) { const e = workspaceError(error); return c.json({ error: { code: e.code, message: "Unable to read instruction." } }, e.status); }
  });
  app.get("/api/workspaces/:name/instructions/:scope/skills/:skill", async c => {
    try { return c.json(await workspaceInstruction(root, c.req.param("name"), c.req.param("scope"), c.req.param("skill"))); }
    catch (error) { const e = workspaceError(error); return c.json({ error: { code: e.code, message: "Unable to read instruction." } }, e.status); }
  });
  const sessionError = (error: unknown) => {
    const code = error instanceof EvalError ? error.code : "";
    if (["WORKSPACE_NOT_FOUND","SESSION_NOT_FOUND"].includes(code)) return {code,status:404 as const};
    if (["INVALID_NAME","INVALID_SESSION_ID","INVALID_RECORD_PAGE"].includes(code)) return {code,status:400 as const};
    if (code === "SESSION_REVISION_CHANGED") return {code,status:409 as const};
    return {code:"SESSION_READ_FAILED",status:500 as const};
  };
  app.get("/api/workspaces/:name/sessions/:id", async c => {
    try {
      const located=await locateSession(root,c.req.param("name"),c.req.param("id"));
      return c.json(await sessionSnapshot(root,located,c.req.param("id")));
    } catch(error) {
      const e=sessionError(error);return c.json({error:{code:e.code,message:"Unable to read session."}},e.status);
    }
  });
  app.get("/api/workspaces/:name/sessions/:id/records", async c => {
    try {
      const located=await locateSession(root,c.req.param("name"),c.req.param("id"));
      return c.json(await sessionEvidence(root,located,c.req.param("id"),c.req.query("mode")??"raw",c.req.query("offset")??"0",c.req.query("revision")));
    } catch(error) { const e=sessionError(error);return c.json({error:{code:e.code,message:"Unable to read session records."}},e.status); }
  });
  app.get("/api/workspaces/:name/sessions/:id/events", async c => {
    const name=c.req.param("name"),id=c.req.param("id");
    let located: Awaited<ReturnType<typeof locateSession>>;
    let initial: Awaited<ReturnType<typeof sessionSnapshot>>;
    let signature: string;
    try {
      located=await locateSession(root,name,id);
      signature=await sessionSignature(root,located);
      initial=await sessionSnapshot(root,located,id);
    } catch(error) {
      const e=sessionError(error);return c.json({error:{code:e.code,message:"Unable to read session."}},e.status);
    }
    return streamSSE(c,async stream=>{
      let last=initial.revision;
      await stream.writeSSE({event:"snapshot",id:last,data:JSON.stringify(initial)});
      if(initial.archived)return;
      while(!stream.aborted&&!stream.closed){
        await stream.sleep(1000);
        if(stream.aborted||stream.closed)break;
        try {
          let next;
          try { next=await sessionSignature(root,located); }
          catch { located=await locateSession(root,name,id);next=await sessionSignature(root,located); }
          if(next!==signature){
            const data=await sessionSnapshot(root,located,id);
            signature=next;
            if(data.revision!==last){last=data.revision;await stream.writeSSE({event:"snapshot",id:last,data:JSON.stringify(data)});}
            if(data.archived)return;
          } else await stream.writeSSE({event:"heartbeat",data:"{}"});
        }catch(error){
          const e=sessionError(error);
          await stream.writeSSE({event:"read-error",data:JSON.stringify({code:e.code})});
          // Resolve by native identity again, including archive moves, on the next pass.
          signature="";
          try{located=await locateSession(root,name,id);}catch{}
        }
      }
    });
  });
  app.get("/", serveStatic({ root: assetRoot, path: "index.html" }));
  app.get("/assets/*", serveStatic({ root: assetRoot }));
  app.notFound(c => c.json({ error: { code: "NOT_FOUND", message: "Route not found." } }, 404));
  app.onError((_error, c) => c.json({ error: { code: "WEB_INTERNAL_ERROR", message: "Web request failed." } }, 500));
  return app;
}

export async function startWeb(portValue: string) {
  let port = parsePort(portValue);
  try {
    await access(new URL("../web/index.html", import.meta.url));
  } catch {
    fail("WEB_NOT_BUILT", "Web assets are missing. Run npm run build.");
  }
  const app = createWebApp(() => port);
  await new Promise<void>((resolve, reject) => {
    const server = serve({ fetch: app.fetch, hostname: host, port }, info => {
      port = info.port;
      process.stdout.write("Codex Eval Web: http://" + host + ":" + port + "\n");
      resolve();
    });
    server.once("error", error => {
      reject(error);
    });
  }).catch(error => {
    if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
      fail("WEB_PORT_IN_USE", "Web port is already in use.");
    }
    fail("WEB_START_FAILED", "Unable to start local Web service.");
  });
}
