/**
 * GET /api/metrics — Prometheus/OpenMetrics exposition. Mounted under /api so it
 * inherits the existing auth gate for free (session/API-key in team mode, the
 * ephemeral token in local mode) instead of a bespoke auth path for one route.
 * Point a Prometheus scrape_config at this with `metrics_path: /api/metrics`.
 */
import { Hono } from "hono";
import type { MetricsCounters } from "../../monitor/metrics.ts";
import { renderMetrics } from "../../monitor/metrics.ts";
import type { MonitorStore } from "../store/monitor.ts";

export function metricsRoutes(store: MonitorStore, counters: MetricsCounters): Hono {
  const api = new Hono();
  api.get("/api/metrics", (c) =>
    c.text(renderMetrics(store, counters), 200, {
      "content-type": "application/openmetrics-text; version=1.0.0; charset=utf-8",
    }),
  );
  return api;
}
