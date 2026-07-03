import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "../../../src/config.ts";

// Mock the DB layer so capture is exercised without a real Postgres.
vi.mock("../../../src/db/client.ts", () => ({ explainScript: vi.fn() }));

import { explainScript } from "../../../src/db/client.ts";
import { capturePlan } from "../../../src/monitor/capture.ts";

const mockExplain = vi.mocked(explainScript);
const conn = { connectTimeoutMs: 1000 };

// Minimal cost-only EXPLAIN (FORMAT JSON) — no actual rows/time.
const SEQ_SCAN_PLAN = JSON.stringify([
  {
    Plan: {
      "Node Type": "Seq Scan",
      "Relation Name": "widget",
      "Plan Rows": 100000,
      "Plan Width": 8,
      "Startup Cost": 0,
      "Total Cost": 1834,
    },
  },
]);

// No beforeEach mock-reset: each test sets its own implementation (the ones that
// call explainScript), so there is nothing shared to reset. (A mock-touching
// beforeEach + an async-throwing mock trips a vitest unhandled-rejection false
// positive even though capturePlan catches it.)
describe("capturePlan", () => {
  it("cost-only-EXPLAINs, analyzes, and returns a report + signature", async () => {
    mockExplain.mockImplementation(async () => ({
      units: [{ label: "monitor", planJson: SEQ_SCAN_PLAN }],
      // biome-ignore lint/suspicious/noExplicitAny: caps unused by capture.
      caps: {} as any,
    }));
    const r = await capturePlan(conn, "SELECT * FROM widget", 160000, DEFAULT_CONFIG);
    expect(r.planSource).toBe("cost-only");
    expect(r.report).toBeTruthy();
    expect((r.report as { plan?: { nodeType?: string } }).plan?.nodeType).toBe("Seq Scan");
    expect(r.planSignature).toBe("Seq Scan");
    expect(r.planText).toBe(SEQ_SCAN_PLAN);
  });

  it("skips a parameterized query on PG<16 (no GENERIC_PLAN) without touching the DB", async () => {
    const before = mockExplain.mock.calls.length;
    const r = await capturePlan(conn, "SELECT * FROM widget WHERE id = $1", 150000, DEFAULT_CONFIG);
    expect(r.planSource).toBeNull();
    expect(r.reason).toMatch(/PostgreSQL 16/);
    expect(mockExplain.mock.calls.length).toBe(before); // early return, no DB call
  });

  it("returns null with the reason when EXPLAIN fails for the fingerprint", async () => {
    mockExplain.mockImplementation(async () => ({
      units: [
        {
          label: "monitor",
          // biome-ignore lint/suspicious/noExplicitAny: minimal diagnostic stub.
          error: { title: "relation does not exist" } as any,
        },
      ],
      // biome-ignore lint/suspicious/noExplicitAny: caps unused by capture.
      caps: {} as any,
    }));
    const r = await capturePlan(conn, "SELECT * FROM gone", 160000, DEFAULT_CONFIG);
    expect(r.planSource).toBeNull();
    expect(r.reason).toBe("relation does not exist");
  });

  it("does not throw when explainScript rejects", async () => {
    mockExplain.mockImplementation(async () => {
      throw new Error("connection refused");
    });
    const r = await capturePlan(conn, "SELECT 1", 160000, DEFAULT_CONFIG);
    expect(r.planSource).toBeNull();
    expect(r.reason).toBe("connection refused");
  });
});
