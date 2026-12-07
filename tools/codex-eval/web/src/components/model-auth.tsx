import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, KeyRound, Server, UserRound } from "lucide-react";
import { useRead, Refresh, ReadFailure, Field } from "@/components/resource-view";
import { cn } from "@/lib/utils";

const methods = {
  chatgpt: "ChatGPT", api_key: "API Key", native: "原生认证", bearer: "Bearer Token", unknown: "认证方式未确认",
} as const;
const statuses = {
  file: "凭据已配置", variable: "变量已配置", inline: "含认证配置", missing: "未发现凭据",
  unknown: "状态未知", conflict: "认证配置冲突", invalid: "配置异常",
} as const;
const fileStates = { present: "凭据文件存在", missing: "未发现凭据文件", invalid: "凭据文件异常", unknown: "无法读取" } as const;
const envStates = { configured: "全局变量已配置", missing: "全局变量未配置", unknown: "无法确认", unused: "未指定" } as const;
type Summary = { name: string; modelProvider: string | null; method: keyof typeof methods; status: keyof typeof statuses };
type Detail = Summary & {
  serviceAddress: string | null; addressRedacted: boolean; wireApi: "responses" | "chat" | null;
  envKey: string | null; envState: keyof typeof envStates; fileState: keyof typeof fileStates;
  configSource: string; connectivity: "unverified";
};
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nullableString = (v: unknown) => v === null || typeof v === "string";
const known = (v: unknown, options: object) => typeof v === "string" && Object.hasOwn(options, v);
function isSummary(v: unknown): v is Summary {
  return object(v) && typeof v.name === "string" && nullableString(v.modelProvider) && known(v.method, methods) && known(v.status, statuses);
}
function isList(v: unknown): v is Summary[] { return Array.isArray(v) && v.every(isSummary); }
function isDetail(v: unknown): v is Detail {
  if (!object(v) || !isSummary(v)) return false;
  const d = v as unknown as Record<string, unknown>;
  return nullableString(d.serviceAddress) && typeof d.addressRedacted === "boolean" &&
    (d.wireApi === null || d.wireApi === "responses" || d.wireApi === "chat") &&
    nullableString(d.envKey) && known(d.envState, envStates) && known(d.fileState, fileStates) &&
    typeof d.configSource === "string" && d.connectivity === "unverified";
}

function ProviderIcon({ provider }: { provider: Summary }) {
  const Icon = provider.method === "chatgpt" ? UserRound : provider.modelProvider === "openai" ? KeyRound : Server;
  return <span className="auth-icon"><Icon aria-hidden="true" /></span>;
}
function Status({ status }: { status: Summary["status"] }) {
  return <span className={cn("auth-status", ["file", "variable"].includes(status) && "auth-configured",
    ["conflict", "invalid"].includes(status) && "auth-warning")}>{statuses[status]}</span>;
}
function ProviderDetail({ name, onBack }: { name: string; onBack: () => void }) {
  const [revision, setRevision] = useState(0);
  const result = useRead("/api/providers/" + encodeURIComponent(name), revision, isDetail);
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { backRef.current?.focus(); }, []);
  const retry = () => setRevision(v => v + 1);
  return (
    <section className="auth-page" aria-label="模型服务详情">
      <button ref={backRef} type="button" className="auth-back" onClick={onBack}><ArrowLeft aria-hidden="true" />模型认证</button>
      <header className="auth-header">
        <div><h2>{name}</h2><p>模型服务连接及认证配置</p></div>
        <Refresh onClick={retry} loading={result.state === "loading"} />
      </header>
      {result.state === "loading" && <p className="auth-empty" role="status">正在读取模型服务…</p>}
      {result.state === "error" && <ReadFailure message={result.missing ? "该模型服务已不存在。" : "无法读取模型服务配置。"} retry={retry} />}
      {result.state === "ready" && (() => {
        const d = result.value;
        return <>
          <dl className="auth-fields">
            <Field label="配置名称">{d.name}</Field>
            <Field label="模型供应商">{d.modelProvider ?? "未确认"}</Field>
            <Field label="服务地址">{d.serviceAddress ?? (d.addressRedacted ? "已隐藏" : "由 Codex 决定")}{d.addressRedacted && <small>敏感或未识别部分已隐藏</small>}</Field>
            <Field label="接口协议">{d.wireApi === "responses" ? "Responses API" : d.wireApi === "chat" ? "Chat Completions" : "由 Codex 决定"}</Field>
            <Field label="认证方式">{methods[d.method]}</Field>
            {d.envKey && <Field label="环境变量"><code>{d.envKey}</code></Field>}
            {d.envState !== "unused" && <Field label="变量状态">{envStates[d.envState]}</Field>}
            <Field label="原生凭据">{fileStates[d.fileState]}</Field>
            <Field label="配置状态"><Status status={d.status} /></Field>
            <Field label="服务连通性">未验证</Field>
          </dl>
          <div className="auth-source"><h3>配置来源</h3><code>{d.configSource}</code></div>
          <p className="auth-footnote">仅展示本地配置。实验级环境变量可能覆盖全局变量；凭据存在不代表认证有效。</p>
        </>;
      })()}
    </section>
  );
}

export function ModelAuth() {
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const list = useRead("/api/providers", revision, isList);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const header = useRef<HTMLHeadingElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const priorScroll = useRef(0);
  const returnFocus = useRef<string | null>(null);
  const refresh = () => setRevision(v => v + 1);
  useEffect(() => {
    if (!selected && returnFocus.current !== null) {
      const name = returnFocus.current;
      returnFocus.current = null;
      if (scroll.current) scroll.current.scrollTop = priorScroll.current;
      (rows.current.get(name) ?? header.current)?.focus({ preventScroll: true });
    }
  }, [selected, list.state]);
  return (
    <div className="auth-scroll" ref={scroll}>
      {selected ? <ProviderDetail key={selected} name={selected} onBack={() => {
        returnFocus.current = selected;
        setSelected(null);
      }} /> : (
        <section className="auth-page" aria-label="模型认证列表">
          <header className="auth-header">
            <div><h2 ref={header} tabIndex={-1}>模型认证</h2><p>查看实验可使用的模型服务及认证配置。</p></div>
            <Refresh onClick={refresh} loading={list.state === "loading"} />
          </header>
          {list.state === "loading" && <p className="auth-empty" role="status">正在读取模型服务…</p>}
          {list.state === "error" && <ReadFailure message="模型服务读取失败。" retry={refresh} />}
          {list.state === "ready" && list.value.length === 0 && <div className="auth-empty auth-empty-state">
            <span className="auth-empty-icon"><KeyRound aria-hidden="true" /></span>
            <h3>暂无模型认证</h3>
            <p>由 AI 或用户在 <code>~/.codex-eval/providers/</code> 中维护配置后，刷新即可查看。</p>
          </div>}
          {list.state === "ready" && list.value.length > 0 && <>
            <div className="auth-list">
              {list.value.map(provider => <button key={provider.name} ref={node => { if (node) rows.current.set(provider.name, node); else rows.current.delete(provider.name); }}
                type="button" className="auth-row" onClick={() => {
                  priorScroll.current = scroll.current?.scrollTop ?? 0;
                  setSelected(provider.name);
                  if (scroll.current) scroll.current.scrollTop = 0;
                }}>
                <ProviderIcon provider={provider} />
                <span className="auth-row-title"><strong>{provider.name}</strong><small>{methods[provider.method]}{provider.modelProvider ? " · " + provider.modelProvider : ""}</small></span>
                <Status status={provider.status} />
                <ChevronRight className="auth-chevron" aria-hidden="true" />
              </button>)}
            </div>
            <p className="auth-footnote">凭据已配置不代表登录有效或服务可用。</p>
          </>}
        </section>
      )}
    </div>
  );
}
