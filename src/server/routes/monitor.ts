/**
 * Read-only `/api/monitor/*` routes over the monitor store. GET-only — the
 * collector is the only writer. These inherit the app's bearer-token + Host/Origin
 * + CSP hardening (createApp wraps every route). A `window` query param (seconds,
 * default 1h) bounds the time range; `project` selects a project by name.
 */
import { Hono } from "hono";
import type { MonitorStore } from "../store/monitor.ts";

const DEFAULT_WINDOW_S = 3600;
const MAX_WINDOW_S = 30 * 24 * 3600; // 30 days

/** Resolve the ?window= seconds (clamped) into an absolute since-timestamp. */
function since(c: { req: { query: (k: string) => string | undefined } }, now: number): number {
  const raw = Number(c.req.query("window"));
  const windowS = Number.isFinite(raw) && raw > 0 ? Math.min(raw, MAX_WINDOW_S) : DEFAULT_WINDOW_S;
  return now - windowS * 1000;
}

export function monitorRoutes(store: MonitorStore): Hono {
  const api = new Hono();

  const projectId = (name?: string): string => store.resolveProject(name || "default");

  api.get("/api/monitor/top", (c) => {
    const limit = Math.min(Number(c.req.query("limit")) || 50, 200);
    const rows = store.topQueries(projectId(c.req.query("project")), since(c, Date.now()), limit);
    return c.json({ queries: rows });
  });

  api.get("/api/monitor/health", (c) =>
    c.json({ samples: store.dbHealth(projectId(c.req.query("project")), since(c, Date.now())) }),
  );

  api.get("/api/monitor/events", (c) => {
    const limit = Math.min(Number(c.req.query("limit")) || 100, 500);
    return c.json({
      events: store.listEvents(projectId(c.req.query("project")), since(c, Date.now()), limit),
    });
  });

  api.get("/api/monitor/fingerprints/:queryid", (c) => {
    const pid = projectId(c.req.query("project"));
    const queryid = c.req.param("queryid");
    const fingerprint = store.getFingerprint(pid, queryid);
    if (!fingerprint) {
      return c.json({ error: { code: "PGX_NOT_FOUND", title: "No such query fingerprint" } }, 404);
    }
    return c.json({
      fingerprint,
      samples: store.fingerprintSamples(pid, queryid, since(c, Date.now())),
    });
  });

  return api;
}
