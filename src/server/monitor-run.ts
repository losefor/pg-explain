/**
 * Server-bundle entry for the `monitor` command. Lives here (not in the CLI
 * bundle) so better-sqlite3 loads only when monitoring runs — the same isolation
 * the studio server uses, so a broken native module can't break `pg-explain analyze`.
 */
import type { ConnectionOptions } from "../db/client.ts";
import { runCollector } from "../monitor/collector.ts";
import { openMonitorStore } from "./store/monitor.ts";

export interface StartMonitorOptions {
  conn: ConnectionOptions;
  projectName: string;
  intervalMs: number;
  once: boolean;
  retentionMs: number;
  signal?: AbortSignal;
}

export async function startMonitor(opts: StartMonitorOptions): Promise<void> {
  const store = openMonitorStore();
  try {
    await runCollector({
      conn: opts.conn,
      store,
      projectName: opts.projectName,
      intervalMs: opts.intervalMs,
      once: opts.once,
      retentionMs: opts.retentionMs,
      signal: opts.signal,
    });
  } finally {
    store.close();
  }
}
