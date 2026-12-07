import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Folder, FolderOpen, KeyRound, PanelLeftClose, Plug, RefreshCw, Variable, type LucideIcon } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

type Workspace = { name: string };
type Session = { id: string | null; title: string | null; archived: boolean; error?: "SESSION_PARSE_FAILED" | "SESSION_ID_CONFLICT" };
type Collection<T> = { state: "loading" | "ready" | "error"; items: T[] };

function useCollection<T>(url: string | null, revision: number, isItem: (value: unknown) => value is T) {
  const [data, setData] = useState<Collection<T>>({ state: "loading", items: [] });
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    setData(previous => ({ state: "loading", items: previous.items }));
    fetch(url, { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        if (!response.ok) throw new Error("Unable to read navigation");
        const items: unknown = await response.json();
        if (!Array.isArray(items) || !items.every(isItem)) throw new Error("Invalid navigation data");
        if (!controller.signal.aborted) setData({ state: "ready", items });
      })
      .catch(() => {
        if (!controller.signal.aborted) setData({ state: "error", items: [] });
      });
    return () => controller.abort();
  }, [url, revision, isItem]);
  return data;
}

const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isWorkspace = (v: unknown): v is Workspace => object(v) && typeof v.name === "string";
const isSession = (v: unknown): v is Session => object(v)
  && (v.id === null || typeof v.id === "string")
  && (v.title === null || typeof v.title === "string") && typeof v.archived === "boolean"
  && (v.error===undefined||v.error==="SESSION_PARSE_FAILED"||v.error==="SESSION_ID_CONFLICT");

const resources: { key: string; label: string; icon: LucideIcon }[] = [
  { key: "model", label: "模型认证", icon: KeyRound },
  { key: "mcp", label: "共享 MCP", icon: Plug },
  { key: "env", label: "环境变量", icon: Variable },
];

type SelectProps = { selected: string | null; onSelect: (key: string) => void };
type SidebarProps = SelectProps & { hidden: boolean; onClose: () => void; closeRef: React.RefObject<HTMLButtonElement | null> };

function NavButton({ label, icon: Icon, active, onClick }: { label: string; icon: LucideIcon; active: boolean; onClick: () => void }) {
  return (
    <button type="button" className="nav-row" aria-current={active ? "page" : undefined} onClick={onClick}>
      <Icon aria-hidden="true" />
      <span className="nav-label">{label}</span>
    </button>
  );
}

function Experiment({ workspace, open, onOpen, selected, onSelect, revision }: SelectProps & {
  workspace: Workspace; open: boolean; onOpen: (open: boolean) => void; revision: number;
}) {
  const [retry, setRetry] = useState(0);
  const data = useCollection(open ? "/api/workspaces/" + encodeURIComponent(workspace.name) + "/sessions" : null, revision + retry, isSession);
  const key = "workspace:" + workspace.name;
  return (
    <Collapsible open={open} onOpenChange={onOpen}>
      <div className={cn("experiment-row", selected === key && "nav-active")}>
        <button type="button" className="experiment-select" aria-current={selected === key ? "page" : undefined}
          title={workspace.name} onClick={() => onSelect(key)}>
          {open ? <FolderOpen aria-hidden="true" /> : <Folder aria-hidden="true" />}
          <span className="nav-label">{workspace.name}</span>
        </button>
        <CollapsibleTrigger asChild>
          <button type="button" className="nav-icon-button" aria-label={(open ? "收起 " : "展开 ") + workspace.name}>
            {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
          </button>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <div className="session-list">
          {data.state === "loading" && <p className="nav-note" role="status">正在读取会话…</p>}
          {data.state === "error" && (
            <div className="nav-note" role="alert">会话读取失败 <button type="button" className="nav-retry" onClick={() => setRetry(n => n + 1)}>重试</button></div>
          )}
          {data.state === "ready" && data.items.length === 0 && <p className="nav-note">暂无会话</p>}
          {data.state !== "error" && data.items.map((session, index) => {
            const sessionKey = "session:" + workspace.name + ":" + session.id;
            const title = session.title || (session.id ? "未命名会话 · " + session.id.slice(0, 8) : session.error ? "损坏的会话" : "无法识别的会话");
            return <button key={session.id ?? "unidentified-" + index} type="button" disabled={!session.id||!!session.error}
              className="session-row" aria-current={session.id && selected === sessionKey ? "page" : undefined}
              title={title + (session.archived ? "（已归档）" : "") + (session.error ? "（记录读取异常）" : "")}
              onClick={() => { if (session.id&&!session.error) onSelect(sessionKey); }}>
              <span className="nav-label">{title}</span>
              {session.archived && <span className="session-archived">归档</span>}
              {session.error && <span className="session-archived">读取异常</span>}
            </button>;
          })}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function AppSidebar({ hidden, onClose, closeRef, selected, onSelect }: SidebarProps) {
  const [revision, setRevision] = useState(0);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const list = useCollection("/api/workspaces", revision, isWorkspace);
  return (
    <aside className="app-sidebar" hidden={hidden} aria-label="侧边栏">
      <header className="sidebar-header">
        <h1>Codex Eval</h1>
        <button ref={closeRef} type="button" className="nav-icon-button" aria-label="收起侧边栏" onClick={onClose}>
          <PanelLeftClose aria-hidden="true" />
        </button>
      </header>
      <nav className="sidebar-navigation" aria-label="主导航">
        <div className="resource-nav">
          {resources.map(item => <NavButton key={item.key} label={item.label} icon={item.icon}
            active={selected === item.key} onClick={() => onSelect(item.key)} />)}
        </div>
        <div className="experiment-nav">
          <div className="sidebar-section-heading">
            <h2>实验环境</h2>
            <button className="nav-icon-button" type="button" aria-label="刷新实验列表" title="刷新实验列表" onClick={() => setRevision(n => n + 1)}>
              <RefreshCw aria-hidden="true" />
            </button>
          </div>
          {list.state === "loading" && <p className="nav-note" role="status">正在读取实验…</p>}
          {list.state === "error" && <div className="nav-note" role="alert">实验读取失败 <button type="button" className="nav-retry" onClick={() => setRevision(n => n + 1)}>重试</button></div>}
          {list.state === "ready" && list.items.length === 0 && <p className="nav-note">暂无实验</p>}
          {list.state !== "error" && list.items.map(workspace =>
            <Experiment key={workspace.name} workspace={workspace}
              selected={selected} onSelect={onSelect} revision={revision}
              open={Object.hasOwn(expanded, workspace.name) && expanded[workspace.name]}
              onOpen={open => setExpanded(current => ({ ...current, [workspace.name]: open }))} />
          )}
        </div>
      </nav>
    </aside>
  );
}
