/**
 * `pg-explain serve` runtime: one studio HTTP server + one collector per project,
 * all in a single process sharing one monitor store (preserves the single-SQLite-
 * writer property — no cross-process WAL contention). Lives in the server bundle so
 * better-sqlite3/hono never load for plain CLI use.
 */
import { runCollector } from "../monitor/collector.ts";
import { newCounters } from "../monitor/metrics.ts";
import { logError, logInfo } from "../util/log.ts";
import type { FleetConfig } from "./config-file.ts";
import { type StudioServer, startStudio } from "./start.ts";
import { openMonitorStore } from "./store/monitor.ts";

export interface ServeHandle {
  url: string;
  passwordStorage: StudioServer["passwordStorage"];
  close: () => Promise<void>;
}

export async function startServe(
  cfg: FleetConfig,
  opts: { host: string; port: number; unsafeNoAuth?: boolean },
): Promise<ServeHandle> {
  const monitorStore = openMonitorStore();
  const metrics = newCounters();
  const studio = await startStudio({
    host: opts.host,
    port: opts.port,
    monitorStore,
    metrics,
    unsafeNoAuth: opts.unsafeNoAuth,
  });
  const controller = new AbortController();

  // One collector per project. A project that fails startup (extension missing,
  // DB unreachable) is logged + recorded on its heartbeat and skipped — the others
  // keep running. ponytail: no backoff-restart yet (Stage 10); a fatal startup error
  // ends that one collector until the operator fixes it and restarts serve.
  const collectors = cfg.projects.map(async (p) => {
    try {
      await runCollector({
        conn: { dsn: p.dsn, connectTimeoutMs: 10_000 },
        store: monitorStore,
        projectName: p.name,
        intervalMs: p.intervalMs,
        once: false,
        retentionMs: p.retentionMs,
        signal: controller.signal,
        metrics,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logError(`serve: collector '${p.name}' stopped: ${msg}`);
      try {
        monitorStore.recordTick(monitorStore.resolveProject(p.name), Date.now(), msg);
      } catch {
        // store already closing during shutdown — nothing to record
      }
    }
  });

  logInfo(
    `serve: monitoring ${cfg.projects.length} project(s): ${cfg.projects.map((p) => p.name).join(", ")}`,
  );

  return {
    url: studio.url,
    passwordStorage: studio.passwordStorage,
    close: async () => {
      controller.abort();
      await Promise.allSettled(collectors); // let each collector unwind its current tick
      await studio.close();
      monitorStore.close();
    },
  };
}
