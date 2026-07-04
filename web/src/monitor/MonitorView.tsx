import { ArrowLeft, Bell, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tab } from "@/components/ui/tab";
import {
  api,
  type ApiError,
  type DbHealthSample,
  type RegressionEvent,
  type TopQuery,
} from "../lib/api.ts";
import { AlertsSettings } from "./AlertsSettings.tsx";
import { Dashboard } from "./Dashboard.tsx";
import { DbHealth } from "./DbHealth.tsx";
import { FingerprintDetail } from "./FingerprintDetail.tsx";
import { Regressions } from "./Regressions.tsx";
import { TopQueries } from "./TopQueries.tsx";

const WINDOWS: { label: string; seconds: number }[] = [
  { label: "15m", seconds: 900 },
  { label: "1h", seconds: 3600 },
  { label: "6h", seconds: 21600 },
  { label: "24h", seconds: 86400 },
];

const REFRESH_MS = 15000;

/** Full-screen monitoring view: DB health gauges + top queries by load. */
export function MonitorView({ onBack }: { onBack: () => void }) {
  const [windowS, setWindowS] = useState(3600);
  const [queries, setQueries] = useState<TopQuery[]>([]);
  const [health, setHealth] = useState<DbHealthSample[]>([]);
  const [events, setEvents] = useState<RegressionEvent[]>([]);
  const [err, setErr] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [showAlerts, setShowAlerts] = useState(false);
  const [tab, setTab] = useState<"overview" | "queries">("overview");

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [top, h, ev] = await Promise.all([
        api.monitor.top(windowS),
        api.monitor.health(windowS),
        api.monitor.events(windowS),
      ]);
      setQueries(top.queries);
      setHealth(h.samples);
      setEvents(ev.events);
      setErr(null);
    } catch (e) {
      setErr(e as ApiError);
    } finally {
      setLoading(false);
    }
  }, [windowS]);

  const regressedIds = new Set(events.map((e) => e.queryid));

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(t);
  }, [refresh]);

  if (selected) {
    return (
      <FingerprintDetail queryid={selected} windowS={windowS} onBack={() => setSelected(null)} />
    );
  }

  if (showAlerts) return <AlertsSettings onBack={() => setShowAlerts(false)} />;

  return (
    <div className="h-screen flex flex-col overflow-hidden">
      <header className="border-b p-4 flex items-center gap-3">
        <Button variant="ghost" size="icon" title="Back to analyze" onClick={onBack}>
          <ArrowLeft className="size-4" />
        </Button>
        <div className="flex-1">
          <div className="font-semibold">Monitor</div>
          <div className="text-xs text-muted-foreground">Live query stats from pg_stat_statements</div>
        </div>
        <div className="flex gap-1" role="group" aria-label="Time window">
          {WINDOWS.map((w) => (
            <Button
              key={w.seconds}
              variant={windowS === w.seconds ? "default" : "secondary"}
              size="sm"
              onClick={() => setWindowS(w.seconds)}
            >
              {w.label}
            </Button>
          ))}
        </div>
        <Button variant="ghost" size="icon" title="Alerts" onClick={() => setShowAlerts(true)}>
          <Bell className="size-4" />
        </Button>
        <Button variant="ghost" size="icon" title="Refresh" onClick={refresh} disabled={loading}>
          <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
        </Button>
      </header>

      <div className="flex-1 overflow-y-auto p-4 space-y-6">
        {err && (
          <div
            className="rounded-lg border-l-4 p-4"
            style={{ borderColor: "var(--sev-error)", background: "var(--card)" }}
          >
            <div className="font-medium">
              {err.title} <span className="text-xs text-muted-foreground">{err.code}</span>
            </div>
            {err.detail && <p className="text-sm mt-1">{err.detail}</p>}
            {err.remediation?.summary && (
              <p className="text-sm mt-1">
                <b>Fix:</b> {err.remediation.summary}
              </p>
            )}
          </div>
        )}

        <div className="flex gap-2" role="tablist" aria-label="Monitor view">
          <Tab active={tab === "overview"} onClick={() => setTab("overview")}>Overview</Tab>
          <Tab active={tab === "queries"} onClick={() => setTab("queries")}>Queries</Tab>
        </div>

        {tab === "overview" ? (
          <>
            <Dashboard onSelectQuery={setSelected} />
            <section className="space-y-3">
              <h2 className="text-sm uppercase tracking-wide text-muted-foreground">Database health</h2>
              <DbHealth samples={health} />
            </section>
          </>
        ) : (
          <>
            {events.length > 0 && (
              <section className="space-y-3">
                <h2 className="text-sm uppercase tracking-wide text-muted-foreground">Regressions</h2>
                <Regressions events={events} onSelect={setSelected} />
              </section>
            )}
            <section className="space-y-3">
              <h2 className="text-sm uppercase tracking-wide text-muted-foreground">Top queries by total time</h2>
              <div className="rounded-lg border" style={{ background: "var(--card)" }}>
                <TopQueries queries={queries} onSelect={setSelected} regressedIds={regressedIds} />
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
