import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, Globe, Plug, Terminal } from "lucide-react";
import { cn } from "@/lib/utils";
import { useRead, Refresh, ReadFailure, Field } from "@/components/resource-view";

const transports = { http: "Streamable HTTP", stdio: "STDIO", unknown: "传输方式未知" } as const;
const methods = { oauth: "OAuth", bearer: "Bearer Token", headers: "请求头配置", not_applicable: "OAuth 不适用", unknown: "认证方式未确认" } as const;
const statuses = { file: "凭据已配置", variable: "变量已配置", headers: "含请求头配置", missing: "未发现凭据", not_applicable: "OAuth 不适用", unknown: "状态未知", conflict: "凭据冲突", invalid: "配置异常" } as const;
const credentials = { matched: "匹配凭据存在", missing: "未发现匹配凭据", conflict: "身份不匹配或凭据冲突", unknown: "无法确认", unused: "不适用" } as const;
const envStates = { configured: "已配置", missing: "未配置", unknown: "无法确认" } as const;
type Summary = { name: string; transport: keyof typeof transports; enabled: boolean | null; method: keyof typeof methods; status: keyof typeof statuses };
type Detail = Summary & {
  serviceAddress: string | null; addressRedacted: boolean; command: string | null; commandRedacted: boolean;
  envStates: { name: string; state: keyof typeof envStates }[];
  credentialState: keyof typeof credentials;
  configSource: string; credentialSource: string | null; envSource: string | null; connectivity: "unverified";
};
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nullableString = (v: unknown) => v === null || typeof v === "string";
const known = (v: unknown, options: object) => typeof v === "string" && Object.hasOwn(options, v);
function isSummary(v: unknown): v is Summary {
  return object(v) && typeof v.name === "string" && known(v.transport, transports) &&
    (v.enabled === null || typeof v.enabled === "boolean") && known(v.method, methods) && known(v.status, statuses);
}
function isList(v: unknown): v is Summary[] { return Array.isArray(v) && v.every(isSummary); }
function isDetail(v: unknown): v is Detail {
  if (!object(v) || !isSummary(v)) return false;
  const d = v as unknown as Record<string, unknown>;
  return nullableString(d.serviceAddress) && typeof d.addressRedacted === "boolean" &&
    nullableString(d.command) && typeof d.commandRedacted === "boolean" &&
    Array.isArray(d.envStates) && d.envStates.every(v => object(v) && typeof v.name === "string" && known(v.state, envStates)) &&
    known(d.credentialState, credentials) && typeof d.configSource === "string" &&
    nullableString(d.credentialSource) && nullableString(d.envSource) && d.connectivity === "unverified";
}
function ServiceIcon({ service }: { service: Summary }) {
  const Icon = service.transport === "stdio" ? Terminal : service.transport === "http" ? Globe : Plug;
  return <span className="auth-icon"><Icon aria-hidden="true" /></span>;
}
function Status({ service }: { service: Summary }) {
  const label = service.status === "missing" && (service.method === "bearer" || service.method === "headers") ? "变量未配置" : statuses[service.status];
  return <span className={cn("auth-status", ["file", "variable"].includes(service.status) && "auth-configured",
    ["conflict", "invalid"].includes(service.status) && "auth-warning")}>{label}</span>;
}
function McpDetail({ name, onBack }: { name: string; onBack: () => void }) {
  const [revision, setRevision] = useState(0);
  const result = useRead("/api/mcp/" + encodeURIComponent(name), revision, isDetail);
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { backRef.current?.focus(); }, []);
  const refresh = () => setRevision(n => n + 1);
  return <section className="auth-page" aria-label="共享 MCP 详情">
    <button ref={backRef} type="button" className="auth-back" onClick={onBack}><ArrowLeft aria-hidden="true" />共享 MCP</button>
    <header className="auth-header">
      <div><h2>{name}</h2><p>共享 MCP 服务</p></div>
      <Refresh onClick={refresh} loading={result.state === "loading"} />
    </header>
    {result.state === "loading" && <p className="auth-empty" role="status">正在读取 MCP 服务…</p>}
    {result.state === "error" && <ReadFailure message={result.missing ? "该 MCP 服务已不存在。" : "无法读取 MCP 服务配置。"} retry={refresh} />}
    {result.state === "ready" && (() => {
      const d = result.value;
      return <>
        <dl className="auth-fields">
          <Field label="服务名称">{d.name}</Field>
          <Field label="传输方式">{transports[d.transport]}</Field>
          <Field label="启用状态">{d.enabled === null ? "未指定（由 Codex 决定）" : d.enabled ? "已启用" : "已禁用"}</Field>
          {d.transport === "http" && <Field label="服务地址"><span>{d.serviceAddress ?? "已隐藏或无效"}</span>{d.addressRedacted && <small>敏感或未识别部分已隐藏</small>}</Field>}
          {d.transport === "stdio" && <Field label="启动命令"><span>{d.command ?? "已隐藏"}</span><small>仅展示安全的程序名称，不展示参数或路径</small></Field>}
          <Field label="认证方式">{methods[d.method]}</Field>
          {d.envStates.length > 0 && <Field label="环境变量">{d.envStates.map(v => <div key={v.name}><code>{v.name}</code><small>{envStates[v.state]}</small></div>)}</Field>}
          {(d.method === "oauth" || d.credentialState === "conflict" || d.credentialState === "matched") && <Field label="OAuth 凭据">{credentials[d.credentialState]}</Field>}
          <Field label="认证配置"><Status service={d} /></Field>
          <Field label="服务连通性">未验证</Field>
        </dl>
        <div className="auth-source"><h3>配置来源</h3>
          <div className="flex flex-col gap-2"><code>{d.configSource}</code>{d.credentialSource && <code>{d.credentialSource}</code>}{d.envSource && <code>{d.envSource}</code>}</div>
        </div>
        <p className="auth-footnote">仅展示本地配置和匹配状态，不代表认证有效或服务可用。实验按需选用共享服务。</p>
      </>;
    })()}
  </section>;
}
export function SharedMcp() {
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const list = useRead("/api/mcp", revision, isList);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const header = useRef<HTMLHeadingElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const priorScroll = useRef(0);
  const returnFocus = useRef<string | null>(null);
  const refresh = () => setRevision(n => n + 1);
  useEffect(() => {
    if (selected === null && returnFocus.current !== null) {
      const name = returnFocus.current;
      returnFocus.current = null;
      if (scroll.current) scroll.current.scrollTop = priorScroll.current;
      (rows.current.get(name) ?? header.current)?.focus({ preventScroll: true });
    }
  }, [selected, list.state]);
  return <div className="auth-scroll" ref={scroll}>
    {selected !== null ? <McpDetail key={selected} name={selected} onBack={() => {
      returnFocus.current = selected; setSelected(null);
    }} /> : <section className="auth-page" aria-label="共享 MCP 列表">
      <header className="auth-header">
        <div><h2 ref={header} tabIndex={-1}>共享 MCP</h2><p>查看可供实验选择的共享 MCP 服务。{list.state === "ready" && list.value.length > 0 && <span>　{list.value.length} 个服务</span>}</p></div>
        <Refresh onClick={refresh} loading={list.state === "loading"} />
      </header>
      {list.state === "loading" && <p className="auth-empty" role="status">正在读取 MCP 服务…</p>}
      {list.state === "error" && <ReadFailure message="MCP 服务读取失败。" retry={refresh} />}
      {list.state === "ready" && list.value.length === 0 && <div className="auth-empty auth-empty-state">
        <span className="auth-empty-icon"><Plug aria-hidden="true" /></span>
        <h3>暂无共享 MCP</h3>
        <p>由 AI 或用户在 <code>~/.codex-eval/mcp/config.toml</code> 中维护配置后，刷新即可查看。</p>
      </div>}
      {list.state === "ready" && list.value.length > 0 && <>
        <div className="auth-list">
          {list.value.map(service => <button key={service.name} type="button" className="auth-row"
            ref={node => { if (node) rows.current.set(service.name, node); else rows.current.delete(service.name); }}
            onClick={() => { priorScroll.current = scroll.current?.scrollTop ?? 0; setSelected(service.name); if (scroll.current) scroll.current.scrollTop = 0; }}>
            <ServiceIcon service={service} />
            <span className="auth-row-title"><strong>{service.name}</strong><small>{transports[service.transport]}{service.transport !== "stdio" && " · " + methods[service.method]}</small></span>
            <span className="flex flex-col items-end gap-1 shrink-0"><Status service={service} />{service.enabled === false && <small className="text-xs text-muted-foreground">已禁用</small>}</span>
            <ChevronRight className="auth-chevron" aria-hidden="true" />
          </button>)}
        </div>
        <p className="auth-footnote">共享服务由实验按需选用，不会自动加载到所有实验。凭据已配置不代表远程服务可用。</p>
      </>}
    </section>}
  </div>;
}
