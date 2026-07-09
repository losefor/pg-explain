import type { ConnectionOptions } from "../db/client.ts";
import { formatPreflight, runPreflight, worstStatus } from "../monitor/preflight.ts";
import type { StartMonitorOptions } from "../server/monitor-run.ts";
import { ExitCode } from "../util/exit.ts";
import { logInfo } from "../util/log.ts";

export interface MonitorArgs {
  connection: ConnectionOptions;
  intervalMs: number;
  project: string;
  once: boolean;
  retentionMs: number;
  /** Run the onboarding checklist against the connection and exit — no collector. */
  check?: boolean;
}

type ServerModule = { startMonitor: (opts: StartMonitorOptions) => Promise<void> };

/**
 * `pg-explain monitor` — poll pg_stat_statements on an interval and record a
 * per-query time series. Dynamically imports the server bundle (better-sqlite3)
 * so plain CLI use never loads the native store, mirroring `studio`.
 */
export async function runMonitor(args: MonitorArgs): Promise<ExitCode> {
  if (args.check) {
    const checks = await runPreflight(args.connection);
    logInfo(formatPreflight(args.project, checks));
    const worst = worstStatus(checks);
    return worst === "fail" ? ExitCode.Usage : ExitCode.Success;
  }

  const controller = new AbortController();
  process.removeAllListeners("SIGINT");
  process.removeAllListeners("SIGTERM");
  const stop = (): void => {
    logInfo("\nStopping monitor…");
    controller.abort();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  const mod = (await import(new URL("./server.js", import.meta.url).href)) as ServerModule;
  await mod.startMonitor({
    conn: args.connection,
    projectName: args.project,
    intervalMs: args.intervalMs,
    once: args.once,
    retentionMs: args.retentionMs,
    signal: controller.signal,
  });
  return ExitCode.Success;
}
