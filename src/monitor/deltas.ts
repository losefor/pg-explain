/**
 * Pure delta math over pg_stat_statements / pg_stat_database cumulative counters.
 * No DB, no I/O — so it unit-tests in isolation. The collector owns the previous
 * snapshot; these functions turn (prev, curr) into per-interval deltas and detect
 * the counter-reset / entry-eviction case so a reset never emits a spurious spike.
 */

/** One raw cumulative pg_stat_statements row (queryid kept as TEXT — int8, can be negative). */
export interface PgssRow {
  queryid: string;
  query: string;
  calls: number;
  totalExecMs: number;
  rows: number;
  sharedHit: number;
  sharedRead: number;
  tempRead: number;
  tempWritten: number;
  walBytes: number;
}

/** Per-interval change for one query fingerprint. */
export interface StatsDelta {
  queryid: string;
  query: string;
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

function ratio(hit: number, read: number): number | null {
  const total = hit + read;
  return total > 0 ? hit / total : null;
}

/**
 * Delta for a single fingerprint, or null when nothing should be emitted:
 *  - reset/eviction (calls went backwards) — caller re-baselines to `curr`,
 *  - no activity (calls unchanged) — no sample worth storing.
 */
export function diffRow(prev: PgssRow, curr: PgssRow): StatsDelta | null {
  if (curr.calls < prev.calls) return null; // reset or evicted+recreated
  const dCalls = curr.calls - prev.calls;
  if (dCalls === 0) return null;
  const dTotalExecMs = curr.totalExecMs - prev.totalExecMs;
  const dSharedHit = curr.sharedHit - prev.sharedHit;
  const dSharedRead = curr.sharedRead - prev.sharedRead;
  return {
    queryid: curr.queryid,
    query: curr.query,
    dCalls,
    dTotalExecMs,
    meanExecMs: dCalls > 0 ? dTotalExecMs / dCalls : null,
    dRows: curr.rows - prev.rows,
    dSharedHit,
    dSharedRead,
    cacheHitRatio: ratio(dSharedHit, dSharedRead),
    dTempRead: curr.tempRead - prev.tempRead,
    dTempWritten: curr.tempWritten - prev.tempWritten,
    dWalBytes: curr.walBytes - prev.walBytes,
  };
}

/**
 * Diff a whole pg_stat_statements snapshot against the previous one. Returns the
 * deltas worth storing plus the `next` map to keep as the new baseline. A queryid
 * absent from `prev` establishes a baseline (no delta on first sight); one absent
 * from `curr` (evicted) simply drops out of `next`.
 */
export function diffStatements(
  prev: Map<string, PgssRow>,
  curr: PgssRow[],
): { deltas: StatsDelta[]; next: Map<string, PgssRow> } {
  const deltas: StatsDelta[] = [];
  const next = new Map<string, PgssRow>();
  for (const row of curr) {
    next.set(row.queryid, row);
    const before = prev.get(row.queryid);
    if (!before) continue; // first sight → baseline only
    const d = diffRow(before, row);
    if (d) deltas.push(d);
  }
  return { deltas, next };
}

/** Raw cumulative pg_stat_database counters (numbackends is a gauge, not cumulative). */
export interface PgStatDbRow {
  numbackends: number;
  xactCommit: number;
  xactRollback: number;
  deadlocks: number;
  tupReturned: number;
  tupFetched: number;
  tupInserted: number;
  tupUpdated: number;
  tupDeleted: number;
  tempBytes: number;
  blksHit: number;
  blksRead: number;
}

export interface DbHealthDelta {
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

/** Delta for the DB-health gauges, or null on reset (xact_commit went backwards). */
export function diffDbHealth(prev: PgStatDbRow, curr: PgStatDbRow): DbHealthDelta | null {
  if (curr.xactCommit < prev.xactCommit) return null; // stats_reset happened
  const dHit = curr.blksHit - prev.blksHit;
  const dRead = curr.blksRead - prev.blksRead;
  return {
    numbackends: curr.numbackends, // gauge — current value, not a delta
    dXactCommit: curr.xactCommit - prev.xactCommit,
    dXactRollback: curr.xactRollback - prev.xactRollback,
    dDeadlocks: curr.deadlocks - prev.deadlocks,
    dTupReturned: curr.tupReturned - prev.tupReturned,
    dTupFetched: curr.tupFetched - prev.tupFetched,
    dTupInserted: curr.tupInserted - prev.tupInserted,
    dTupUpdated: curr.tupUpdated - prev.tupUpdated,
    dTupDeleted: curr.tupDeleted - prev.tupDeleted,
    dTempBytes: curr.tempBytes - prev.tempBytes,
    cacheHitRatio: ratio(dHit, dRead),
  };
}
