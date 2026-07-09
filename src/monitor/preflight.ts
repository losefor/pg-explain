/**
 * Onboarding checklist for `monitor --check` / `serve --check`: run a handful of
 * read-only probes and report pass/fail/warn per check instead of failing on the
 * first missing prerequisite. Pure given a `run` function so it's unit-testable
 * against canned rows (see queryReadOnly's shape) without a real database.
 */
import { type ConnectionOptions, queryReadOnly } from "../db/client.ts";

export type CheckStatus = "ok" | "warn" | "fail";

export interface PreflightCheck {
  id: string;
  status: CheckStatus;
  summary: string;
  /** Present on warn/fail: what to do about it. */
  remediation?: string;
}

type Row = Record<string, unknown>;
type Runner = <T = Row>(sql: string) => Promise<T[]>;

const num = (v: unknown): number => Number(v ?? 0);
const str = (v: unknown): string => String(v ?? "");

/** Run every check against one connection, each isolated so one failure (e.g. a
 *  missing extension) doesn't prevent the others from reporting. */
export async function runPreflight(conn: ConnectionOptions): Promise<PreflightCheck[]> {
  const run: Runner = (sql) => queryReadOnly(conn, sql);
  return Promise.all([
    checkConnect(run),
    checkVersion(run),
    checkExtension(run),
    checkTrack(run),
    checkIoTiming(run),
    checkMonitorRole(run),
    checkExplainProbe(run),
  ]);
}

async function safely(id: string, fn: () => Promise<PreflightCheck>): Promise<PreflightCheck> {
  try {
    return await fn();
  } catch (err) {
    return {
      id,
      status: "fail",
      summary: `check errored: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function checkConnect(run: Runner): Promise<PreflightCheck> {
  return safely("connect", async () => {
    await run("SELECT 1");
    return { id: "connect", status: "ok", summary: "connected" };
  });
}

async function checkVersion(run: Runner): Promise<PreflightCheck> {
  return safely("version", async () => {
    const rows = await run<{ n: string }>("SELECT current_setting('server_version_num') AS n");
    const v = num(rows[0]?.n);
    if (v < 130000)
      return {
        id: "version",
        status: "warn",
        summary: `PostgreSQL ${Math.floor(v / 10000)} is older than 13`,
        remediation: "Upgrade to PG13+ for accurate query timing columns (total_exec_time).",
      };
    return { id: "version", status: "ok", summary: `PostgreSQL ${Math.floor(v / 10000)}` };
  });
}

async function checkExtension(run: Runner): Promise<PreflightCheck> {
  return safely("pg_stat_statements", async () => {
    const rows = await run("SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'");
    if (rows.length === 0)
      return {
        id: "pg_stat_statements",
        status: "fail",
        summary: "extension not installed in this database",
        remediation:
          "Set shared_preload_libraries='pg_stat_statements' (restart required), then CREATE EXTENSION pg_stat_statements;",
      };
    return { id: "pg_stat_statements", status: "ok", summary: "installed" };
  });
}

async function checkTrack(run: Runner): Promise<PreflightCheck> {
  return safely("pg_stat_statements.track", async () => {
    // current_setting() (not SHOW, which doesn't support column aliasing) so the
    // result lands in a known column regardless of the setting's own name.
    const rows = await run<{ v: string }>(
      "SELECT current_setting('pg_stat_statements.track') AS v",
    );
    const v = str(rows[0]?.v);
    if (v === "none")
      return {
        id: "pg_stat_statements.track",
        status: "fail",
        summary: "set to 'none' — no statements are being tracked",
        remediation: "ALTER SYSTEM SET pg_stat_statements.track = 'top'; then reload.",
      };
    return { id: "pg_stat_statements.track", status: "ok", summary: v };
  });
}

async function checkIoTiming(run: Runner): Promise<PreflightCheck> {
  return safely("track_io_timing", async () => {
    const rows = await run<{ v: string }>("SELECT current_setting('track_io_timing') AS v");
    const on = str(rows[0]?.v) === "on";
    return on
      ? { id: "track_io_timing", status: "ok", summary: "on" }
      : {
          id: "track_io_timing",
          status: "warn",
          summary: "off — I/O timing findings will be unavailable",
          remediation: "ALTER SYSTEM SET track_io_timing = on; then reload (no restart needed).",
        };
  });
}

async function checkMonitorRole(run: Runner): Promise<PreflightCheck> {
  return safely("visibility", async () => {
    const rows = await run<{ is_super: boolean; has_monitor: boolean }>(
      `SELECT usesuper AS is_super,
              EXISTS (
                SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid
                WHERE r.rolname = 'pg_monitor' AND m.member = (SELECT oid FROM pg_roles WHERE rolname = current_user)
              ) AS has_monitor
       FROM pg_user WHERE usename = current_user`,
    );
    const r = rows[0];
    if (r?.is_super || r?.has_monitor)
      return { id: "visibility", status: "ok", summary: "can see all sessions' statements" };
    return {
      id: "visibility",
      status: "warn",
      summary: "role lacks pg_monitor — will only see its own statements in pg_stat_statements",
      remediation: "GRANT pg_monitor TO <role>; (least-privilege alternative to superuser).",
    };
  });
}

async function checkExplainProbe(run: Runner): Promise<PreflightCheck> {
  return safely("explain", async () => {
    await run("EXPLAIN (FORMAT JSON) SELECT 1");
    return { id: "explain", status: "ok", summary: "EXPLAIN works" };
  });
}

const ICON: Record<CheckStatus, string> = { ok: "✓", warn: "⚠", fail: "✗" };

/** Render a checklist for terminal output: one line per check, remediation indented below. */
export function formatPreflight(label: string, checks: PreflightCheck[]): string {
  const lines = [`${label}:`];
  for (const c of checks) {
    lines.push(`  ${ICON[c.status]} ${c.id}: ${c.summary}`);
    if (c.remediation) lines.push(`      → ${c.remediation}`);
  }
  return lines.join("\n");
}

/** Worst status across a checklist — drives the process exit code. */
export function worstStatus(checks: PreflightCheck[]): CheckStatus {
  if (checks.some((c) => c.status === "fail")) return "fail";
  if (checks.some((c) => c.status === "warn")) return "warn";
  return "ok";
}
