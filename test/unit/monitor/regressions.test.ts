import { describe, expect, it } from "vitest";
import {
  detectRegressions,
  findingKeysFromReport,
  type RegressionInput,
} from "../../../src/monitor/regressions.ts";

const base: RegressionInput = {
  oldSignature: "Seq Scan",
  newSignature: "Seq Scan",
  oldFindingKeys: [],
  newFindingKeys: [],
  oldMeanMs: 10,
  newMeanMs: 10,
  regressPct: 0.5,
};

describe("detectRegressions", () => {
  it("flags a plan-shape change", () => {
    const e = detectRegressions({ ...base, oldSignature: "Seq Scan", newSignature: "Index Scan" });
    expect(e.map((x) => x.kind)).toContain("plan_shape");
  });

  it("flags a newly-appeared finding, keyed by code+relation", () => {
    const e = detectRegressions({
      ...base,
      oldFindingKeys: ["PGX_COST_ONLY_PLAN|"],
      newFindingKeys: ["PGX_COST_ONLY_PLAN|", "PGX_SEQ_SCAN_LARGE|orders"],
    });
    expect(e.find((x) => x.kind === "new_finding")?.detail).toContain("PGX_SEQ_SCAN_LARGE");
  });

  it("flags a mean-time regression past the threshold", () => {
    const e = detectRegressions({ ...base, oldMeanMs: 10, newMeanMs: 16 }); // +60% > 50%
    expect(e.find((x) => x.kind === "slower")?.detail).toContain("60%");
  });

  it("does not flag a mean increase under the threshold", () => {
    const e = detectRegressions({ ...base, oldMeanMs: 10, newMeanMs: 14 }); // +40% < 50%
    expect(e.some((x) => x.kind === "slower")).toBe(false);
  });

  it("never fires on a first capture (no prior baseline)", () => {
    const e = detectRegressions({
      oldSignature: null,
      newSignature: "Seq Scan",
      oldFindingKeys: [],
      newFindingKeys: ["PGX_SEQ_SCAN_LARGE|orders"],
      oldMeanMs: null,
      newMeanMs: 100,
      regressPct: 0.5,
    });
    expect(e).toHaveLength(0);
  });

  it("stays quiet on a steady state", () => {
    expect(detectRegressions(base)).toHaveLength(0);
  });
});

describe("findingKeysFromReport", () => {
  it("keys by code and relation, empty for a null report", () => {
    expect(findingKeysFromReport(null)).toEqual([]);
    expect(
      findingKeysFromReport({
        diagnostics: [
          { code: "PGX_SEQ_SCAN_LARGE", location: { relation: "orders" } },
          { code: "PGX_COST_ONLY_PLAN" },
        ],
      }),
    ).toEqual(["PGX_SEQ_SCAN_LARGE|orders", "PGX_COST_ONLY_PLAN|"]);
  });
});
