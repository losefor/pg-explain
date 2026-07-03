/**
 * The monitor poll loop. Each tick snapshots pg_stat_statements + pg_stat_database
 * (via the read-only path), diffs against the in-memory previous snapshot, and
 * persists per-interval deltas. The first tick only establishes a baseline (no
 * samples) — a documented tradeoff of not persisting raw snapshots across restarts.
 */
import type { ConnectionOptions } from "../db/client.ts";
import { opError } from "../diagnostics/catalog.ts";
import type { MonitorStore } from "../server/store/monitor.ts";
import { logError, logInfo, logVerbose } from "../util/log.ts";
import { diffDbHealth, diffStatements, type PgStatDbRow, type PgssRow } from "./deltas.ts";
import {
  extensionPresent,
  serverVersionNum,
  snapshotDatabase,
  snapshotStatements,
} from "./pgss.ts";

export interface CollectorContext {
  conn: ConnectionOptions;
  store: MonitorStore;
  projectId: string;
  versionNum: number;
  dbname: string | null;
}

export interface Collector {
  /** Snapshot + diff + persist. Returns how many delta samples were stored. */
  tick(now: number): Promise<{ samples: number }>;
}

/** In-process collector holding the previous snapshot in a closure — unit/integration friendly. */
export function createCollector(ctx: CollectorContext): Collector {
  let prevStmts = new Map<string, PgssRow>();
  let prevDb: PgStatDbRow | null = null;

  return {
    async tick(now) {
      const [stmts, dbRow] = await Promise.all([
        snapshotStatements(ctx.conn, ctx.versionNum),
        snapshotDatabase(ctx.conn),
      ]);

      // Keep fingerprint rows current for everything we can see, even before a delta exists.
      for (const row of stmts) {
        ctx.store.upsertFingerprint(ctx.projectId, {
          queryid: row.queryid,
          dbname: ctx.dbname,
          normalizedSql: row.query,
          seenAt: now,
        });
      }

      const { deltas, next } = diffStatements(prevStmts, stmts);
      prevStmts = next;
      if (deltas.length) {
        ctx.store.insertStatsSamples(
          ctx.projectId,
          deltas.map((d) => ({ ...d, bucketTs: now })),
        );
      }

      if (prevDb) {
        const dh = diffDbHealth(prevDb, dbRow);
        if (dh) ctx.store.insertDbHealth(ctx.projectId, { ...dh, bucketTs: now });
      }
      prevDb = dbRow;

      return { samples: deltas.length };
    },
  };
}

export interface RunCollectorOptions {
  conn: ConnectionOptions;
  store: MonitorStore;
  projectName: string;
  intervalMs: number;
  /** Single self-contained cycle (baseline → wait interval → delta → exit). For cron/tests. */
  once: boolean;
  retentionMs: number;
  /** Abort to stop the long-running loop (SIGINT/SIGTERM in the CLI). */
  signal?: AbortSignal;
  now?: () => number;
}

/** Long-running collector entry point used by the `monitor` command. */
export async function runCollector(opts: RunCollectorOptions): Promise<void> {
  const now = opts.now ?? Date.now;
  if (!(await extensionPresent(opts.conn))) throw opError("PGX_PG_STAT_STATEMENTS_MISSING");
  const versionNum = await serverVersionNum(opts.conn);
  const projectId = opts.store.resolveProject(opts.projectName);
  const collector = createCollector({
    conn: opts.conn,
    store: opts.store,
    projectId,
    versionNum,
    dbname: opts.conn.database ?? null,
  });

  const prune = (): void => opts.store.pruneOlderThan(now() - opts.retentionMs);

  if (opts.once) {
    await collector.tick(now()); // baseline
    await sleep(opts.intervalMs, opts.signal);
    const r = await collector.tick(now());
    prune();
    logInfo(`monitor: captured ${r.samples} query sample(s).`);
    return;
  }

  await collector.tick(now()); // baseline
  logInfo(
    `monitor: watching '${opts.projectName}' every ${Math.round(opts.intervalMs / 1000)}s. Ctrl-C to stop.`,
  );
  while (!opts.signal?.aborted) {
    await sleep(opts.intervalMs, opts.signal);
    if (opts.signal?.aborted) break;
    try {
      const r = await collector.tick(now());
      prune();
      logVerbose(`monitor: +${r.samples} sample(s)`);
    } catch (err) {
      // A transient poll failure (e.g. the DB briefly unreachable) must not kill the monitor.
      logError(`monitor: tick failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/** Resolve after `ms`, or early if the signal aborts. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
}
