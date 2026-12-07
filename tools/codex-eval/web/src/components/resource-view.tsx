import { useEffect, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

type Load<T> = { state: "loading" } | { state: "ready"; value: T } | { state: "error"; missing: boolean };
export function useRead<T>(url: string, revision: number, validate: (v: unknown) => v is T) {
  const [result, setResult] = useState<{ url: string; revision: number; data: Load<T> }>({ url, revision, data: { state: "loading" } });
  useEffect(() => {
    const controller = new AbortController();
    const set = (data: Load<T>) => { if (!controller.signal.aborted) setResult({ url, revision, data }); };
    fetch(url, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) { set({ state: "error", missing: response.status === 404 }); return; }
        const value: unknown = await response.json();
        if (!validate(value)) throw new Error("Unexpected response");
        set({ state: "ready", value });
      })
      .catch(() => set({ state: "error", missing: false }));
    return () => controller.abort();
  }, [url, revision, validate]);
  return result.url === url && result.revision === revision ? result.data : { state: "loading" } as const;
}

export function Refresh({ onClick, loading }: { onClick: () => void; loading: boolean }) {
  return <Button type="button" variant="outline" size="sm" className="auth-refresh" disabled={loading} onClick={onClick}>
    <RefreshCw aria-hidden="true" />刷新
  </Button>;
}
export function ReadFailure({ message, retry }: { message: string; retry: () => void }) {
  return <div className="auth-empty" role="alert"><p>{message}</p>
    <Button type="button" variant="outline" size="sm" onClick={retry}>重试</Button>
  </div>;
}
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="auth-field"><dt>{label}</dt><dd>{children}</dd></div>;
}
