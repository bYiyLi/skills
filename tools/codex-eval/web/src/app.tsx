import { useRef, useState } from "react";
import { PanelLeftOpen } from "lucide-react";
import { AppSidebar } from "@/components/app-sidebar";
import { ModelAuth } from "@/components/model-auth";
import { SharedMcp } from "@/components/shared-mcp";
import { GlobalEnvironment } from "@/components/global-environment";
import { WorkspaceDetail } from "@/components/workspace-detail";
import { SessionViewer } from "@/components/session-viewer";

export function App() {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const toggleSidebar = (open: boolean) => {
    setSidebarOpen(open);
    requestAnimationFrame(() => (open ? closeRef : openRef).current?.focus());
  };
  const select = (key: string) => {
    setSelected(key);
    if ((key === "model" || key === "mcp" || key === "env" || key.startsWith("workspace:") || key.startsWith("session:")) && window.matchMedia("(max-width: 480px)").matches) toggleSidebar(false);
  };
  return (
    <div className="app-shell">
      <AppSidebar hidden={!sidebarOpen} closeRef={closeRef} onClose={() => toggleSidebar(false)}
        selected={selected} onSelect={select} />
      {!sidebarOpen && <button ref={openRef} type="button" className="nav-icon-button sidebar-reopen"
        aria-label="展开侧边栏" onClick={() => toggleSidebar(true)}><PanelLeftOpen aria-hidden="true" /></button>}
      <main className="app-content" aria-label="内容区">{selected === "model" && <ModelAuth />}{selected === "mcp" && <SharedMcp />}{selected === "env" && <GlobalEnvironment />}{selected?.startsWith("workspace:") && <WorkspaceDetail key={selected} name={selected.slice("workspace:".length)} />}{selected?.startsWith("session:") && <SessionViewer key={selected} workspace={selected.split(":")[1]} id={selected.split(":").slice(2).join(":")} />}</main>
    </div>
  );
}
