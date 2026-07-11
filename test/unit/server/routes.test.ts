import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../../../src/config.ts";
import { createApp } from "../../../src/server/app.ts";
import { hashPassword, newApiKey } from "../../../src/server/auth.ts";
import { openAuthStore } from "../../../src/server/store/auth.ts";
import { openMonitorStore } from "../../../src/server/store/monitor.ts";
import { openStore } from "../../../src/server/store/sqlite.ts";

const plan = readFileSync(
  fileURLToPath(new URL("../../fixtures/seq-scan-large.json", import.meta.url)),
  "utf8",
);

let app: ReturnType<typeof createApp>;
beforeAll(() => {
  app = createApp({
    webRoot: "/nonexistent",
    store: openStore(":memory:"),
    config: DEFAULT_CONFIG,
  });
});

const post = (path: string, body: unknown) =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

// biome-ignore lint/suspicious/noExplicitAny: tests read dynamic JSON responses.
const json = (res: Response): Promise<any> => res.json();

describe("studio API routes", () => {
  it("GET /api/meta returns app metadata", async () => {
    const res = await app.request("/api/meta");
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.app).toBe("pgexplain");
    expect(Array.isArray(body.formats)).toBe(true);
    expect(body.passwordStorage).toBe("file"); // no keychain injected in tests
  });

  it("sets security headers on every response, no-store on /api only", async () => {
    const api = await app.request("/api/meta");
    expect(api.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(api.headers.get("x-content-type-options")).toBe("nosniff");
    expect(api.headers.get("x-frame-options")).toBe("DENY");
    expect(api.headers.get("referrer-policy")).toBe("no-referrer");
    expect(api.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(api.headers.get("cache-control")).toBe("no-store");

    const spa = await app.request("/");
    expect(spa.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(spa.headers.get("cache-control")).toBeNull();
  });

  it("GET /healthz is a bare liveness pulse, unauthenticated", async () => {
    const secured = createApp({
      webRoot: "/nonexistent",
      store: openStore(":memory:"),
      config: DEFAULT_CONFIG,
      authToken: "s3cret",
    });
    const res = await secured.request("/healthz"); // no Authorization header
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true });
  });

  it("GET /readyz reports ok with no monitor store attached", async () => {
    const res = await app.request("/readyz");
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true });
  });

  it("GET /readyz reflects a fresh project as ready and a stale one as not", async () => {
    const monitorStore = openMonitorStore(":memory:");
    const withMonitor = createApp({
      webRoot: "/nonexistent",
      store: openStore(":memory:"),
      monitorStore,
      config: DEFAULT_CONFIG,
    });
    // Only "default" exists, never ticked (no collector) — not stale, not errored.
    let res = await withMonitor.request("/readyz");
    expect(res.status).toBe(200);
    expect((await json(res)).ok).toBe(true);

    // A project with a heartbeat older than the staleness threshold flips readyz.
    const id = monitorStore.resolveProject("prod");
    monitorStore.recordTick(id, Date.now() - 10 * 60 * 1000);
    res = await withMonitor.request("/readyz");
    const body = await json(res);
    expect(res.status).toBe(503);
    expect(body.ok).toBe(false);
    expect(body.stale).toContain("prod");

    // A fresh tick clears staleness; an error still fails readiness.
    monitorStore.recordTick(id, Date.now(), "connection refused");
    res = await withMonitor.request("/readyz");
    const body2 = await json(res);
    expect(res.status).toBe(503);
    expect(body2.errored).toContain("prod");
    monitorStore.close();
  });

  it("GET /api/metrics is auth-gated like any other /api route and exposes OpenMetrics text", async () => {
    const monitorStore = openMonitorStore(":memory:");
    const withMonitor = createApp({
      webRoot: "/nonexistent",
      store: openStore(":memory:"),
      monitorStore,
      config: DEFAULT_CONFIG,
      authToken: "m3trics-token",
    });
    const unauthed = await withMonitor.request("/api/metrics");
    expect(unauthed.status).toBe(401);

    const res = await withMonitor.request("/api/metrics", {
      headers: { authorization: "Bearer m3trics-token" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("openmetrics-text");
    const text = await res.text();
    expect(text).toContain("# TYPE pgx_ticks_total counter");
    expect(text.trim().endsWith("# EOF")).toBe(true);
    monitorStore.close();
  });

  it("POST /api/analyze returns a report and saves history", async () => {
    const res = await post("/api/analyze", { plan });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.schemaVersion).toBe(1);
    expect(body.runId).toBeTruthy();
    expect(body.diagnostics.some((d: { code: string }) => d.code === "PGX_SEQ_SCAN_LARGE")).toBe(
      true,
    );

    const history = await json(await app.request("/api/history"));
    expect(history.runs.length).toBeGreaterThan(0);
  });

  it("POST /api/analyze accepts plain-text EXPLAIN and returns stats", async () => {
    const text = [
      "Nested Loop  (cost=0.29..16.32 rows=1 width=64) (actual time=0.045..0.052 rows=1 loops=1)",
      "  ->  Seq Scan on orders  (cost=0.00..8.00 rows=1 width=32) (actual time=0.02..0.03 rows=1 loops=1)",
      "        Filter: (id = 42)",
      "        Buffers: shared hit=4 read=2",
      "  ->  Index Scan using customers_pkey on customers  (cost=0.29..8.30 rows=1 width=32) (actual time=0.01..0.02 rows=1 loops=1)",
      "        Index Cond: (id = orders.customer_id)",
      "Execution Time: 0.210 ms",
    ].join("\n");
    const body = await json(await post("/api/analyze", { plan: text }));
    expect(body.schemaVersion).toBe(1);
    expect(body.summary.nodeCount).toBe(3);
    expect(body.summary.executionTimeMs).toBe(0.21);
    expect(body.stats.byNodeType.map((g: { key: string }) => g.key).sort()).toEqual([
      "Index Scan",
      "Nested Loop",
      "Seq Scan",
    ]);
    const seq = body.plan.children[0];
    expect(seq.relationName).toBe("orders");
    expect(seq.sharedHitBlocks).toBe(4);
  });

  it("POST /api/analyze with lock-relevant SQL adds lock findings", async () => {
    const body = await json(await post("/api/analyze", { plan, sql: "VACUUM FULL orders" }));
    expect(
      body.diagnostics.some((d: { code: string }) => d.code === "PGX_LOCK_TABLE_REWRITE"),
    ).toBe(true);
  });

  it("rejects an invalid body with a 400 Diagnostic", async () => {
    const res = await post("/api/analyze", {});
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(body.error.code).toBe("PGX_BAD_REQUEST");
    expect(body.error.remediation.summary.length).toBeGreaterThan(0);
  });

  it("rejects malformed plan JSON with a 422 parse Diagnostic", async () => {
    const res = await post("/api/analyze", { plan: "[{not json}]" });
    expect(res.status).toBe(422);
    expect((await json(res)).error.code).toBe("PGX_MALFORMED_JSON");
  });

  it("connections CRUD never leaks the password", async () => {
    const created = await json(
      await post("/api/connections", { name: "t", database: "feed", password: "secret" }),
    );
    expect(created.id).toBeTruthy();
    expect(created.hasPassword).toBe(true);
    expect("password" in created).toBe(false);

    const list = await json(await app.request("/api/connections"));
    expect(list.connections.some((c: { id: string }) => c.id === created.id)).toBe(true);

    const del = await app.request(`/api/connections/${created.id}`, { method: "DELETE" });
    expect(del.status).toBe(200);
  });

  it("POST /api/diff compares two plans", async () => {
    const res = await post("/api/diff", { beforePlan: plan, afterPlan: plan });
    expect(res.status).toBe(200);
    expect((await json(res)).execDeltaMs).toBe(0); // same plan → no delta
  });
});

describe("studio API security", () => {
  const TOKEN = "0123456789abcdef0123456789abcdef";
  let secured: ReturnType<typeof createApp>;

  beforeAll(() => {
    secured = createApp({
      webRoot: "/nonexistent",
      store: openStore(":memory:"),
      config: DEFAULT_CONFIG,
      authToken: TOKEN,
    });
  });

  it("rejects /api requests without the bearer token", async () => {
    const res = await secured.request("/api/meta");
    expect(res.status).toBe(401);
    expect((await json(res)).error.code).toBe("PGX_UNAUTHORIZED");
  });

  it("rejects a wrong bearer token", async () => {
    const res = await secured.request("/api/meta", {
      headers: { authorization: `Bearer ${"f".repeat(32)}` },
    });
    expect(res.status).toBe(401);
  });

  it("accepts /api requests with the session token", async () => {
    const res = await secured.request("/api/meta", {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(200);
    expect((await json(res)).app).toBe("pgexplain");
  });

  it("rejects a non-loopback Host header (DNS rebinding)", async () => {
    const res = await secured.request("/api/meta", {
      headers: { host: "attacker.example:4173", authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(403);
    expect((await json(res)).error.code).toBe("PGX_FORBIDDEN");
  });

  it("rejects a cross-origin request (CSRF)", async () => {
    const res = await secured.request("/api/meta", {
      headers: {
        host: "localhost:4173",
        origin: "https://attacker.example",
        authorization: `Bearer ${TOKEN}`,
      },
    });
    expect(res.status).toBe(403);
  });

  it("allows a loopback Origin with the token", async () => {
    const res = await secured.request("/api/meta", {
      headers: {
        host: "127.0.0.1:4173",
        origin: "http://localhost:4173",
        authorization: `Bearer ${TOKEN}`,
      },
    });
    expect(res.status).toBe(200);
  });
});

describe("team-mode auth", () => {
  function buildTeamApp() {
    const authStore = openAuthStore(":memory:");
    const admin = authStore.createUser("admin", hashPassword("adminpw"), "admin");
    const viewer = authStore.createUser("viewer", hashPassword("viewerpw"), "readonly");
    const app = createApp({
      webRoot: "/nonexistent",
      store: openStore(":memory:"),
      config: DEFAULT_CONFIG,
      authToken: "should-be-ignored-in-team-mode",
      authStore,
    });
    return { app, authStore, admin, viewer };
  }

  const login = async (app: ReturnType<typeof createApp>, username: string, password: string) => {
    const res = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const setCookie = res.headers.get("set-cookie") ?? "";
    const cookie = setCookie.split(";")[0] ?? "";
    return { res, cookie };
  };

  it("a fresh authStore with zero users leaves local (token) mode intact", async () => {
    const authStore = openAuthStore(":memory:");
    const teamlessApp = createApp({
      webRoot: "/nonexistent",
      store: openStore(":memory:"),
      config: DEFAULT_CONFIG,
      authToken: "local-token",
      authStore,
    });
    // The old bearer token still works — team mode never activated.
    const res = await teamlessApp.request("/api/meta", {
      headers: { authorization: "Bearer local-token" },
    });
    expect(res.status).toBe(200);
  });

  it("rejects /api requests with no session and no API key", async () => {
    const { app } = buildTeamApp();
    const res = await app.request("/api/meta");
    expect(res.status).toBe(401);
    expect((await json(res)).error.code).toBe("PGX_UNAUTHORIZED");
  });

  it("ignores the old ephemeral bearer token once team mode is active", async () => {
    const { app } = buildTeamApp();
    const res = await app.request("/api/meta", {
      headers: { authorization: "Bearer should-be-ignored-in-team-mode" },
    });
    expect(res.status).toBe(401); // that token means nothing in team mode
  });

  it("logs in, sets a session cookie, and the cookie authenticates subsequent requests", async () => {
    const { app } = buildTeamApp();
    const { res: loginRes, cookie } = await login(app, "admin", "adminpw");
    expect(loginRes.status).toBe(200);
    expect(cookie).toContain("pgx_session=");
    expect(loginRes.headers.get("set-cookie")).toContain("HttpOnly");

    const me = await app.request("/api/auth/me", { headers: { cookie } });
    expect((await json(me)).username).toBe("admin");

    const meta = await app.request("/api/meta", { headers: { cookie } });
    expect(meta.status).toBe(200);
  });

  it("rejects a wrong password", async () => {
    const { app } = buildTeamApp();
    const { res } = await login(app, "admin", "wrong");
    expect(res.status).toBe(401);
  });

  it("logout clears the session — the old cookie no longer authenticates", async () => {
    const { app } = buildTeamApp();
    const { cookie } = await login(app, "admin", "adminpw");
    await app.request("/api/auth/logout", { method: "POST", headers: { cookie } });
    const res = await app.request("/api/meta", { headers: { cookie } });
    expect(res.status).toBe(401);
  });

  it("readonly can GET but a mutation is 403 without admin", async () => {
    const { app } = buildTeamApp();
    const { cookie } = await login(app, "viewer", "viewerpw");
    const get = await app.request("/api/meta", { headers: { cookie } });
    expect(get.status).toBe(200);

    const mutate = await app.request("/api/connections", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "x" }),
    });
    expect(mutate.status).toBe(403);
  });

  it("admin can perform a mutation", async () => {
    const { app } = buildTeamApp();
    const { cookie } = await login(app, "admin", "adminpw");
    const res = await app.request("/api/connections", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "prod" }),
    });
    expect(res.status).toBe(201);
  });

  it("authenticates a request with an API key and enforces its own role", async () => {
    const { app, authStore } = buildTeamApp();
    const key = newApiKey();
    authStore.createApiKey("ci-readonly", key.lookup, key.secretHash, "readonly");

    const get = await app.request("/api/meta", {
      headers: { authorization: `Bearer ${key.token}` },
    });
    expect(get.status).toBe(200);

    const mutate = await app.request("/api/connections", {
      method: "POST",
      headers: { authorization: `Bearer ${key.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "x" }),
    });
    expect(mutate.status).toBe(403); // this key's role is readonly
  });

  it("rejects an API key with a valid shape but wrong secret", async () => {
    const { app, authStore } = buildTeamApp();
    const key = newApiKey();
    authStore.createApiKey("ci-bot", key.lookup, key.secretHash, "admin");
    const forged = `pgx_${key.lookup}_${"0".repeat(48)}`;
    const res = await app.request("/api/meta", { headers: { authorization: `Bearer ${forged}` } });
    expect(res.status).toBe(401);
  });
});
