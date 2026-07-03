import { describe, expect, it } from "vitest";
import {
  diffDbHealth,
  diffRow,
  diffStatements,
  type PgStatDbRow,
  type PgssRow,
} from "../../../src/monitor/deltas.ts";

const row = (over: Partial<PgssRow> = {}): PgssRow => ({
  queryid: "1",
  query: "SELECT $1",
  calls: 0,
  totalExecMs: 0,
  rows: 0,
  sharedHit: 0,
  sharedRead: 0,
  tempRead: 0,
  tempWritten: 0,
  walBytes: 0,
  ...over,
});

describe("diffRow", () => {
  it("computes deltas, mean, and cache-hit ratio", () => {
    const prev = row({ calls: 10, totalExecMs: 100, rows: 50, sharedHit: 80, sharedRead: 20 });
    const curr = row({ calls: 15, totalExecMs: 175, rows: 80, sharedHit: 170, sharedRead: 30 });
    const d = diffRow(prev, curr);
    expect(d).not.toBeNull();
    expect(d?.dCalls).toBe(5);
    expect(d?.dTotalExecMs).toBe(75);
    expect(d?.meanExecMs).toBe(15); // 75 / 5
    expect(d?.dRows).toBe(30);
    expect(d?.cacheHitRatio).toBeCloseTo(90 / 100); // dHit 90 / (90 + 10)
  });

  it("returns null on reset (calls went backwards) so no spurious spike is emitted", () => {
    const prev = row({ calls: 1000, totalExecMs: 5000 });
    const curr = row({ calls: 3, totalExecMs: 12 }); // pg_stat_statements_reset()
    expect(diffRow(prev, curr)).toBeNull();
  });

  it("returns null when there was no activity (calls unchanged)", () => {
    const prev = row({ calls: 42, totalExecMs: 100 });
    expect(diffRow(prev, row({ calls: 42, totalExecMs: 100 }))).toBeNull();
  });

  it("yields a null cache-hit ratio when no blocks were touched", () => {
    const prev = row({ calls: 1 });
    const curr = row({ calls: 2 });
    expect(diffRow(prev, curr)?.cacheHitRatio).toBeNull();
  });
});

describe("diffStatements", () => {
  it("baselines a first-seen queryid (no delta) but diffs a known one", () => {
    const prev = new Map<string, PgssRow>([["1", row({ queryid: "1", calls: 5 })]]);
    const curr = [row({ queryid: "1", calls: 8 }), row({ queryid: "2", calls: 3 })];
    const { deltas, next } = diffStatements(prev, curr);
    expect(deltas.map((d) => d.queryid)).toEqual(["1"]); // only the known one
    expect(deltas[0]?.dCalls).toBe(3);
    expect(next.size).toBe(2); // both carried forward as the new baseline
    expect(next.get("2")?.calls).toBe(3);
  });

  it("drops evicted queryids from the next baseline", () => {
    const prev = new Map<string, PgssRow>([["gone", row({ queryid: "gone", calls: 9 })]]);
    const { deltas, next } = diffStatements(prev, [row({ queryid: "new", calls: 1 })]);
    expect(deltas).toHaveLength(0);
    expect(next.has("gone")).toBe(false);
    expect(next.has("new")).toBe(true);
  });
});

describe("diffDbHealth", () => {
  const db = (over: Partial<PgStatDbRow> = {}): PgStatDbRow => ({
    numbackends: 3,
    xactCommit: 0,
    xactRollback: 0,
    deadlocks: 0,
    tupReturned: 0,
    tupFetched: 0,
    tupInserted: 0,
    tupUpdated: 0,
    tupDeleted: 0,
    tempBytes: 0,
    blksHit: 0,
    blksRead: 0,
    ...over,
  });

  it("passes numbackends through as a gauge and diffs the counters", () => {
    const d = diffDbHealth(
      db({ xactCommit: 100, blksHit: 900, blksRead: 100 }),
      db({ numbackends: 7, xactCommit: 150, blksHit: 1800, blksRead: 200 }),
    );
    expect(d?.numbackends).toBe(7);
    expect(d?.dXactCommit).toBe(50);
    expect(d?.cacheHitRatio).toBeCloseTo(900 / 1000);
  });

  it("returns null on a stats reset", () => {
    expect(diffDbHealth(db({ xactCommit: 500 }), db({ xactCommit: 2 }))).toBeNull();
  });
});
