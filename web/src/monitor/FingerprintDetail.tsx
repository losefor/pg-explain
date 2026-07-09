import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Results } from "../components/Results.tsx";
import { api, type ApiError, type MonitorFingerprint, type QueryStatsSample } from "../lib/api.ts";
import { ms, pct } from "./format.ts";
import { Sparkline } from "./Sparkline.tsx";

/** Per-fingerprint detail: metric sparklines + the analyze() report (findings + plan graph). */
export function FingerprintDetail({
  queryid,
  windowS,
  project,
  onBack,
}: {
  queryid: string;
  windowS: number;
  project?: string;
  onBack: () => void;
}) {
  const [fp, setFp] = useState<MonitorFingerprint | null>(null);
  const [samples, setSamples] = useState<QueryStatsSample[]>([]);
  const [err, setErr] = useState<ApiError | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.monitor
      .fingerprint(queryid, windowS, project)
      .then((r) => {
        if (cancelled) return;
        setFp(r.fingerprint);
        setSamples(r.samples);
        setErr(null);
      })
      .catch((e) => !cancelled && setErr(e as ApiError));
    return () => {
      cancelled = true;
    };
  }, [queryid, windowS, project]);

  const meanSeries = samples.map((s) => s.meanExecMs ?? 0);
  const callSeries = samples.map((s) => s.dCalls);

  return (
    <div className="h-screen flex flex-col overflow-hidden">
      <header className="border-b p-4 flex items-center gap-3">
        <Button variant="ghost" size="icon" title="Back to top queries" onClick={onBack}>
          <ArrowLeft className="size-4" />
        </Button>
        <div className="min-w-0 flex-1">
          <div className="font-semibold">Query fingerprint</div>
          <code className="text-xs text-muted-foreground truncate block">{queryid}</code>
        </div>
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
          </div>
        )}

        {fp && (
          <>
            <pre className="rounded-lg border p-3 text-xs overflow-x-auto" style={{ background: "var(--card)" }}>
              <code>{fp.normalizedSql}</code>
            </pre>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <Metric label="Mean time" value={samples.length ? ms(meanSeries[meanSeries.length - 1] ?? 0) : "—"} series={meanSeries} />
              <Metric label="Calls / interval" value={`${callSeries[callSeries.length - 1] ?? 0}`} series={callSeries} />
              <Metric label="Cache hit" value={pct(samples[samples.length - 1]?.cacheHitRatio ?? null)} series={samples.map((s) => s.cacheHitRatio ?? 0)} />
              <div className="rounded-lg border p-3" style={{ background: "var(--card)" }}>
                <div className="text-xs uppercase tracking-wide text-muted-foreground">Plan source</div>
                <div className="text-sm font-medium mt-1">{fp.planSource ?? "not captured yet"}</div>
              </div>
            </div>

            {fp.report ? (
              <Results report={fp.report} stats={[]} />
            ) : (
              <div className="text-sm text-muted-foreground rounded-lg border p-4" style={{ background: "var(--card)" }}>
                No plan captured yet. The collector cost-only-EXPLAINs hot and new queries on its
                next ticks (parameterized queries need PostgreSQL 16+).
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Metric({ label, value, series }: { label: string; value: string; series: number[] }) {
  return (
    <div className="rounded-lg border p-3" style={{ background: "var(--card)" }}>
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="text-xl font-semibold tabular-nums mt-1">{value}</div>
      <div className="mt-1">
        <Sparkline values={series} />
      </div>
    </div>
  );
}
