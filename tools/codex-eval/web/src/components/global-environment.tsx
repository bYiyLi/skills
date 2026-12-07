import { useState } from "react";
import { Variable } from "lucide-react";
import { Refresh, ReadFailure, useRead } from "@/components/resource-view";
import { cn } from "@/lib/utils";

const labels = { configured: "已配置", empty: "空字符串", blank: "仅空白" } as const;
type Entry = { name: string; state: keyof typeof labels };

function isList(value: unknown): value is Entry[] {
  return Array.isArray(value) && value.every(item =>
    typeof item === "object" && item !== null && typeof item.name === "string" &&
    typeof item.state === "string" && Object.hasOwn(labels, item.state));
}

export function GlobalEnvironment() {
  const [revision, setRevision] = useState(0);
  const result = useRead("/api/environment", revision, isList);
  const refresh = () => setRevision(n => n + 1);
  return (
    <div className="auth-scroll">
      <section className="auth-page" aria-label="全局环境变量">
        <header className="auth-header">
          <div>
            <h2>环境变量</h2>
            <p>查看默认提供给实验的全局环境变量。</p>
          </div>
          <Refresh onClick={refresh} loading={result.state === "loading"} />
        </header>
        {result.state === "loading" && <p className="auth-empty" role="status">正在读取环境变量…</p>}
        {result.state === "error" && <ReadFailure message="环境变量读取失败，请检查配置文件。" retry={refresh} />}
        {result.state === "ready" && <>
          {result.value.length === 0 ? <div className="auth-empty auth-empty-state">
            <span className="auth-empty-icon"><Variable aria-hidden="true" /></span>
            <h3>暂无全局环境变量</h3>
            <p>由 AI 或用户维护全局配置文件后，刷新即可查看。</p>
          </div> : <>
            <div className="flex items-center justify-between gap-3 pt-5 pb-2 text-xs text-muted-foreground">
              <span>变量名称 · {result.value.length} 项</span>
              <span>配置状态</span>
            </div>
            <dl className="auth-fields" aria-label="环境变量列表">
              {result.value.map(entry => <div key={entry.name} className="flex items-center justify-between gap-4 min-h-14 py-3 border-b border-border">
                <dt className="min-w-0 break-all"><code>{entry.name}</code></dt>
                <dd className="m-0 shrink-0"><span className={cn("auth-status", entry.state === "configured" && "auth-configured", entry.state !== "configured" && "auth-warning")}>{labels[entry.state]}</span></dd>
              </div>)}
            </dl>
          </>}
          <div className="auth-source"><h3>配置来源</h3><code>~/.codex-eval/env.json</code></div>
          <p className="auth-footnote">全局变量在实验启动时读取，实验级配置可以覆盖或取消继承。为保护敏感信息，页面仅展示变量名称和状态，不读取浏览器或宿主环境变量，也不传输变量值。</p>
        </>}
      </section>
    </div>
  );
}
