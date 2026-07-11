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

  // Read-only project resolution: a GET must never create a project. A typo'd
  // ?project= used to seed a row (unbounded growth from reads) — now it returns empty.
  const readId = (name?: string): string | null => store.getProject(name || "default");

  api.get("/api/monitor/projects", (c) => c.json({ projects: store.listProjects() }));

  api.get("/api/monitor/top", (c) => {
    const pid = readId(c.req.query("project"));
    if (!pid) return c.json({ queries: [] });
    const limit = Math.min(Number(c.req.query("limit")) || 50, 200);
    return c.json({ queries: store.topQueries(pid, since(c, Date.now()), limit) });
  });

  api.get("/api/monitor/health", (c) => {
    const pid = readId(c.req.query("project"));
    return c.json({ samples: pid ? store.dbHealth(pid, since(c, Date.now())) : [] });
  });

  api.get("/api/monitor/activity", (c) => {
    const pid = readId(c.req.query("project"));
    return c.json({ waitCounts: pid ? store.activitySamples(pid, since(c, Date.now())) : [] });
  });

  api.get("/api/monitor/events", (c) => {
    const pid = readId(c.req.query("project"));
    if (!pid) return c.json({ events: [] });
    const limit = Math.min(Number(c.req.query("limit")) || 100, 500);
    return c.json({ events: store.listEvents(pid, since(c, Date.now()), limit) });
  });

  api.get("/api/monitor/fingerprints/:queryid", (c) => {
    const pid = readId(c.req.query("project"));
    if (!pid) return c.json({ error: { code: "PGX_NOT_FOUND", title: "No such project" } }, 404);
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
