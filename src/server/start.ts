import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { AppError } from "../diagnostics/diagnostic.ts";
import type { MetricsCounters } from "../monitor/metrics.ts";
import { ExitCode } from "../util/exit.ts";
import { createApp } from "./app.ts";
import { readStudioConfig } from "./settings.ts";
import { openAuthStore } from "./store/auth.ts";
import { loadKeychain } from "./store/credentials.ts";
import { type MonitorStore, openMonitorStore } from "./store/monitor.ts";
import { openStore } from "./store/sqlite.ts";

export { startMonitor } from "./monitor-run.ts";
export { startServe } from "./serve.ts";
export type { AuthStore } from "./store/auth.ts";
export { openAuthStore } from "./store/auth.ts";

export interface StudioServer {
  url: string;
  port: number;
  /** Where saved connection passwords go. */
  passwordStorage: "keychain" | "file";
  close: () => Promise<void>;
}

export interface StartOptions {
  host: string;
  port: number;
  /** Override the SPA root (defaults to dist/web next to this bundle). */
  webRoot?: string;
  /** Share a monitor store (serve injects one so collectors + studio use one handle). */
  monitorStore?: MonitorStore;
  /** Share a metrics registry (serve injects one so its collectors' counters reach /api/metrics). */
  metrics?: MetricsCounters;
  /**
   * Acknowledge binding non-loopback with zero users configured — the ephemeral
   * per-session token would then be the ONLY protection. Mirrors --unsafe-host's
   * posture: an explicit opt-in, not a silent fallback.
   */
  unsafeNoAuth?: boolean;
}

/**
 * Boot the studio HTTP server. This module is built as its own bundle
 * (dist/server.js) and dynamically imported, so hono + better-sqlite3 never load
 * for plain CLI use and a broken native module can't break `pg-explain analyze`.
 */
export async function startStudio(opts: StartOptions): Promise<StudioServer> {
  // At runtime this file is dist/server.js, so ./web resolves to dist/web.
  const webRoot = opts.webRoot ?? fileURLToPath(new URL("./web", import.meta.url));
  // Per-session bearer token: the API holds DB credentials and runs SQL, so it is
  // never served unauthenticated. The token rides in the URL fragment (never sent
  // to the server or logged); the SPA picks it up and attaches it to API calls.
  const authToken = randomBytes(16).toString("hex");
  const loopback = LOOPBACK.has(opts.host);
  const authStore = openAuthStore();
  const refusal = refuseNonLoopbackWithoutAuth(
    loopback,
    authStore.listUsers().length,
    !!opts.unsafeNoAuth,
  );
  if (refusal) {
    authStore.close();
    throw new AppError(
      {
        code: "PGX_TEAM_AUTH_REQUIRED",
        domain: "operational",
        severity: "error",
        title: "Refusing to bind non-loopback with no users configured",
        detail: refusal,
        cause:
          "A non-loopback bind with zero team-auth users leaves the ephemeral per-session token as the only protection.",
        remediation: {
          summary: "Add a user, or pass --unsafe-no-auth to run without team auth.",
          commands: [
            {
              label: "Create the first account",
              shell: "pg-explain users add <username> --role admin",
            },
          ],
        },
      },
      ExitCode.Usage,
    );
  }
  const store = openStore(undefined, await loadKeychain());
  const app = createApp({
    webRoot,
    store,
    monitorStore: opts.monitorStore ?? openMonitorStore(),
    config: await readStudioConfig(),
    authToken,
    allowedHost: loopback ? undefined : opts.host,
    authStore,
    metrics: opts.metrics,
  });

  return new Promise((resolvePromise) => {
    const server = serve({ fetch: app.fetch, hostname: opts.host, port: opts.port }, (info) => {
      resolvePromise({
        url: `http://${displayHost(opts.host)}:${info.port}/#token=${authToken}`,
        port: info.port,
        passwordStorage: store.passwordBackend,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);

/**
 * The refuse-to-boot decision, pulled out as a pure function so it's unit-testable
 * without a real HTTP server or SQLite file: bind non-loopback with zero users and
 * no explicit override → the ephemeral per-session token would be the ONLY
 * protection, so refuse unless the operator has acknowledged that with
 * --unsafe-no-auth. Returns the refusal message, or null to proceed.
 */
export function refuseNonLoopbackWithoutAuth(
  loopback: boolean,
  userCount: number,
  unsafeNoAuth: boolean,
): string | null {
  if (loopback || userCount > 0 || unsafeNoAuth) return null;
  return (
    "Refusing to bind non-loopback with no users configured — the ephemeral per-session " +
    "token would be the only protection. Add a user with `pg-explain users add`, or pass " +
    "--unsafe-no-auth to acknowledge running without team auth."
  );
}

function displayHost(host: string): string {
  return host === "0.0.0.0" || host === "::" ? "localhost" : host;
}
