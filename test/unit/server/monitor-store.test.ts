import { describe, expect, it } from "vitest";
import { openMonitorStore, type StatsSample } from "../../../src/server/store/monitor.ts";

const sample = (over: Partial<StatsSample> = {}): StatsSample => ({
  queryid: "1",
  query: "SELECT $1",
  bucketTs: 1000,
  dCalls: 10,
  dTotalExecMs: 100,
  meanExecMs: 10,
  dRows: 50,
  dSharedHit: 90,
  dSharedRead: 10,
  cacheHitRatio: 0.9,
  dTempRead: 0,
  dTempWritten: 0,
  dWalBytes: 0,
  ...over,
});

describe("openMonitorStore", () => {
  it("seeds a default project", () => {
    const store = openMonitorStore(":memory:");
    const id = store.resolveProject("default");
    expect(id).toBeTruthy();
    expect(store.resolveProject("default")).toBe(id); // idempotent
    store.close();
  });

  it("resolves-or-creates named projects", () => {
    const store = openMonitorStore(":memory:");
    const a = store.resolveProject("prod");
    const b = store.resolveProject("prod");
    const c = store.resolveProject("staging");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    store.close();
  });

  it("getProject is read-only: unknown names return null without creating a row", () => {
    const store = openMonitorStore(":memory:");
    expect(store.getProject("ghost")).toBeNull();
    expect(store.listProjects().map((p) => p.name)).toEqual(["default"]); // ghost not created
    expect(store.getProject("default")).toBeTruthy();
    store.close();
  });

  it("records a heartbeat: success clears the error, failure sets it", () => {
    const store = openMonitorStore(":memory:");
    const id = store.resolveProject("prod");
    store.recordTick(id, 5000, "boom");
    let prod = store.listProjects().find((p) => p.name === "prod");
    expect(prod?.lastTickTs).toBe(5000);
    expect(prod?.lastError).toBe("boom");
    store.recordTick(id, 6000); // healthy tick clears the error
    prod = store.listProjects().find((p) => p.name === "prod");
    expect(prod?.lastTickTs).toBe(6000);
    expect(prod?.lastError).toBeNull();
    store.close();
  });

  it("ranks top queries by summed total exec time within the window", () => {
    const store = openMonitorStore(":memory:");
    const p = store.resolveProject("default");
    store.upsertFingerprint(p, {
      queryid: "1",
      dbname: "app",
      normalizedSql: "SELECT a",
      seenAt: 1000,
    });
    store.upsertFingerprint(p, {
      queryid: "2",
      dbname: "app",
      normalizedSql: "SELECT b",
      seenAt: 1000,
    });
    store.insertStatsSamples(p, [
      sample({ queryid: "1", dTotalExecMs: 100 }),
      sample({ queryid: "2", dTotalExecMs: 500 }),
      sample({ queryid: "1", bucketTs: 2000, dTotalExecMs: 100 }), // "1" totals 200
    ]);
    const top = store.topQueries(p, 0);
    expect(top.map((t) => t.queryid)).toEqual(["2", "1"]); // 500 > 200
    expect(top[1]?.totalExecMs).toBe(200);
    expect(top[0]?.normalizedSql).toBe("SELECT b");
    store.close();
  });

  it("scopes samples by project and time window", () => {
    const store = openMonitorStore(":memory:");
    const p = store.resolveProject("default");
    store.upsertFingerprint(p, {
      queryid: "1",
      dbname: null,
      normalizedSql: "SELECT a",
      seenAt: 1000,
    });
    store.insertStatsSamples(p, [sample({ bucketTs: 1000 }), sample({ bucketTs: 5000 })]);
    expect(store.fingerprintSamples(p, "1", 0)).toHaveLength(2);
    expect(store.fingerprintSamples(p, "1", 3000)).toHaveLength(1); // only bucket 5000
    store.close();
  });

  it("prunes samples older than a cutoff", () => {
    const store = openMonitorStore(":memory:");
    const p = store.resolveProject("default");
    store.upsertFingerprint(p, { queryid: "1", dbname: null, normalizedSql: "x", seenAt: 1000 });
    store.insertStatsSamples(p, [sample({ bucketTs: 1000 }), sample({ bucketTs: 9000 })]);
    store.pruneOlderThan(5000);
    const left = store.fingerprintSamples(p, "1", 0);
    expect(left).toHaveLength(1);
    expect(left[0]?.bucketTs).toBe(9000);
    store.close();
  });

  it("records capture state and returns it for a fingerprint", () => {
    const store = openMonitorStore(":memory:");
    const p = store.resolveProject("default");
    store.upsertFingerprint(p, {
      queryid: "1",
      dbname: null,
      normalizedSql: "SELECT a",
      seenAt: 100,
    });
    expect(store.captureStates(p, ["1"])["1"]?.lastCaptured ?? null).toBeNull();

    store.updateFingerprintCapture(p, "1", {
      planSource: "cost-only",
      report: { verdict: "ok", diagnostics: [] },
      verdict: "ok",
      worstSeverity: null,
      planText: "[{}]",
      planSignature: "Seq Scan",
      captureMeanMs: 12.5,
      capturedAt: 500,
    });
    expect(store.captureStates(p, ["1"])["1"]?.lastCaptured).toBe(500);
    const fp = store.getFingerprint(p, "1");
    expect(fp?.planSource).toBe("cost-only");
    expect(fp?.planSignature).toBe("Seq Scan");
    expect(fp?.captureMeanMs).toBe(12.5);
    expect(fp?.report).toEqual({ verdict: "ok", diagnostics: [] });
    store.close();
  });

  it("stores and lists regression events newest-first, prunable by ts", () => {
    const store = openMonitorStore(":memory:");
    const p = store.resolveProject("default");
    store.insertEvent(p, { queryid: "1", ts: 1000, kind: "slower", detail: "up 60%" });
    store.insertEvent(p, { queryid: "1", ts: 3000, kind: "plan_shape", detail: "A → B" });
    const events = store.listEvents(p, 0);
    expect(events.map((e) => e.kind)).toEqual(["plan_shape", "slower"]); // newest first
    store.pruneOlderThan(2000);
    expect(store.listEvents(p, 0).map((e) => e.kind)).toEqual(["plan_shape"]);
    store.close();
  });

  it("round-trips alert channels, rules, states, and deliveries", () => {
    const store = openMonitorStore(":memory:");
    const p = store.resolveProject("default");

    store.upsertChannel(p, { id: "c1", type: "webhook", name: "ops", config: { url: "http://x" } });
    store.upsertRule(p, {
      id: "r1",
      type: "deadlocks",
      params: { fireAfter: 1 },
      channelIds: ["c1"],
      enabled: true,
    });
    expect(store.listChannels(p)).toHaveLength(1);
    expect(store.getChannel(p, "c1")?.config.url).toBe("http://x");
    expect(store.listRules(p)[0]?.channelIds).toEqual(["c1"]);

    store.saveAlertStates(p, [
      {
        ruleId: "r1",
        subject: "db",
        status: "firing",
        consecutiveActive: 1,
        consecutiveInactive: 0,
        firstFiredTs: 100,
        lastNotifiedTs: 100,
      },
    ]);
    expect(store.getAlertStates(p)[0]?.status).toBe("firing");

    store.insertDelivery(p, {
      ruleId: "r1",
      subject: "db",
      channelId: "c1",
      ts: 200,
      status: "ok",
      httpStatus: 200,
      error: null,
    });
    expect(store.listDeliveries(p, 0)[0]?.httpStatus).toBe(200);

    expect(store.deleteRule(p, "r1")).toBe(true);
    expect(store.deleteChannel(p, "c1")).toBe(true);
    expect(store.listRules(p)).toHaveLength(0);
    store.close();
  });

  it("stores and reads back db-health samples", () => {
    const store = openMonitorStore(":memory:");
    const p = store.resolveProject("default");
    store.insertDbHealth(p, {
      bucketTs: 1000,
      numbackends: 5,
      dXactCommit: 100,
      dXactRollback: 2,
      dDeadlocks: 0,
      dTupReturned: 1000,
      dTupFetched: 500,
      dTupInserted: 10,
      dTupUpdated: 5,
      dTupDeleted: 1,
      dTempBytes: 0,
      cacheHitRatio: 0.99,
      maxConnections: 100,
      idleInTxMaxAgeS: 42.5,
      longestTxnAgeS: 90,
    });
    const health = store.dbHealth(p, 0);
    expect(health).toHaveLength(1);
    expect(health[0]?.numbackends).toBe(5);
    expect(health[0]?.cacheHitRatio).toBeCloseTo(0.99);
    expect(health[0]?.maxConnections).toBe(100);
    expect(health[0]?.idleInTxMaxAgeS).toBeCloseTo(42.5);
    expect(health[0]?.longestTxnAgeS).toBe(90);
    store.close();
  });

  it("sums activity samples across the window, grouped by wait event", () => {
    const store = openMonitorStore(":memory:");
    const p = store.resolveProject("default");
    store.insertActivitySamples(p, 1000, [
      { waitEventType: "Lock", waitEvent: "relation", n: 2 },
      { waitEventType: "CPU", waitEvent: "none", n: 3 },
    ]);
    store.insertActivitySamples(p, 2000, [{ waitEventType: "Lock", waitEvent: "relation", n: 1 }]);
    const rows = store.activitySamples(p, 0);
    expect(rows).toEqual(
      expect.arrayContaining([
        { waitEventType: "Lock", waitEvent: "relation", n: 3 },
        { waitEventType: "CPU", waitEvent: "none", n: 3 },
      ]),
    );
    expect(store.activitySamples(p, 1500)).toEqual([
      { waitEventType: "Lock", waitEvent: "relation", n: 1 },
    ]);
    store.close();
  });
});
