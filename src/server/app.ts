import { timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { type Context, Hono } from "hono";
import { getCookie } from "hono/cookie";
import type { PgExplainConfig } from "../config.ts";
import { AppError, scrubCredentials } from "../diagnostics/diagnostic.ts";
import { type MetricsCounters, newCounters } from "../monitor/metrics.ts";
import { hashToken, parseApiKey } from "./auth.ts";
import { alertRoutes } from "./routes/alerts.ts";
import { authRoutes, SESSION_COOKIE, SESSION_IDLE_MS } from "./routes/auth.ts";
import { apiRoutes } from "./routes/index.ts";
import { metricsRoutes } from "./routes/metrics.ts";
import { monitorRoutes } from "./routes/monitor.ts";
import type { AuthStore } from "./store/auth.ts";
import type { MonitorStore } from "./store/monitor.ts";
import type { Store } from "./store/sqlite.ts";

export interface AppOptions {
  /** Absolute path to the built SPA (dist/web). */
  webRoot: string;
  store: Store;
  /** Optional monitor store — when present, read-only /api/monitor/* routes are mounted. */
  monitorStore?: MonitorStore;
  config: PgExplainConfig;
  /**
   * Bearer token required on every /api request. startStudio ALWAYS sets this in
   * local mode (no users) — the API holds DB credentials and runs SQL, so it must
   * never be reachable by other local processes or a web page CSRF-ing localhost.
   * Ignored once team mode is active (authStore has users) — team auth replaces
   * it entirely. Omit only in tests that exercise routes directly.
   */
  authToken?: string;
  /** Extra hostname accepted in Host/Origin checks (set for --unsafe-host binds). */
  allowedHost?: string;
  /**
   * Team-auth store. Presence alone doesn't enable team mode — listUsers().length
   * > 0 does. A fresh authStore with zero users leaves local (token) mode intact,
   * so plain single-user use is never forced through a login screen.
   */
  authStore?: AuthStore;
  /** Counters for GET /api/metrics; a fresh (all-zero) registry if omitted. */
  metrics?: MetricsCounters;
}

/** The identity a team-mode request authenticated as (session or API key). */
export interface AuthedUser {
  username: string;
  role: string;
}

export type AppEnv = { Variables: { authUser?: AuthedUser } };

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".map": "application/json",
};

/**
 * The Hono app: a JSON `/api` surface + the static SPA with client-side-routing
 * fallback. Any thrown AppError becomes its actionable Diagnostic (credentials
 * scrubbed) so the UI shows the same guidance as the CLI.
 */
export function createApp(opts: AppOptions): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const webRoot = resolve(opts.webRoot);

  // ── request-origin hardening ─────────────────────────────────────────────
  // Host allowlist defeats DNS rebinding (attacker's domain resolving to
  // 127.0.0.1 sends a non-local Host header); Origin check defeats CSRF from
  // web pages; the bearer token defeats everything else (other local users,
  // simple-request CSRF that omits Origin, port scans).
  app.use("*", async (c, next) => {
    const host = c.req.header("host") ?? new URL(c.req.url).host;
    if (!hostAllowed(host, opts.allowedHost)) {
      return c.json(forbidden(`Rejected request for unexpected Host '${host}'.`), 403);
    }
    const origin = c.req.header("origin");
    if (origin !== undefined && !originAllowed(origin, opts.allowedHost)) {
      return c.json(forbidden(`Rejected cross-origin request from '${origin}'.`), 403);
    }
    await next();
    // The SPA is fully self-contained (no CDN/external origins), so a strict CSP
    // costs nothing. 'unsafe-inline' styles only: CodeMirror/xyflow inject <style>.
    c.header(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; " +
        "frame-ancestors 'none'",
    );
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Frame-Options", "DENY");
    c.header("Cross-Origin-Opener-Policy", "same-origin");
    if (c.req.path.startsWith("/api")) c.header("Cache-Control", "no-store");
  });

  // Unauthenticated (mounted before the bearer-token check below) so an
  // orchestrator's health probe never needs the session token. Neither leaks data:
  // healthz is a bare liveness pulse, readyz reports only booleans + counts.
  app.get("/healthz", (c) => c.json({ ok: true }));
  app.get("/readyz", (c) => {
    try {
      opts.store.listConnections(); // cheapest real query — throws if the store is closed/broken
    } catch {
      return c.json({ ok: false, reason: "store unavailable" }, 503);
    }
    if (!opts.monitorStore) return c.json({ ok: true });
    // ponytail: fixed 3-min staleness rather than 3x each project's configured
    // interval (that would need threading FleetConfig into createApp). Revisit if
    // a fleet legitimately runs collectors slower than 3 minutes apart.
    const STALE_MS = 180_000;
    const projects = opts.monitorStore.listProjects();
    const stale = projects.filter(
      (p) => p.lastTickTs != null && Date.now() - p.lastTickTs > STALE_MS,
    );
    const errored = projects.filter((p) => p.lastError);
    const ok = stale.length === 0 && errored.length === 0;
    return c.json(
      {
        ok,
        projects: projects.length,
        stale: stale.map((p) => p.name),
        errored: errored.map((p) => p.name),
      },
      ok ? 200 : 503,
    );
  });

  const teamMode = !!opts.authStore && opts.authStore.listUsers().length > 0;

  if (teamMode && opts.authStore) {
    const authStore = opts.authStore;
    // The gate must be registered BEFORE authRoutes (Hono/Express-style: .use()
    // only wraps routes registered after it) — otherwise /api/auth/me never sees
    // the authUser the gate sets, and would need its own duplicate cookie check.
    app.use("/api/*", async (c, next) => {
      if (c.req.path === "/api/auth/login") return next();

      const cookieToken = getCookie(c, SESSION_COOKIE);
      const session = cookieToken
        ? authStore.touchSession(hashToken(cookieToken), Date.now(), SESSION_IDLE_MS)
        : null;
      if (session) {
        c.set("authUser", session);
        return roleGate(c, next, session.role);
      }

      const bearer = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
      const parsed = bearer ? parseApiKey(bearer) : null;
      const key = parsed ? authStore.getApiKeyByLookup(parsed.lookup) : null;
      if (parsed && key && hashToken(parsed.secret) === key.secretHash) {
        authStore.touchApiKey(key.id, Date.now());
        c.set("authUser", { username: key.name, role: key.role });
        return roleGate(c, next, key.role);
      }

      return c.json(
        {
          error: {
            code: "PGX_UNAUTHORIZED",
            severity: "error",
            title: "Login required",
            detail: "This studio requires an account.",
            remediation: { summary: "Log in, or authenticate with an API key." },
          },
        },
        401,
      );
    });
    app.route("/", authRoutes(authStore));
  } else if (opts.authToken) {
    const expected = opts.authToken;
    app.use("/api/*", async (c, next) => {
      const given = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
      if (!tokenEquals(given, expected)) {
        return c.json(
          {
            error: {
              code: "PGX_UNAUTHORIZED",
              severity: "error",
              title: "Missing or invalid studio token",
              detail: "This studio API requires the per-session token.",
              remediation: {
                summary:
                  "Open the exact URL printed by `pg-explain studio` (it contains the token), or restart the studio to get a fresh one.",
              },
            },
          },
          401,
        );
      }
      await next();
    });
  }

  app.route("/", apiRoutes(opts.store, { current: opts.config }));
  if (opts.monitorStore) {
    app.route("/", monitorRoutes(opts.monitorStore));
    app.route("/", alertRoutes(opts.monitorStore));
    app.route("/", metricsRoutes(opts.monitorStore, opts.metrics ?? newCounters()));
  }

  // Turn thrown errors into the Diagnostic envelope the UI understands.
  app.onError((err, c) => {
    if (err instanceof AppError) {
      const status = httpStatusFor(err.exitCode);
      return c.json({ error: scrubDiagnostic(err.diagnostic) }, status);
    }
    return c.json(
      {
        error: {
          code: "PGX_INTERNAL",
          severity: "error",
          title: "pgexplain hit an unexpected error",
          detail: scrubCredentials(err instanceof Error ? err.message : String(err)),
          remediation: {
            summary: "Retry; if it recurs, file an issue with the steps to reproduce.",
          },
        },
      },
      500,
    );
  });

  app.notFound((c) => {
    if (c.req.path.startsWith("/api")) {
      return c.json(
        { error: { code: "PGX_NOT_FOUND", title: "No such API route", detail: c.req.path } },
        404,
      );
    }
    return serveSpa(c, webRoot);
  });

  // Static assets + SPA fallback (anything not under /api).
  app.get("*", async (c) => {
    if (c.req.path.startsWith("/api")) return c.notFound();
    const file = await resolveStatic(webRoot, c.req.path);
    if (file) {
      return c.body(toBytes(file.body), 200, {
        "Content-Type": MIME[file.ext] ?? "application/octet-stream",
      });
    }
    return serveSpa(c, webRoot);
  });

  return app;
}

async function serveSpa(c: Context, webRoot: string): Promise<Response> {
  const index = await readFileSafe(join(webRoot, "index.html"));
  if (index) return c.body(toBytes(index), 200, { "Content-Type": "text/html; charset=utf-8" });
  return c.html(
    `<!doctype html><meta charset="utf-8"><title>pgexplain studio</title>
     <body style="font:15px system-ui;padding:3rem;max-width:40rem;margin:auto">
     <h1>UI not built</h1>
     <p>The studio UI bundle is missing at <code>${webRoot}</code>.</p>
     <p>Build it with <code>pnpm run build:web</code>, then restart <code>pg-explain studio</code>.</p>
     </body>`,
    200,
  );
}

/** Resolve a URL path to a file under webRoot, guarding against traversal. */
async function resolveStatic(
  webRoot: string,
  urlPath: string,
): Promise<{ body: Uint8Array; ext: string } | null> {
  const rel = normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, "");
  const full = join(webRoot, rel);
  // Require the separator so a sibling like /path/webroot-evil can't pass a bare prefix check.
  if (!full.startsWith(webRoot + sep)) return null; // traversal attempt
  try {
    if (!(await stat(full)).isFile()) return null;
  } catch {
    return null;
  }
  const body = await readFileSafe(full);
  return body ? { body, ext: extname(full) } : null;
}

/** Copy a possibly-pooled Buffer into a standalone ArrayBuffer hono will accept as a body. */
function toBytes(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

async function readFileSafe(path: string): Promise<Uint8Array | null> {
  try {
    return await readFile(path);
  } catch {
    return null;
  }
}

function httpStatusFor(exitCode: number): 400 | 401 | 404 | 408 | 422 | 500 | 502 {
  // ExitCode: 2 usage, 3 input, 4 parse, 5 database, 70 internal.
  switch (exitCode) {
    case 2:
      return 400;
    case 3:
    case 4:
      return 422;
    case 5:
      return 502;
    default:
      return 500;
  }
}

function scrubDiagnostic(d: unknown): unknown {
  const json = JSON.stringify(d);
  return JSON.parse(scrubCredentials(json));
}

// ── origin hardening helpers ──────────────────────────────────────────────────

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function hostAllowed(hostHeader: string, extra?: string): boolean {
  const name = hostHeader.replace(/:\d+$/, "").toLowerCase();
  return LOOPBACK_HOSTS.has(name) || (!!extra && name === extra.toLowerCase());
}

/** An Origin header, when present, must be a loopback (or explicitly allowed) origin. */
function originAllowed(origin: string, extra?: string): boolean {
  try {
    const { hostname } = new URL(origin);
    return LOOPBACK_HOSTS.has(hostname) || (!!extra && hostname === extra.toLowerCase());
  } catch {
    return false; // includes the literal "null" origin (sandboxed iframe, file://)
  }
}

/** Constant-time token comparison so response timing can't leak the token. */
function tokenEquals(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Team-mode role gate: readonly may only read; admin is required for anything
 *  that mutates. A blanket method-based rule, not a per-route ACL. */
function roleGate(c: Context, next: () => Promise<void>, role: string): Promise<void> | Response {
  const mutating = !["GET", "HEAD", "OPTIONS"].includes(c.req.method);
  if (mutating && role !== "admin") {
    return c.json(
      { error: { code: "PGX_FORBIDDEN", title: "Admin role required for this action" } },
      403,
    );
  }
  return next();
}

function forbidden(detail: string): { error: Record<string, unknown> } {
  return {
    error: {
      code: "PGX_FORBIDDEN",
      severity: "error",
      title: "Request blocked",
      detail,
      remediation: { summary: "Access the studio via the URL printed by `pg-explain studio`." },
    },
  };
}
