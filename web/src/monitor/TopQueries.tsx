import { SEV_COLOR } from "../lib/severity.ts";
import type { TopQuery } from "../lib/api.ts";
import { count, ms, pct } from "./format.ts";

/** Queries ranked by total execution time over the window — the load hotspots. */
export function TopQueries({
  queries,
  onSelect,
  regressedIds,
}: {
  queries: TopQuery[];
  onSelect: (queryid: string) => void;
  regressedIds?: Set<string>;
}) {
  if (queries.length === 0) {
    return (
      <div className="text-sm text-muted-foreground p-6 text-center">
        No query activity recorded yet in this window. Leave <code>pg-explain monitor</code> running
        and refresh.
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-muted-foreground border-b">
            <th className="py-2 px-2 font-medium">Query</th>
            <th className="py-2 px-2 font-medium text-right">Total</th>
            <th className="py-2 px-2 font-medium text-right">Mean</th>
            <th className="py-2 px-2 font-medium text-right">Calls</th>
            <th className="py-2 px-2 font-medium text-right">Rows</th>
            <th className="py-2 px-2 font-medium text-right">Cache</th>
          </tr>
        </thead>
        <tbody>
          {queries.map((q) => (
            <tr
              key={q.queryid}
              className="border-b border-[var(--border)] align-top cursor-pointer hover:bg-[var(--muted)]"
              onClick={() => onSelect(q.queryid)}
            >
              <td className="py-2 px-2 max-w-[36rem]">
                <div className="flex items-center gap-2">
                  {q.latestWorstSeverity && (
                    <span
                      className="size-2 rounded-full shrink-0"
                      style={{ background: SEV_COLOR[q.latestWorstSeverity] }}
                      title={q.latestVerdict ?? undefined}
                    />
                  )}
                  <code className="truncate block text-xs">{q.normalizedSql}</code>
                  {regressedIds?.has(q.queryid) && (
                    <span
                      className="text-[10px] font-medium rounded px-1 py-0.5 shrink-0"
                      style={{ background: "var(--sev-warn)", color: "white" }}
                      title="Recent regression"
                    >
                      ⚠ regressed
                    </span>
                  )}
                </div>
              </td>
              <td className="py-2 px-2 text-right tabular-nums font-medium">{ms(q.totalExecMs)}</td>
              <td className="py-2 px-2 text-right tabular-nums">
                {q.meanExecMs == null ? "—" : ms(q.meanExecMs)}
              </td>
              <td className="py-2 px-2 text-right tabular-nums">{count(q.calls)}</td>
              <td className="py-2 px-2 text-right tabular-nums">{count(q.rows)}</td>
              <td className="py-2 px-2 text-right tabular-nums">{pct(q.cacheHitRatio)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
