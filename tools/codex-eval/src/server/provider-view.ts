import path from "node:path";
import { providerConfig } from "../core/provider.js";
import { environment } from "../core/environment.js";
import { entries, validateName } from "../lib/paths.js";
import { plain, readBytes } from "../lib/files.js";

type Method = "chatgpt" | "api_key" | "native" | "bearer" | "unknown";
type Status = "file" | "variable" | "inline" | "missing" | "unknown" | "conflict" | "invalid";
type FileState = "present" | "missing" | "invalid" | "unknown";
type EnvState = "configured" | "missing" | "unknown" | "unused";

const identifier = (v: unknown) => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(v) ? v : null;
const envName = (v: unknown) => typeof v === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(v) ? v : null;
const nonempty = (v: unknown) => typeof v === "string" && v.trim().length > 0;

function safeAddress(value: unknown) {
  if (typeof value !== "string") return { serviceAddress: null, addressRedacted: false };
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return { serviceAddress: null, addressRedacted: true };
    const safePath = ["/", "/v1", "/v1/", "/api/v1", "/api/v1/", "/openai/v1", "/openai/v1/"].includes(url.pathname);
    // Never serialize URL credentials, query, fragment or unrecognized path segments.
    return {
      serviceAddress: url.origin + (safePath ? (url.pathname === "/" ? "" : url.pathname) : "/…"),
      addressRedacted: !safePath || !!(url.username || url.password || url.search || url.hash),
    };
  } catch {
    return { serviceAddress: null, addressRedacted: true };
  }
}

async function nativeFile(root: string, dir: string): Promise<{ fileState: FileState; nativeMethod: Method }> {
  try {
    const bytes = await readBytes(root, path.join(dir, "auth.json"));
    if (!bytes) return { fileState: "missing", nativeMethod: "unknown" };
    let auth: unknown;
    try { auth = JSON.parse(bytes.toString("utf8")); } catch { return { fileState: "invalid", nativeMethod: "unknown" }; }
    if (!plain(auth)) return { fileState: "invalid", nativeMethod: "unknown" };
    // A parseable object is not itself a credential. Recognize only supported
    // native modes and their non-empty authentication fields, never their values.
    const mode = auth.auth_mode;
    const tokens = plain(auth.tokens) && nonempty(auth.tokens.access_token);
    const key = nonempty(auth.OPENAI_API_KEY);
    const invalid = { fileState: "invalid", nativeMethod: "unknown" } as const;
    if (mode === "chatgpt" || mode === "chatgptAuthTokens")
      return tokens && !key ? { fileState: "present", nativeMethod: "chatgpt" } : invalid;
    if (mode === "apikey" || mode === "api_key")
      return key && !tokens ? { fileState: "present", nativeMethod: "api_key" } : invalid;
    if (mode != null) return { fileState: "unknown", nativeMethod: "unknown" };
    if (tokens && !key) return { fileState: "present", nativeMethod: "chatgpt" };
    if (key && !tokens) return { fileState: "present", nativeMethod: "api_key" };
    if (Object.keys(auth).length === 0 || "tokens" in auth || "OPENAI_API_KEY" in auth) return invalid;
    return { fileState: "unknown", nativeMethod: "unknown" };
  } catch {
    return { fileState: "unknown", nativeMethod: "unknown" };
  }
}

export async function providerView(root: string, name: string) {
  const { dir, config } = await providerConfig(root, name);
  const modelProvider = config.model_provider === undefined ? "openai" : identifier(config.model_provider);
  const definitions = plain(config.model_providers) ? config.model_providers : {};
  const raw = modelProvider && Object.hasOwn(definitions, modelProvider) ? definitions[modelProvider] : undefined;
  const provider = plain(raw) ? raw : {};
  const explicitEnvKey = envName(provider.env_key);
  const file = await nativeFile(root, dir);
  let values: Record<string, string> | null;
  try { values = (await environment(root)).values; } catch { values = null; }
  const envKeys = explicitEnvKey ? [explicitEnvKey] : modelProvider === "openai" ? ["OPENAI_API_KEY", "CODEX_API_KEY"] : [];
  const found = values ? envKeys.filter(k => Object.hasOwn(values, k) && nonempty(values[k])) : [];
  const authEnvKeys = [...new Set(["OPENAI_API_KEY", "CODEX_API_KEY", "CHATGPT_API_KEY", ...envKeys])];
  const hasAuthEnv = values ? authEnvKeys.some(k => Object.hasOwn(values, k)) : false;
  const envKey = explicitEnvKey ?? (found.length === 1 ? found[0] : null);
  const envState: EnvState = envKeys.length === 0 ? "unused" : values === null ? "unknown" : found.length ? "configured" : "missing";
  const bearer = nonempty(provider.experimental_bearer_token);
  const inlineAuth = provider.auth !== undefined;
  let method: Method = file.fileState === "present" ? file.nativeMethod
    : explicitEnvKey || found.length ? "api_key"
    : bearer ? "bearer"
    : config.forced_login_method === "chatgpt" ? "chatgpt"
    : config.forced_login_method === "api" ? "api_key"
    : provider.requires_openai_auth === true ? "native" : "unknown";
  let status: Status = "unknown";
  if (modelProvider === null || (raw !== undefined && !plain(raw)) ||
      (modelProvider !== "openai" && raw === undefined) || (provider.env_key !== undefined && !explicitEnvKey) ||
      file.fileState === "invalid") {
    status = "invalid";
  } else if (file.fileState === "unknown" || values === null) {
    status = "unknown";
  } else if ((file.fileState === "present" && (hasAuthEnv || provider.experimental_bearer_token !== undefined || inlineAuth)) ||
      (found.length > 0 && (bearer || inlineAuth)) || found.length > 1 || (bearer && inlineAuth)) {
    status = "conflict";
    method = "unknown";
  } else if (file.fileState === "present") {
    status = "file";
  } else if (found.length > 0) {
    status = "variable";
  } else if (bearer || inlineAuth) {
    status = "inline";
  } else {
    status = "missing";
  }
  const address = safeAddress(provider.base_url ?? (method === "chatgpt" ? config.chatgpt_base_url : undefined));
  return {
    name, modelProvider, method, status,
    ...address,
    wireApi: provider.wire_api === "responses" || provider.wire_api === "chat" ? provider.wire_api : null,
    envKey, envState, fileState: file.fileState,
    configSource: "~/.codex-eval/providers/" + name + "/config.toml",
    connectivity: "unverified" as const,
  };
}

export async function providerViews(root: string) {
  const names = (await entries(root, path.join(root, "providers"))).filter(name => !name.startsWith("."));
  const result = [];
  for (const name of names) {
    validateName(name);
    try {
      const { modelProvider, method, status } = await providerView(root, name);
      result.push({ name, modelProvider, method, status });
    } catch {
      // A single unreadable provider is not proof that the whole list is empty.
      result.push({ name, modelProvider: null, method: "unknown" as Method, status: "unknown" as Status });
    }
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}
