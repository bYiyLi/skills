import path from "node:path";
import { readConfig, mcpServers, type Config } from "../core/config.js";
import { credentials, selectCredentials } from "../core/mcp.js";
import { environment } from "../core/environment.js";
import { fail, EvalError } from "../lib/errors.js";
import { plain } from "../lib/files.js";
import { validateName } from "../lib/paths.js";

type Transport = "http" | "stdio" | "unknown";
type Method = "oauth" | "bearer" | "headers" | "not_applicable" | "unknown";
type Status = "file" | "variable" | "headers" | "missing" | "not_applicable" | "unknown" | "conflict" | "invalid";
type EnvState = "configured" | "missing" | "unknown";

const nonempty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const envName = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(v);
const commonCommands = new Set(["node", "node.exe", "npx", "npx.cmd", "npm", "npm.cmd", "uv", "uv.exe", "uvx", "uvx.exe", "python", "python.exe", "python3", "deno", "bun", "docker", "mcp-server-filesystem"]);

function address(value: unknown) {
  if (typeof value !== "string") return { serviceAddress: null, addressRedacted: false };
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) return { serviceAddress: null, addressRedacted: true };
    const safe = ["/", "/mcp", "/mcp/", "/sse", "/sse/", "/v1/mcp", "/v1/mcp/", "/api/mcp", "/api/mcp/"].includes(url.pathname);
    return {
      serviceAddress: url.origin + (safe ? (url.pathname === "/" ? "" : url.pathname) : "/…"),
      addressRedacted: !safe || !!(url.username || url.password || url.search || url.hash),
    };
  } catch { return { serviceAddress: null, addressRedacted: true }; }
}

async function snapshot(root: string) {
  const dir = path.join(root, "mcp");
  const servers = mcpServers(await readConfig(root, path.join(dir, "config.toml"), false));
  let store: Awaited<ReturnType<typeof credentials>> | null;
  let values: Record<string, string> | null;
  try { store = await credentials(root, path.join(dir, ".credentials.json")); } catch { store = null; }
  try { values = (await environment(root)).values; } catch { values = null; }
  return { servers, store, values };
}

function project(name: string, config: Config, data: Awaited<ReturnType<typeof snapshot>>) {
  const hasUrl = nonempty(config.url), hasCommand = nonempty(config.command);
  const transport: Transport = hasUrl === hasCommand ? "unknown" : hasUrl ? "http" : "stdio";
  const enabled = typeof config.enabled === "boolean" ? config.enabled : null;
  const connection = address(transport === "http" ? config.url : undefined);
  // Only known launch executable names are safe to present. Never show args, paths or env values.
  const commandName = transport === "stdio" && typeof config.command === "string"
    ? config.command.split(/[\\/]/).pop() ?? "" : "";
  const command = commonCommands.has(commandName) ? commandName : null;
  const envHeaders = plain(config.env_http_headers) ? Object.values(config.env_http_headers) : [];
  const staticHeaders = plain(config.http_headers) ? Object.values(config.http_headers) : [];
  const bearer = config.bearer_token_env_var;
  const headerConfigured = staticHeaders.length > 0 || envHeaders.length > 0;
  const requiredEnv = [ ...(bearer !== undefined ? [bearer] : []), ...envHeaders ];
  const envKeys = [...new Set(requiredEnv.filter(envName))].sort();
  const envStates: { name: string; state: EnvState }[] = envKeys.map(key => ({
    name: key, state: data.values === null ? "unknown" : Object.hasOwn(data.values, key) && nonempty(data.values[key]) ? "configured" : "missing",
  }));
  const oauthHint = config.oauth_client_id !== undefined || config.oauth !== undefined || config.scopes !== undefined;
  let method: Method = transport === "stdio" ? "not_applicable" : bearer !== undefined ? "bearer" : headerConfigured ? "headers" : oauthHint ? "oauth" : "unknown";
  let status: Status = "unknown";
  let matched = false;
  let credentialState: "matched" | "missing" | "conflict" | "unknown" | "unused" = "unused";
  if (transport === "unknown" || (config.enabled !== undefined && typeof config.enabled !== "boolean") ||
      (transport === "http" && connection.serviceAddress === null) ||
      (transport === "http" && (requiredEnv.some(k => !envName(k)) ||
        (config.env_http_headers !== undefined && !plain(config.env_http_headers)) ||
        (config.http_headers !== undefined && (!plain(config.http_headers) || staticHeaders.some(v => !nonempty(v))))))) {
    status = "invalid";
  } else if (transport === "stdio") {
    status = "not_applicable";
  } else {
    credentialState = "missing";
    if (data.store === null) credentialState = "unknown";
    else {
      try {
        const records = Object.values(selectCredentials(data.store, { [name]: config }));
        if (records.length === 1) {
          if (nonempty(records[0].access_token)) { matched = true; credentialState = "matched"; }
          else credentialState = "conflict";
        } else if (Object.values(data.store).some(v =>
          !v.executor_owned && (v.server_name === name || v.server_name === "local:" + name) && v.server_url !== config.url)) {
          // A stale same-name identity is not a match for the current configuration.
          credentialState = "conflict";
        }
      } catch (error) {
        credentialState = error instanceof EvalError && ["MCP_CREDENTIAL_AMBIGUOUS", "MCP_CREDENTIAL_CONFLICT"].includes(error.code) ? "conflict" : "unknown";
      }
    }
    if (matched && method === "unknown") method = "oauth";
    if (credentialState === "conflict" || (matched && (bearer !== undefined || headerConfigured))) {
      status = "conflict";
    } else if (method === "bearer" || method === "headers") {
      if (credentialState === "unknown") status = "unknown";
      else if (envStates.some(v => v.state === "unknown")) status = "unknown";
      else if (envStates.some(v => v.state === "missing")) status = "missing";
      else status = envStates.length ? "variable" : "headers";
    } else if (credentialState === "unknown") status = "unknown";
    else status = matched ? "file" : "missing";
  }
  return {
    name, transport, enabled, method, status,
    ...connection, command, commandRedacted: transport === "stdio" && (command === null || command !== config.command),
    envStates: transport === "http" ? envStates : [],
    credentialState,
    configSource: "~/.codex-eval/mcp/config.toml",
    credentialSource: transport === "http" && (method === "oauth" || credentialState === "conflict" || credentialState === "matched")
      ? "~/.codex-eval/mcp/.credentials.json" : null,
    envSource: transport === "http" && envKeys.length > 0 ? "~/.codex-eval/env.json" : null,
    connectivity: "unverified" as const,
  };
}

export async function mcpViews(root: string) {
  const data = await snapshot(root);
  return Object.entries(data.servers).map(([name, cfg]) => {
    validateName(name);
    const { transport, enabled, method, status } = project(name, cfg, data);
    return { name, transport, enabled, method, status };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

export async function mcpView(root: string, name: string) {
  validateName(name);
  const data = await snapshot(root);
  if (!Object.hasOwn(data.servers, name)) fail("MCP_NOT_FOUND", "Shared MCP service not found.");
  return project(name, data.servers[name], data);
}
