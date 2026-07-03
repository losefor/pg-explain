/**
 * Time-series store for the continuous monitor. Opens the SAME SQLite file as the
 * studio store (studio.db under dataDir()) but owns its own tables, so the diff
 * stays localized. Two processes touch this file (collector writes, studio reads),
 * so WAL + busy_timeout are set; only the collector writes, keeping contention low.
 *
 * Every row carries a non-null project_id from day one so a future multi-tenant
 * layer is a `WHERE project_id = ?` scope, not a migration. Not built now: auth,
 * cross-project isolation, distributed storage. When the time-series tables
 * outgrow SQLite, move them behind this same interface to Postgres/Timescale.
 */
import { mkdirSync } from "node:fs";
import Database from "better-sqlite3";
import { dataDir } from "./sqlite.ts";

export interface StatsSample {
  queryid: string;
  query: string;
  bucketTs: number;
  dCalls: number;
  dTotalExecMs: number;
  meanExecMs: number | null;
  dRows: number;
  dSharedHit: number;
  dSharedRead: number;
  cacheHitRatio: number | null;
  dTempRead: number;
  dTempWritten: number;
  dWalBytes: number;
}

export interface DbHealthSample {
  bucketTs: number;
  numbackends: number;
  dXactCommit: number;
  dXactRollback: number;
  dDeadlocks: number;
  dTupReturned: number;
  dTupFetched: number;
  dTupInserted: number;
  dTupUpdated: number;
  dTupDeleted: number;
  dTempBytes: number;
  cacheHitRatio: number | null;
}

export interface TopQuery {
  queryid: string;
  normalizedSql: string;
  calls: number;
  totalExecMs: number;
  meanExecMs: number | null;
  rows: number;
  cacheHitRatio: number | null;
  lastSeen: number;
  latestVerdict: string | null;
  latestWorstSeverity: string | null;
}

export interface MonitorStore {
  resolveProject(name: string): string;
  upsertFingerprint(projectId: string, f: FingerprintUpsert): void;
  insertStatsSamples(projectId: string, samples: StatsSample[]): void;
  insertDbHealth(projectId: string, sample: DbHealthSample): void;
  topQueries(projectId: string, sinceTs: number, limit?: number): TopQuery[];
  fingerprintSamples(projectId: string, queryid: string, sinceTs: number): StatsSample[];
  dbHealth(projectId: string, sinceTs: number): DbHealthSample[];
  /** Capture state (last_captured) for a set of queryids — drives sampling. */
  captureStates(
    projectId: string,
    queryids: string[],
  ): Record<string, { lastCaptured: number | null }>;
  updateFingerprintCapture(projectId: string, queryid: string, c: CaptureUpdate): void;
  getFingerprint(projectId: string, queryid: string): FingerprintDetail | null;
  insertEvent(projectId: string, e: RegressionEventInput): void;
  listEvents(projectId: string, sinceTs: number, limit?: number): RegressionEventRow[];
  pruneOlderThan(cutoffTs: number): void;
  close(): void;
}

export interface RegressionEventInput {
  queryid: string;
  ts: number;
  kind: string;
  detail: string;
}

export interface RegressionEventRow extends RegressionEventInput {
  id: number;
}

export interface FingerprintUpsert {
  queryid: string;
  dbname: string | null;
  normalizedSql: string;
  seenAt: number;
}

export interface CaptureUpdate {
  planSource: string | null;
  report: Record<string, unknown> | null;
  verdict: string | null;
  worstSeverity: string | null;
  planText: string | null;
  planSignature: string | null;
  captureMeanMs: number | null;
  capturedAt: number;
}

export interface FingerprintDetail {
  queryid: string;
  normalizedSql: string;
  firstSeen: number;
  lastSeen: number;
  latestVerdict: string | null;
  latestWorstSeverity: string | null;
  planSource: string | null;
  planSignature: string | null;
  captureMeanMs: number | null;
  lastCaptured: number | null;
  report: Record<string, unknown> | null;
}

type Row = Record<string, unknown>;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS query_fingerprints (
  project_id TEXT NOT NULL, queryid TEXT NOT NULL, dbname TEXT,
  normalized_sql TEXT NOT NULL,
  first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
  latest_verdict TEXT, latest_worst_severity TEXT, latest_report TEXT,
  latest_plan_text TEXT, latest_plan_source TEXT, plan_signature TEXT,
  last_captured INTEGER,
  PRIMARY KEY (project_id, queryid)
);
CREATE TABLE IF NOT EXISTS query_stats_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL, queryid TEXT NOT NULL, bucket_ts INTEGER NOT NULL,
  d_calls INTEGER NOT NULL, d_total_exec_ms REAL NOT NULL, mean_exec_ms REAL,
  d_rows INTEGER, d_shared_hit INTEGER, d_shared_read INTEGER, cache_hit_ratio REAL,
  d_temp_read INTEGER, d_temp_written INTEGER, d_wal_bytes INTEGER
);
CREATE INDEX IF NOT EXISTS idx_qss_q_ts ON query_stats_samples(project_id, queryid, bucket_ts);
CREATE INDEX IF NOT EXISTS idx_qss_ts ON query_stats_samples(bucket_ts);
CREATE TABLE IF NOT EXISTS db_health_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL, bucket_ts INTEGER NOT NULL,
  numbackends INTEGER, d_xact_commit INTEGER, d_xact_rollback INTEGER, d_deadlocks INTEGER,
  d_tup_returned INTEGER, d_tup_fetched INTEGER, d_tup_inserted INTEGER,
  d_tup_updated INTEGER, d_tup_deleted INTEGER, d_temp_bytes INTEGER, cache_hit_ratio REAL
);
CREATE INDEX IF NOT EXISTS idx_dhs_ts ON db_health_samples(project_id, bucket_ts);
CREATE TABLE IF NOT EXISTS regression_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL, queryid TEXT NOT NULL, ts INTEGER NOT NULL,
  kind TEXT NOT NULL, detail TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON regression_events(project_id, ts DESC);
`;

/** Open (and migrate) the monitor tables in the shared studio SQLite database. */
export function openMonitorStore(file?: string): MonitorStore {
  const path = file ?? `${ensureDir()}/studio.db`;
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000"); // two processes; only the collector writes
  db.exec(SCHEMA);

  // Migrate DBs created before Phase 4 (the mean recorded at capture time, for
  // detecting later timing regressions) — mirrors the ALTER pattern in sqlite.ts.
  const fpCols = db.prepare("PRAGMA table_info(query_fingerprints)").all() as { name: string }[];
  if (!fpCols.some((c) => c.name === "capture_mean_ms"))
    db.exec("ALTER TABLE query_fingerprints ADD COLUMN capture_mean_ms REAL");

  // Seed a default project so single-project use needs no setup.
  const seedDefault = (): void => {
    const exists = db.prepare("SELECT 1 FROM projects WHERE name = 'default'").get();
    if (!exists)
      db.prepare("INSERT INTO projects (id, name, created_at) VALUES (?, 'default', ?)").run(
        crypto.randomUUID(),
        Date.now(),
      );
  };
  seedDefault();

  const insertSample = db.prepare(
    `INSERT INTO query_stats_samples
       (project_id, queryid, bucket_ts, d_calls, d_total_exec_ms, mean_exec_ms, d_rows,
        d_shared_hit, d_shared_read, cache_hit_ratio, d_temp_read, d_temp_written, d_wal_bytes)
     VALUES (@projectId, @queryid, @bucketTs, @dCalls, @dTotalExecMs, @meanExecMs, @dRows,
        @dSharedHit, @dSharedRead, @cacheHitRatio, @dTempRead, @dTempWritten, @dWalBytes)`,
  );

  const upsertFp = db.prepare(
    `INSERT INTO query_fingerprints (project_id, queryid, dbname, normalized_sql, first_seen, last_seen)
     VALUES (@projectId, @queryid, @dbname, @normalizedSql, @seenAt, @seenAt)
     ON CONFLICT(project_id, queryid) DO UPDATE SET last_seen = @seenAt, normalized_sql = @normalizedSql`,
  );

  return {
    resolveProject: (name) => {
      const found = db.prepare("SELECT id FROM projects WHERE name = ?").get(name) as
        | { id: string }
        | undefined;
      if (found) return found.id;
      const id = crypto.randomUUID();
      db.prepare("INSERT INTO projects (id, name, created_at) VALUES (?, ?, ?)").run(
        id,
        name,
        Date.now(),
      );
      return id;
    },

    upsertFingerprint: (projectId, f) => {
      upsertFp.run({ projectId, ...f });
    },

    insertStatsSamples: (projectId, samples) => {
      const tx = db.transaction((rows: StatsSample[]) => {
        for (const s of rows) insertSample.run({ projectId, ...s });
      });
      tx(samples);
    },

    insertDbHealth: (projectId, s) => {
      db.prepare(
        `INSERT INTO db_health_samples
           (project_id, bucket_ts, numbackends, d_xact_commit, d_xact_rollback, d_deadlocks,
            d_tup_returned, d_tup_fetched, d_tup_inserted, d_tup_updated, d_tup_deleted,
            d_temp_bytes, cache_hit_ratio)
         VALUES (@projectId, @bucketTs, @numbackends, @dXactCommit, @dXactRollback, @dDeadlocks,
            @dTupReturned, @dTupFetched, @dTupInserted, @dTupUpdated, @dTupDeleted,
            @dTempBytes, @cacheHitRatio)`,
      ).run({ projectId, ...s });
    },

    topQueries: (projectId, sinceTs, limit = 50) => {
      const rows = db
        .prepare(
          `SELECT s.queryid,
                  SUM(s.d_calls) AS calls,
                  SUM(s.d_total_exec_ms) AS total_exec_ms,
                  SUM(s.d_rows) AS rows,
                  CASE WHEN SUM(s.d_shared_hit + s.d_shared_read) > 0
                       THEN 1.0 * SUM(s.d_shared_hit) / SUM(s.d_shared_hit + s.d_shared_read)
                       END AS cache_hit_ratio,
                  f.normalized_sql, f.last_seen, f.latest_verdict, f.latest_worst_severity
           FROM query_stats_samples s
           JOIN query_fingerprints f ON f.project_id = s.project_id AND f.queryid = s.queryid
           WHERE s.project_id = ? AND s.bucket_ts >= ?
           GROUP BY s.queryid
           ORDER BY total_exec_ms DESC
           LIMIT ?`,
        )
        .all(projectId, sinceTs, limit) as Row[];
      return rows.map((r) => ({
        queryid: r.queryid as string,
        normalizedSql: r.normalized_sql as string,
        calls: Number(r.calls),
        totalExecMs: Number(r.total_exec_ms),
        meanExecMs: Number(r.calls) > 0 ? Number(r.total_exec_ms) / Number(r.calls) : null,
        rows: Number(r.rows),
        cacheHitRatio: r.cache_hit_ratio == null ? null : Number(r.cache_hit_ratio),
        lastSeen: Number(r.last_seen),
        latestVerdict: (r.latest_verdict as string) ?? null,
        latestWorstSeverity: (r.latest_worst_severity as string) ?? null,
      }));
    },

    fingerprintSamples: (projectId, queryid, sinceTs) => {
      const rows = db
        .prepare(
          `SELECT * FROM query_stats_samples
           WHERE project_id = ? AND queryid = ? AND bucket_ts >= ? ORDER BY bucket_ts ASC`,
        )
        .all(projectId, queryid, sinceTs) as Row[];
      return rows.map(toStatsSample);
    },

    dbHealth: (projectId, sinceTs) => {
      const rows = db
        .prepare(
          "SELECT * FROM db_health_samples WHERE project_id = ? AND bucket_ts >= ? ORDER BY bucket_ts ASC",
        )
        .all(projectId, sinceTs) as Row[];
      return rows.map(toDbHealth);
    },

    captureStates: (projectId, queryids) => {
      const out: Record<string, { lastCaptured: number | null }> = {};
      if (queryids.length === 0) return out;
      const placeholders = queryids.map(() => "?").join(",");
      const rows = db
        .prepare(
          `SELECT queryid, last_captured FROM query_fingerprints
           WHERE project_id = ? AND queryid IN (${placeholders})`,
        )
        .all(projectId, ...queryids) as Row[];
      for (const r of rows) {
        out[r.queryid as string] = {
          lastCaptured: r.last_captured == null ? null : Number(r.last_captured),
        };
      }
      return out;
    },

    updateFingerprintCapture: (projectId, queryid, c) => {
      db.prepare(
        `UPDATE query_fingerprints SET
           latest_plan_source = @planSource, latest_report = @report,
           latest_verdict = @verdict, latest_worst_severity = @worstSeverity,
           latest_plan_text = @planText, plan_signature = @planSignature,
           capture_mean_ms = @captureMeanMs, last_captured = @capturedAt
         WHERE project_id = @projectId AND queryid = @queryid`,
      ).run({
        projectId,
        queryid,
        planSource: c.planSource,
        report: c.report ? JSON.stringify(c.report) : null,
        verdict: c.verdict,
        worstSeverity: c.worstSeverity,
        planText: c.planText ?? null,
        planSignature: c.planSignature ?? null,
        captureMeanMs: c.captureMeanMs ?? null,
        capturedAt: c.capturedAt,
      });
    },

    insertEvent: (projectId, e) => {
      db.prepare(
        "INSERT INTO regression_events (project_id, queryid, ts, kind, detail) VALUES (?, ?, ?, ?, ?)",
      ).run(projectId, e.queryid, e.ts, e.kind, e.detail);
    },

    listEvents: (projectId, sinceTs, limit = 100) => {
      const rows = db
        .prepare(
          "SELECT id, queryid, ts, kind, detail FROM regression_events WHERE project_id = ? AND ts >= ? ORDER BY ts DESC LIMIT ?",
        )
        .all(projectId, sinceTs, limit) as Row[];
      return rows.map((r) => ({
        id: r.id as number,
        queryid: r.queryid as string,
        ts: Number(r.ts),
        kind: r.kind as string,
        detail: r.detail as string,
      }));
    },

    getFingerprint: (projectId, queryid) => {
      const r = db
        .prepare("SELECT * FROM query_fingerprints WHERE project_id = ? AND queryid = ?")
        .get(projectId, queryid) as Row | undefined;
      if (!r) return null;
      return {
        queryid: r.queryid as string,
        normalizedSql: r.normalized_sql as string,
        firstSeen: Number(r.first_seen),
        lastSeen: Number(r.last_seen),
        latestVerdict: (r.latest_verdict as string) ?? null,
        latestWorstSeverity: (r.latest_worst_severity as string) ?? null,
        planSource: (r.latest_plan_source as string) ?? null,
        planSignature: (r.plan_signature as string) ?? null,
        captureMeanMs: r.capture_mean_ms == null ? null : Number(r.capture_mean_ms),
        lastCaptured: r.last_captured == null ? null : Number(r.last_captured),
        report: r.latest_report ? JSON.parse(r.latest_report as string) : null,
      };
    },

    pruneOlderThan: (cutoffTs) => {
      db.prepare("DELETE FROM query_stats_samples WHERE bucket_ts < ?").run(cutoffTs);
      db.prepare("DELETE FROM db_health_samples WHERE bucket_ts < ?").run(cutoffTs);
      db.prepare("DELETE FROM regression_events WHERE ts < ?").run(cutoffTs);
    },

    close: () => db.close(),
  };
}

function ensureDir(): string {
  const dir = dataDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function toStatsSample(r: Row): StatsSample {
  return {
    queryid: r.queryid as string,
    query: "",
    bucketTs: Number(r.bucket_ts),
    dCalls: Number(r.d_calls),
    dTotalExecMs: Number(r.d_total_exec_ms),
    meanExecMs: r.mean_exec_ms == null ? null : Number(r.mean_exec_ms),
    dRows: Number(r.d_rows),
    dSharedHit: Number(r.d_shared_hit),
    dSharedRead: Number(r.d_shared_read),
    cacheHitRatio: r.cache_hit_ratio == null ? null : Number(r.cache_hit_ratio),
    dTempRead: Number(r.d_temp_read),
    dTempWritten: Number(r.d_temp_written),
    dWalBytes: Number(r.d_wal_bytes),
  };
}

function toDbHealth(r: Row): DbHealthSample {
  return {
    bucketTs: Number(r.bucket_ts),
    numbackends: Number(r.numbackends),
    dXactCommit: Number(r.d_xact_commit),
    dXactRollback: Number(r.d_xact_rollback),
    dDeadlocks: Number(r.d_deadlocks),
    dTupReturned: Number(r.d_tup_returned),
    dTupFetched: Number(r.d_tup_fetched),
    dTupInserted: Number(r.d_tup_inserted),
    dTupUpdated: Number(r.d_tup_updated),
    dTupDeleted: Number(r.d_tup_deleted),
    dTempBytes: Number(r.d_temp_bytes),
    cacheHitRatio: r.cache_hit_ratio == null ? null : Number(r.cache_hit_ratio),
  };
}
