import { describe, expect, it } from "vitest";
import {
  newCounters,
  recordCapture,
  recordFailure,
  recordTick,
  renderMetrics,
} from "../../../src/monitor/metrics.ts";
import { openMonitorStore } from "../../../src/server/store/monitor.ts";

describe("renderMetrics", () => {
  it("renders OpenMetrics text with gauges from the store and counters from the registry", () => {
    const store = openMonitorStore(":memory:");
    const projectId = store.resolveProject("prod");
    store.insertDbHealth(projectId, {
      bucketTs: 1000,
      numbackends: 5,
      dXactCommit: 10,
      dXactRollback: 0,
      dDeadlocks: 0,
      dTupReturned: 100,
      dTupFetched: 100,
      dTupInserted: 0,
      dTupUpdated: 0,
      dTupDeleted: 0,
      dTempBytes: 0,
      cacheHitRatio: 0.97,
      maxConnections: null,
      idleInTxMaxAgeS: null,
      longestTxnAgeS: null,
    });
    store.recordTick(projectId, 2000);
    store.upsertFingerprint(projectId, {
      queryid: "q1",
      dbname: "app",
      normalizedSql: "SELECT $1",
      seenAt: 1000,
    });
    store.insertStatsSamples(projectId, [
      {
        queryid: "q1",
        query: "SELECT $1",
        bucketTs: 1000,
        dCalls: 5,
        dTotalExecMs: 50,
        meanExecMs: 10,
        dRows: 5,
        dSharedHit: 5,
        dSharedRead: 0,
        cacheHitRatio: 1,
        dTempRead: 0,
        dTempWritten: 0,
        dWalBytes: 0,
      },
    ]);

    const counters = newCounters();
    recordTick(counters, "prod");
    recordTick(counters, "prod");
    recordFailure(counters, "prod");
    recordCapture(counters, "prod");

    const text = renderMetrics(store, counters, 5000);
    store.close();

    expect(text).toContain("# TYPE pgx_cache_hit_ratio gauge");
    expect(text).toContain('pgx_cache_hit_ratio{project="prod"} 0.97');
    expect(text).toContain('pgx_numbackends{project="prod"} 5');
    expect(text).toContain('pgx_agent_last_tick_seconds{project="prod"} 2');
    expect(text).toContain('pgx_top_query_mean_ms{project="prod",queryid="q1"} 10');
    expect(text).toContain('pgx_ticks_total{project="prod"} 2');
    expect(text).toContain('pgx_tick_failures_total{project="prod"} 1');
    expect(text).toContain('pgx_captures_total{project="prod"} 1');
    expect(text.trim().endsWith("# EOF")).toBe(true);
  });

  it("omits a metric family's samples for a project with no data yet, without crashing", () => {
    const store = openMonitorStore(":memory:");
    store.resolveProject("empty");
    const text = renderMetrics(store, newCounters());
    store.close();
    expect(text).toContain("# EOF");
    expect(text).not.toContain('project="empty"');
  });

  it("escapes a double quote in a label value", () => {
    const store = openMonitorStore(":memory:");
    const projectId = store.resolveProject('weird"name');
    store.recordTick(projectId, 5000);
    const text = renderMetrics(store, newCounters());
    store.close();
    expect(text).toContain('project="weird\\"name"');
  });
});
