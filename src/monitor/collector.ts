/**
 * The monitor poll loop. Each tick snapshots pg_stat_statements + pg_stat_database
 * (via the read-only path), diffs against the in-memory previous snapshot, and
 * persists per-interval deltas. The first tick only establishes a baseline (no
 * samples) — a documented tradeoff of not persisting raw snapshots across restarts.
 */
import { DEFAULT_CONFIG, type PgExplainConfig } from "../config.ts";
import type { ConnectionOptions } from "../db/client.ts";
import { opError } from "../diagnostics/catalog.ts";
import type { MonitorStore } from "../server/store/monitor.ts";
import { logError, logInfo, logVerbose } from "../util/log.ts";
import { aggregateActivity, snapshotDbAndActivity } from "./activity.ts";
import { evaluateAlerts } from "./alerts/dispatch.ts";
import { capturePlan } from "./capture.ts";
import { diffDbHealth, diffStatements, type PgStatDbRow, type PgssRow } from "./deltas.ts";
import { type MetricsCounters, recordCapture, recordFailure, recordTick } from "./metrics.ts";
import { extensionPresent, serverVersionNum, snapshotStatements } from "./pgss.ts";
import { DEFAULT_REGRESS_PCT, detectRegressions, findingKeysFromReport } from "./regressions.ts";
import { DEFAULT_SAMPLING, type SamplingConfig, selectForCapture } from "./sampling.ts";

export interface CollectorContext {
  conn: ConnectionOptions;
  store: MonitorStore;
  projectId: string;
  projectName: string;
  versionNum: number;
  dbname: string | null;
  config: PgExplainConfig;
  sampling: SamplingConfig;
}

export interface Collector {
  /** Snapshot + diff + persist + evaluate alerts. Returns how many delta samples
   *  were stored and how many capture attempts this tick made (for /metrics). */
  tick(now: number): Promise<{ samples: number; captures: number }>;
  /** Evaluate the db_unreachable alert path when a tick's snapshot failed. */
  reportUnreachable(now: number): Promise<void>;
}

/** In-process collector holding the previous snapshot in a closure — unit/integration friendly. */
export function createCollector(ctx: CollectorContext): Collector {
  let prevStmts = new Map<string, PgssRow>();
  let prevDb: PgStatDbRow | null = null;

  return {
    async tick(now) {
      const [stmts, snap] = await Promise.all([
        snapshotStatements(ctx.conn, ctx.versionNum),
        snapshotDbAndActivity(ctx.conn),
      ]);
      const dbRow = snap.db;
      const activityAgg = aggregateActivity(snap.activityRows);
      if (activityAgg.waitCounts.length) {
        ctx.store.insertActivitySamples(ctx.projectId, now, activityAgg.waitCounts);
      }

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

      let cacheHitRatio: number | null = null;
      let deadlocks = 0;
      if (prevDb) {
        const dh = diffDbHealth(prevDb, dbRow);
        if (dh) {
          ctx.store.insertDbHealth(ctx.projectId, {
            ...dh,
            bucketTs: now,
            maxConnections: snap.maxConnections || null,
            idleInTxMaxAgeS: activityAgg.idleInTxMaxAgeSeconds,
            longestTxnAgeS: activityAgg.longestTxnAgeSeconds,
          });
          cacheHitRatio = dh.cacheHitRatio;
          deadlocks = dh.dDeadlocks;
        }
      }
      prevDb = dbRow;

      const { created: regressions, attempted: captures } = await capturePlans(ctx, deltas, now);

      // Alerting: recent top queries carry their worst finding severity for query_severity.
      const severities = ctx.store
        .topQueries(ctx.projectId, now - 3_600_000, 10)
        .map((q) => ({ queryid: q.queryid, severity: q.latestWorstSeverity }));
      const connectionSaturation =
        snap.maxConnections > 0 ? dbRow.numbackends / snap.maxConnections : null;
      await evaluateAlerts(
        ctx.store,
        ctx.projectId,
        ctx.projectName,
        {
          reachable: true,
          cacheHitRatio,
          deadlocks,
          regressions,
          severities,
          connectionSaturation,
          idleInTxAgeSeconds: activityAgg.idleInTxMaxAgeSeconds,
        },
        false,
        now,
      );

      return { samples: deltas.length, captures };
    },

    async reportUnreachable(now) {
      await evaluateAlerts(
        ctx.store,
        ctx.projectId,
        ctx.projectName,
        {
          reachable: false,
          cacheHitRatio: null,
          deadlocks: 0,
          regressions: [],
          severities: [],
          connectionSaturation: null,
          idleInTxAgeSeconds: null,
        },
        true,
        now,
      );
    },
  };
}

/**
 * Cost-only-capture a bounded set of novel/hot fingerprints, analyze each plan,
 * persist the findings, and emit a regression event when the plan shape changes,
 * a new finding appears, or the mean time regresses vs the last capture. Never
 * throws — a capture failure is recorded as an attempt (so it isn't retried every
 * tick) and the tick continues.
 */
async function capturePlans(
  ctx: CollectorContext,
  deltas: { queryid: string; query: string; dTotalExecMs: number; meanExecMs: number | null }[],
  now: number,
): Promise<{ created: { queryid: string; detail: string }[]; attempted: number }> {
  const created: { queryid: string; detail: string }[] = [];
  if (deltas.length === 0) return { created, attempted: 0 };
  const states = ctx.store.captureStates(
    ctx.projectId,
    deltas.map((d) => d.queryid),
  );
  const meanByQueryid = new Map(deltas.map((d) => [d.queryid, d.meanExecMs]));
  const candidates = deltas.map((d) => ({
    queryid: d.queryid,
    normalizedSql: d.query,
    totalExecMsThisTick: d.dTotalExecMs,
    lastCaptured: states[d.queryid]?.lastCaptured ?? null,
  }));

  const selected = selectForCapture(candidates, now, ctx.sampling);
  for (const c of selected) {
    const newMean = meanByQueryid.get(c.queryid) ?? null;
    const prev = ctx.store.getFingerprint(ctx.projectId, c.queryid);
    try {
      const cap = await capturePlan(ctx.conn, c.normalizedSql, ctx.versionNum, ctx.config);
      if (cap.planSource && prev) {
        for (const e of detectRegressions({
          oldSignature: prev.planSignature,
          newSignature: cap.planSignature ?? null,
          oldFindingKeys: findingKeysFromReport(prev.report),
          newFindingKeys: findingKeysFromReport(cap.report ?? null),
          oldMeanMs: prev.captureMeanMs,
          newMeanMs: newMean,
          regressPct: DEFAULT_REGRESS_PCT,
        })) {
          ctx.store.insertEvent(ctx.projectId, {
            queryid: c.queryid,
            ts: now,
            kind: e.kind,
            detail: e.detail,
          });
          created.push({ queryid: c.queryid, detail: e.detail });
        }
      }
      ctx.store.updateFingerprintCapture(ctx.projectId, c.queryid, {
        planSource: cap.planSource,
        report: cap.report ?? null,
        verdict: cap.verdict ?? null,
        worstSeverity: cap.worstSeverity ?? null,
        planText: cap.planText ?? null,
        planSignature: cap.planSignature ?? null,
        captureMeanMs: cap.planSource ? newMean : (prev?.captureMeanMs ?? null),
        capturedAt: now,
      });
    } catch {
      // Record the attempt so a persistently-failing query isn't retried every tick.
      ctx.store.updateFingerprintCapture(ctx.projectId, c.queryid, {
        planSource: null,
        report: null,
        verdict: null,
        worstSeverity: null,
        planText: null,
        planSignature: null,
        captureMeanMs: prev?.captureMeanMs ?? null,
        capturedAt: now,
      });
    }
  }
  return { created, attempted: selected.length };
}

export interface RunCollectorOptions {
  conn: ConnectionOptions;
  store: MonitorStore;
  projectName: string;
  intervalMs: number;
  /** Single self-contained cycle (baseline → wait interval → delta → exit). For cron/tests. */
  once: boolean;
  retentionMs: number;
  /** Advisor config for per-fingerprint analysis (defaults to DEFAULT_CONFIG). */
  config?: PgExplainConfig;
  sampling?: SamplingConfig;
  /** Abort to stop the long-running loop (SIGINT/SIGTERM in the CLI). */
  signal?: AbortSignal;
  now?: () => number;
  /** Optional /metrics counters (serve injects one shared registry per process). */
  metrics?: MetricsCounters;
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
    projectName: opts.projectName,
    versionNum,
    dbname: opts.conn.database ?? null,
    config: opts.config ?? DEFAULT_CONFIG,
    sampling: opts.sampling ?? DEFAULT_SAMPLING,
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
      opts.store.recordTick(projectId, now()); // heartbeat: alive, healthy
      if (opts.metrics) {
        recordTick(opts.metrics, opts.projectName);
        for (let i = 0; i < r.captures; i++) recordCapture(opts.metrics, opts.projectName);
      }
      logVerbose(`monitor: +${r.samples} sample(s)`);
    } catch (err) {
      // A transient poll failure (e.g. the DB briefly unreachable) must not kill the monitor.
      const msg = err instanceof Error ? err.message : String(err);
      logError(`monitor: tick failed: ${msg}`);
      opts.store.recordTick(projectId, now(), msg); // heartbeat: alive, erroring
      if (opts.metrics) {
        recordTick(opts.metrics, opts.projectName);
        recordFailure(opts.metrics, opts.projectName);
      }
      await collector.reportUnreachable(now()).catch(() => {}); // feeds the db_unreachable alert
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
