import type { RegressionEvent } from "../lib/api.ts";

const KIND_LABEL: Record<RegressionEvent["kind"], string> = {
  plan_shape: "Plan changed",
  new_finding: "New finding",
  slower: "Slower",
};

const KIND_COLOR: Record<RegressionEvent["kind"], string> = {
  plan_shape: "var(--sev-warn)",
  new_finding: "var(--sev-warn)",
  slower: "var(--sev-error)",
};

/** Recent regression events — click one to open the affected query. */
export function Regressions({
  events,
  onSelect,
}: {
  events: RegressionEvent[];
  onSelect: (queryid: string) => void;
}) {
  return (
    <div className="rounded-lg border divide-y" style={{ background: "var(--card)" }}>
      {events.map((e) => (
        <button
          type="button"
          key={e.id}
          onClick={() => onSelect(e.queryid)}
          className="w-full text-left px-3 py-2 flex items-center gap-3 hover:bg-[var(--muted)]"
        >
          <span
            className="text-xs font-medium rounded px-1.5 py-0.5 shrink-0"
            style={{ background: KIND_COLOR[e.kind], color: "white" }}
          >
            {KIND_LABEL[e.kind]}
          </span>
          <span className="text-sm truncate flex-1">{e.detail}</span>
          <code className="text-xs text-muted-foreground shrink-0">{e.queryid}</code>
        </button>
      ))}
    </div>
  );
}
