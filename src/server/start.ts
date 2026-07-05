import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { readStudioConfig } from "./settings.ts";
import { loadKeychain } from "./store/credentials.ts";
import { type MonitorStore, openMonitorStore } from "./store/monitor.ts";
import { openStore } from "./store/sqlite.ts";

export { startMonitor } from "./monitor-run.ts";
export { startServe } from "./serve.ts";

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
  const store = openStore(undefined, await loadKeychain());
  const app = createApp({
    webRoot,
    store,
    monitorStore: opts.monitorStore ?? openMonitorStore(),
    config: await readStudioConfig(),
    authToken,
    allowedHost: loopback ? undefined : opts.host,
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

function displayHost(host: string): string {
  return host === "0.0.0.0" || host === "::" ? "localhost" : host;
}
