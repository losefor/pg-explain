import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { fmtBytes } from "../lib/utils.ts";
import { api, type AlertDelivery, type DbHealthSample, type RegressionEvent } from "../lib/api.ts";
import { count } from "./format.ts";
import { type Annotation, type Series, TimeSeriesChart } from "./TimeSeriesChart.tsx";

const WINDOWS = [
  { label: "1h", s: 3600 },
  { label: "6h", s: 21600 },
  { label: "24h", s: 86400 },
  { label: "7d", s: 604800 },
];

const SEV_INFO = "var(--sev-info)";
const SEV_WARN = "var(--sev-warn)";
const SEV_ERR = "var(--sev-error)";

/** Incident-navigation dashboard: linked time-range charts with alert/regression
 *  annotations, click-drag zoom, and a synced crosshair. Land on a spike, see what fired. */
export function Dashboard({
  onSelectQuery,
  project,
}: {
  onSelectQuery: (queryid: string) => void;
  project?: string;
}) {
  const [windowS, setWindowS] = useState(21600);
  const [health, setHealth] = useState<DbHealthSample[]>([]);
  const [events, setEvents] = useState<RegressionEvent[]>([]);
  const [deliveries, setDeliveries] = useState<AlertDelivery[]>([]);
  const [domain, setDomain] = useState<[number, number] | null>(null);
  const [hoverT, setHoverT] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    const [h, e, d] = await Promise.all([
      api.monitor.health(windowS, project),
      api.monitor.events(windowS, project),
      api.monitor.deliveries(windowS, project).catch(() => ({ deliveries: [] })),
    ]);
    setHealth(h.samples);
    setEvents(e.events);
    setDeliveries(d.deliveries);
    // Reset the visible window whenever the range selector changes.
    const now = Date.now();
    setDomain([now - windowS * 1000, now]);
  }, [windowS, project]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 15000);
    return () => clearInterval(t);
  }, [refresh]);

  if (!domain) return null;

  const series = (pick: (s: DbHealthSample) => number, label: string, color: string): Series => ({
    label,
    color,
    points: health.map((s) => [s.bucketTs, pick(s)] as [number, number]),
  });

  const annotations: Annotation[] = [
    ...events.map((e) => ({ t: e.ts, color: SEV_WARN, label: `${e.kind}: ${e.detail}` })),
    ...deliveries.map((d) => ({ t: d.ts, color: SEV_ERR, label: `alert: ${d.ruleId} (${d.status})` })),
  ];

  const shared = {
    domain,
    annotations,
    hoverT,
    onHover: setHoverT,
    onZoom: (from: number, to: number) => setDomain([from, to]),
  };
  const zoomed = domain[0] !== undefined && Date.now() - domain[1] > 1000;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <div className="flex gap-1" role="group" aria-label="Time range">
          {WINDOWS.map((w) => (
            <Button
              key={w.s}
              size="sm"
              variant={windowS === w.s ? "default" : "secondary"}
              onClick={() => setWindowS(w.s)}
            >
              {w.label}
            </Button>
          ))}
        </div>
        {zoomed && (
          <Button size="sm" variant="ghost" onClick={() => setDomain([Date.now() - windowS * 1000, Date.now()])}>
            Reset zoom
          </Button>
        )}
        <span className="text-xs text-muted-foreground ml-auto">
          drag a chart to zoom · dashed lines = regressions/alerts
        </span>
      </div>

      {health.length === 0 ? (
        <div className="text-sm text-muted-foreground p-6 text-center rounded-lg border" style={{ background: "var(--card)" }}>
          No health samples in this range yet. Leave <code>pg-explain monitor</code> running.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <TimeSeriesChart
            title="Transactions / interval"
            series={[series((s) => s.dXactCommit, "commit", SEV_INFO), series((s) => s.dXactRollback, "rollback", SEV_WARN)]}
            format={count}
            {...shared}
          />
          <TimeSeriesChart
            title="Cache hit %"
            series={[{ label: "cache", color: SEV_INFO, points: health.map((s) => [s.bucketTs, (s.cacheHitRatio ?? 0) * 100]) }]}
            format={(v) => `${v.toFixed(0)}%`}
            {...shared}
          />
          <TimeSeriesChart
            title="Connections"
            series={[series((s) => s.numbackends, "backends", SEV_INFO)]}
            format={(v) => `${v.toFixed(0)}`}
            {...shared}
          />
          <TimeSeriesChart
            title="Deadlocks / interval"
            series={[series((s) => s.dDeadlocks, "deadlocks", SEV_ERR)]}
            format={count}
            {...shared}
          />
          <TimeSeriesChart
            title="Rows returned / fetched"
            series={[series((s) => s.dTupReturned, "returned", SEV_INFO), series((s) => s.dTupFetched, "fetched", SEV_WARN)]}
            format={count}
            {...shared}
          />
          <TimeSeriesChart
            title="Temp bytes / interval"
            series={[series((s) => s.dTempBytes, "temp", SEV_WARN)]}
            format={fmtBytes}
            {...shared}
          />
        </div>
      )}

      {(events.length > 0 || deliveries.length > 0) && (
        <div className="text-xs text-muted-foreground">
          {events.length} regression event(s), {deliveries.length} alert delivery(ies) in range.
          {events[0] && (
            <button
              type="button"
              className="ml-2 underline"
              onClick={() => onSelectQuery(events[0]?.queryid ?? "")}
            >
              open latest regressed query
            </button>
          )}
        </div>
      )}
    </div>
  );
}
