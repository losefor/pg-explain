import type { DbHealthSample, WaitCountSample } from "../lib/api.ts";
import { count, pct } from "./format.ts";
import { Sparkline } from "./Sparkline.tsx";

const secs = (n: number | null): string =>
  n == null ? "—" : n >= 60 ? `${Math.round(n / 60)}m` : `${Math.round(n)}s`;

/** Latest-value gauge with a sparkline of its recent trend. */
function Gauge({
  label,
  value,
  series,
  color,
}: {
  label: string;
  value: string;
  series: number[];
  color?: string;
}) {
  return (
    <div className="rounded-lg border p-3" style={{ background: "var(--card)" }}>
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="text-xl font-semibold tabular-nums mt-1">{value}</div>
      <div className="mt-1">
        <Sparkline values={series} color={color} />
      </div>
    </div>
  );
}

/** DB-wide health gauges from pg_stat_database deltas over the window. */
export function DbHealth({
  samples,
  waitCounts = [],
}: {
  samples: DbHealthSample[];
  waitCounts?: WaitCountSample[];
}) {
  if (samples.length === 0) {
    return <div className="text-sm text-muted-foreground px-1">No health samples yet.</div>;
  }
  const last = samples[samples.length - 1];
  const series = (pick: (s: DbHealthSample) => number): number[] => samples.map(pick);
  const rollbackRatio = (s: DbHealthSample): number => {
    const total = s.dXactCommit + s.dXactRollback;
    return total > 0 ? s.dXactRollback / total : 0;
  };
  const saturation = (s: DbHealthSample): number =>
    s.maxConnections ? s.numbackends / s.maxConnections : 0;
  const topWaits = [...waitCounts].sort((a, b) => b.n - a.n).slice(0, 6);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Gauge label="Connections" value={`${last?.numbackends ?? 0}`} series={series((s) => s.numbackends)} />
        <Gauge
          label="Connection saturation"
          value={last?.maxConnections ? pct(saturation(last)) : "—"}
          series={series(saturation)}
          color="var(--sev-warn)"
        />
        <Gauge
          label="Commits / interval"
          value={count(last?.dXactCommit ?? 0)}
          series={series((s) => s.dXactCommit)}
          color="var(--sev-info)"
        />
        <Gauge
          label="Rollback rate"
          value={pct(last ? rollbackRatio(last) : null)}
          series={series(rollbackRatio)}
          color="var(--sev-warn)"
        />
        <Gauge
          label="Cache hit"
          value={pct(last?.cacheHitRatio ?? null)}
          series={series((s) => s.cacheHitRatio ?? 0)}
        />
        <Gauge
          label="Deadlocks / interval"
          value={count(last?.dDeadlocks ?? 0)}
          series={series((s) => s.dDeadlocks)}
          color="var(--sev-error)"
        />
        <Gauge
          label="Oldest idle-in-tx"
          value={secs(last?.idleInTxMaxAgeS ?? null)}
          series={series((s) => s.idleInTxMaxAgeS ?? 0)}
          color="var(--sev-error)"
        />
        <Gauge
          label="Oldest open txn"
          value={secs(last?.longestTxnAgeS ?? null)}
          series={series((s) => s.longestTxnAgeS ?? 0)}
          color="var(--sev-warn)"
        />
        <Gauge label="Rows returned" value={count(last?.dTupReturned ?? 0)} series={series((s) => s.dTupReturned)} />
        <Gauge label="Rows inserted" value={count(last?.dTupInserted ?? 0)} series={series((s) => s.dTupInserted)} />
        <Gauge label="Temp bytes" value={count(last?.dTempBytes ?? 0)} series={series((s) => s.dTempBytes)} color="var(--sev-warn)" />
      </div>
      {topWaits.length > 0 && (
        <div className="rounded-lg border p-3" style={{ background: "var(--card)" }}>
          <div className="text-xs uppercase tracking-wide text-muted-foreground mb-2">
            Top wait events (active sessions, this window)
          </div>
          <div className="flex flex-wrap gap-2 text-sm">
            {topWaits.map((w) => (
              <span
                key={`${w.waitEventType}-${w.waitEvent}`}
                className="rounded bg-secondary px-2 py-1 tabular-nums"
              >
                {w.waitEventType === "CPU" ? "CPU" : `${w.waitEventType}: ${w.waitEvent}`} — {w.n}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
