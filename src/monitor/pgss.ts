/**
 * Read-only snapshot of pg_stat_statements for the collector. All fetches go
 * through the existing `queryReadOnly` path (fresh read-only connection per
 * call). pg returns bigint/numeric columns as strings, so every cumulative
 * counter is coerced with Number(); queryid stays TEXT (int8, may be negative
 * — coercing would lose precision).
 */
import { type ConnectionOptions, queryReadOnly } from "../db/client.ts";
import type { PgssRow } from "./deltas.ts";

const num = (v: unknown): number => Number(v ?? 0);

/** server_version_num (e.g. 160004) for version-branched SQL and capability gating. */
export async function serverVersionNum(conn: ConnectionOptions): Promise<number> {
  const rows = await queryReadOnly<{ n: string }>(
    conn,
    "SELECT current_setting('server_version_num') AS n",
  );
  return num(rows[0]?.n);
}

/** True when the pg_stat_statements extension is created in the current database. */
export async function extensionPresent(conn: ConnectionOptions): Promise<boolean> {
  const rows = await queryReadOnly(
    conn,
    "SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'",
  );
  return rows.length > 0;
}

/**
 * Snapshot pg_stat_statements for the current database. PG13 renamed the timing
 * columns (total_time → total_exec_time) and added wal_bytes, so the SELECT is
 * gated on the server version. Scoped to the current DB via dbid to avoid the
 * cross-database entries pg_stat_statements accumulates server-wide.
 */
export async function snapshotStatements(
  conn: ConnectionOptions,
  versionNum: number,
): Promise<PgssRow[]> {
  const pg13 = versionNum >= 130000;
  const totalCol = pg13 ? "total_exec_time" : "total_time";
  const walCol = pg13 ? "wal_bytes" : "0";
  const sql = `
    SELECT queryid::text AS queryid, query,
           calls, ${totalCol} AS total_exec_ms, rows,
           shared_blks_hit, shared_blks_read, temp_blks_read, temp_blks_written,
           ${walCol} AS wal_bytes
    FROM pg_stat_statements
    WHERE queryid IS NOT NULL
      AND dbid = (SELECT oid FROM pg_database WHERE datname = current_database())`;
  const rows = await queryReadOnly<Record<string, unknown>>(conn, sql);
  return rows.map((r) => ({
    queryid: String(r.queryid),
    query: String(r.query ?? ""),
    calls: num(r.calls),
    totalExecMs: num(r.total_exec_ms),
    rows: num(r.rows),
    sharedHit: num(r.shared_blks_hit),
    sharedRead: num(r.shared_blks_read),
    tempRead: num(r.temp_blks_read),
    tempWritten: num(r.temp_blks_written),
    walBytes: num(r.wal_bytes),
  }));
}

// pg_stat_database is now folded into activity.ts's snapshotDbAndActivity — merged
// into the SAME query as pg_stat_activity so the collector's tick opens one fewer
// connection (a live-testcontainers run found a third short-lived connection per
// tick reliably destabilized the integration suite — see activity.ts's header).
