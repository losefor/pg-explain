import { describe, expect, it, vi } from "vitest";

// Mock the DB layer so snapshotDbAndActivity is exercised without a real Postgres
// (matches the preflight.test.ts pattern). aggregateActivity is pure and never
// touches this mock, so it's unaffected.
vi.mock("../../../src/db/client.ts", () => ({ queryReadOnly: vi.fn() }));

import { queryReadOnly } from "../../../src/db/client.ts";
import {
  type ActivityRow,
  aggregateActivity,
  snapshotDbAndActivity,
} from "../../../src/monitor/activity.ts";

const mockQuery = vi.mocked(queryReadOnly);
const conn = { connectTimeoutMs: 1000 };

describe("aggregateActivity", () => {
  const row = (over: Partial<ActivityRow> = {}): ActivityRow => ({
    waitEventType: null,
    waitEvent: null,
    state: "active",
    xactAgeSeconds: null,
    ...over,
  });

  it("counts active sessions by wait event, labeling no-wait as CPU", () => {
    const agg = aggregateActivity([
      row({ waitEventType: "Lock", waitEvent: "relation" }),
      row({ waitEventType: "Lock", waitEvent: "relation" }),
      row({ waitEventType: "IO", waitEvent: "DataFileRead" }),
      row(), // no wait_event at all — actively running on CPU
    ]);
    expect(agg.waitCounts).toEqual(
      expect.arrayContaining([
        { waitEventType: "Lock", waitEvent: "relation", n: 2 },
        { waitEventType: "IO", waitEvent: "DataFileRead", n: 1 },
        { waitEventType: "CPU", waitEvent: "none", n: 1 },
      ]),
    );
  });

  it("excludes idle sessions from wait-event counts", () => {
    const agg = aggregateActivity([
      row({ state: "idle", waitEventType: "Client", waitEvent: "ClientRead" }),
    ]);
    expect(agg.waitCounts).toEqual([]);
  });

  it("tracks the oldest idle-in-transaction age separately from the oldest open transaction", () => {
    const agg = aggregateActivity([
      row({ state: "idle in transaction", xactAgeSeconds: 300 }),
      row({ state: "idle in transaction", xactAgeSeconds: 50 }),
      row({ state: "active", xactAgeSeconds: 900 }), // long-running but not idle-in-tx
    ]);
    expect(agg.idleInTxMaxAgeSeconds).toBe(300);
    expect(agg.longestTxnAgeSeconds).toBe(900); // the active txn is older than either idle-in-tx one
  });

  it("treats the aborted idle-in-transaction state the same as plain idle-in-transaction", () => {
    const agg = aggregateActivity([
      row({ state: "idle in transaction (aborted)", xactAgeSeconds: 60 }),
    ]);
    expect(agg.idleInTxMaxAgeSeconds).toBe(60);
  });

  it("returns null ages when nothing has an open transaction", () => {
    const agg = aggregateActivity([row({ state: "idle", xactAgeSeconds: null })]);
    expect(agg.idleInTxMaxAgeSeconds).toBeNull();
    expect(agg.longestTxnAgeSeconds).toBeNull();
  });
});

describe("snapshotDbAndActivity", () => {
  const dbCols = {
    numbackends: "5",
    xact_commit: "10",
    xact_rollback: "1",
    deadlocks: "0",
    tup_returned: "100",
    tup_fetched: "90",
    tup_inserted: "2",
    tup_updated: "1",
    tup_deleted: "0",
    temp_bytes: "0",
    blks_hit: "95",
    blks_read: "5",
  };

  it("maps pg_stat_database + pg_stat_activity + max_connections in ONE query (not three)", async () => {
    mockQuery.mockResolvedValue([
      {
        ...dbCols,
        maxConnections: "100",
        waitEventType: "Lock",
        waitEvent: "tuple",
        state: "active",
        xactAgeSeconds: "1.5",
      },
    ] as never);
    const result = await snapshotDbAndActivity(conn);
    expect(mockQuery).toHaveBeenCalledTimes(1); // one round-trip, not two or three
    expect(result.maxConnections).toBe(100);
    expect(result.db).toEqual({
      numbackends: 5,
      xactCommit: 10,
      xactRollback: 1,
      deadlocks: 0,
      tupReturned: 100,
      tupFetched: 90,
      tupInserted: 2,
      tupUpdated: 1,
      tupDeleted: 0,
      tempBytes: 0,
      blksHit: 95,
      blksRead: 5,
    });
    expect(result.activityRows).toEqual([
      { waitEventType: "Lock", waitEvent: "tuple", state: "active", xactAgeSeconds: 1.5 },
    ]);
  });

  it("still reports the db row and max_connections when the LEFT JOIN's only row is all-null", async () => {
    mockQuery.mockResolvedValue([
      {
        ...dbCols,
        maxConnections: "100",
        waitEventType: null,
        waitEvent: null,
        state: null,
        xactAgeSeconds: null,
      },
    ] as never);
    const result = await snapshotDbAndActivity(conn);
    expect(result.maxConnections).toBe(100);
    expect(result.db.numbackends).toBe(5);
    expect(result.activityRows).toEqual([]); // the all-null placeholder row is filtered out
  });

  it("defaults to a zeroed db row when the query returns nothing at all", async () => {
    mockQuery.mockResolvedValue([] as never);
    const result = await snapshotDbAndActivity(conn);
    expect(result.db.numbackends).toBe(0);
    expect(result.maxConnections).toBe(0);
    expect(result.activityRows).toEqual([]);
  });
});
