import type { DbHealthSample } from "../lib/api.ts";
import { count, pct } from "./format.ts";
import { Sparkline } from "./Sparkline.tsx";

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
export function DbHealth({ samples }: { samples: DbHealthSample[] }) {
  if (samples.length === 0) {
    return <div className="text-sm text-muted-foreground px-1">No health samples yet.</div>;
  }
  const last = samples[samples.length - 1];
  const series = (pick: (s: DbHealthSample) => number): number[] => samples.map(pick);
  const rollbackRatio = (s: DbHealthSample): number => {
    const total = s.dXactCommit + s.dXactRollback;
    return total > 0 ? s.dXactRollback / total : 0;
  };
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
      <Gauge label="Connections" value={`${last?.numbackends ?? 0}`} series={series((s) => s.numbackends)} />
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
      <Gauge label="Rows returned" value={count(last?.dTupReturned ?? 0)} series={series((s) => s.dTupReturned)} />
      <Gauge label="Rows inserted" value={count(last?.dTupInserted ?? 0)} series={series((s) => s.dTupInserted)} />
      <Gauge label="Temp bytes" value={count(last?.dTempBytes ?? 0)} series={series((s) => s.dTempBytes)} color="var(--sev-warn)" />
    </div>
  );
}
