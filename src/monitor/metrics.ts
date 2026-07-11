/**
 * Prometheus/OpenMetrics exposition for `GET /metrics`. Hand-rendered text (no
 * client lib): gauges read from the latest samples already in the monitor store;
 * counters live in an in-memory, per-process registry — correct because `serve`
 * is single-process (Stage 3's invariant), so there's nothing to reconcile across
 * instances.
 */
import type { MonitorStore } from "../server/store/monitor.ts";

const TOP_K = 10; // cardinality cap on pgx_top_query_mean_ms

export interface MetricsCounters {
  ticks: Map<string, number>;
  failures: Map<string, number>;
  captures: Map<string, number>;
}

/** Fresh, empty counters. One instance lives for the process lifetime of `serve`. */
export function newCounters(): MetricsCounters {
  return { ticks: new Map(), failures: new Map(), captures: new Map() };
}

function bump(m: Map<string, number>, key: string): void {
  m.set(key, (m.get(key) ?? 0) + 1);
}

export const recordTick = (c: MetricsCounters, project: string): void => bump(c.ticks, project);
export const recordFailure = (c: MetricsCounters, project: string): void =>
  bump(c.failures, project);
export const recordCapture = (c: MetricsCounters, project: string): void =>
  bump(c.captures, project);

const esc = (v: string): string => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
const labels = (kv: Record<string, string>): string =>
  Object.entries(kv)
    .map(([k, v]) => `${k}="${esc(v)}"`)
    .join(",");

interface Metric {
  name: string;
  type: "gauge" | "counter";
  help: string;
  samples: { labels: Record<string, string>; value: number }[];
}

function render(metrics: Metric[]): string {
  const lines: string[] = [];
  for (const m of metrics) {
    lines.push(`# HELP ${m.name} ${m.help}`);
    lines.push(`# TYPE ${m.name} ${m.type}`);
    for (const s of m.samples) lines.push(`${m.name}{${labels(s.labels)}} ${s.value}`);
  }
  lines.push("# EOF");
  return `${lines.join("\n")}\n`;
}

/** Render the full exposition text for every project currently known to the store. */
export function renderMetrics(
  store: MonitorStore,
  counters: MetricsCounters,
  now: number = Date.now(),
): string {
  const projects = store.listProjects();

  const cacheHit: Metric["samples"] = [];
  const numbackends: Metric["samples"] = [];
  const lastTick: Metric["samples"] = [];
  const topQueryMs: Metric["samples"] = [];

  for (const p of projects) {
    const health = store.dbHealth(p.id, now - 86_400_000);
    const latest = health.at(-1);
    if (latest) {
      if (latest.cacheHitRatio != null)
        cacheHit.push({ labels: { project: p.name }, value: latest.cacheHitRatio });
      numbackends.push({ labels: { project: p.name }, value: latest.numbackends });
    }
    if (p.lastTickTs != null)
      lastTick.push({ labels: { project: p.name }, value: p.lastTickTs / 1000 });

    for (const q of store.topQueries(p.id, now - 3_600_000, TOP_K)) {
      if (q.meanExecMs != null)
        topQueryMs.push({ labels: { project: p.name, queryid: q.queryid }, value: q.meanExecMs });
    }
  }

  const counterSamples = (m: Map<string, number>): Metric["samples"] =>
    [...m.entries()].map(([project, value]) => ({ labels: { project }, value }));

  return render([
    {
      name: "pgx_cache_hit_ratio",
      type: "gauge",
      help: "Buffer cache hit ratio, 0-1.",
      samples: cacheHit,
    },
    {
      name: "pgx_numbackends",
      type: "gauge",
      help: "Active backend connections.",
      samples: numbackends,
    },
    {
      name: "pgx_agent_last_tick_seconds",
      type: "gauge",
      help: "Unix timestamp of the collector's last tick attempt.",
      samples: lastTick,
    },
    {
      name: "pgx_top_query_mean_ms",
      type: "gauge",
      help: `Mean exec time (ms) for the top ${TOP_K} queries by total time in the last hour.`,
      samples: topQueryMs,
    },
    {
      name: "pgx_ticks_total",
      type: "counter",
      help: "Collector ticks since process start.",
      samples: counterSamples(counters.ticks),
    },
    {
      name: "pgx_tick_failures_total",
      type: "counter",
      help: "Failed collector ticks since process start.",
      samples: counterSamples(counters.failures),
    },
    {
      name: "pgx_captures_total",
      type: "counter",
      help: "Plan captures attempted since process start.",
      samples: counterSamples(counters.captures),
    },
  ]);
}
