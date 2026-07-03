import { describe, expect, it } from "vitest";
import {
  type CaptureCandidate,
  type SamplingConfig,
  selectForCapture,
} from "../../../src/monitor/sampling.ts";

const cfg: SamplingConfig = { maxPerTick: 3, cooldownMs: 1000, topN: 5 };
const cand = (over: Partial<CaptureCandidate>): CaptureCandidate => ({
  queryid: "q",
  normalizedSql: "SELECT 1",
  totalExecMsThisTick: 0,
  lastCaptured: null,
  ...over,
});

describe("selectForCapture", () => {
  it("always picks novel (never-attempted) fingerprints", () => {
    const picked = selectForCapture(
      [cand({ queryid: "a", lastCaptured: null, totalExecMsThisTick: 1 })],
      10_000,
      cfg,
    );
    expect(picked.map((c) => c.queryid)).toEqual(["a"]);
  });

  it("does not re-capture within the cooldown", () => {
    const picked = selectForCapture(
      [cand({ queryid: "a", lastCaptured: 9500, totalExecMsThisTick: 999 })],
      10_000, // 500ms since capture < 1000ms cooldown
      cfg,
    );
    expect(picked).toHaveLength(0);
  });

  it("re-captures a hot fingerprint once the cooldown passes", () => {
    const picked = selectForCapture(
      [cand({ queryid: "a", lastCaptured: 8000, totalExecMsThisTick: 999 })],
      10_000, // 2000ms since capture > cooldown
      cfg,
    );
    expect(picked.map((c) => c.queryid)).toEqual(["a"]);
  });

  it("skips a cooled-down fingerprint that is no longer in the top-N by load", () => {
    // 6 already-captured candidates; topN=5 → the least-loaded (rank 5) is excluded.
    const cands = Array.from({ length: 6 }, (_, i) =>
      cand({ queryid: `q${i}`, lastCaptured: 0, totalExecMsThisTick: 100 - i }),
    );
    const picked = selectForCapture(cands, 10_000, { ...cfg, maxPerTick: 10 });
    expect(picked.map((c) => c.queryid)).toEqual(["q0", "q1", "q2", "q3", "q4"]); // q5 excluded
  });

  it("caps the number captured per tick, most-loaded first", () => {
    const cands = [
      cand({ queryid: "low", totalExecMsThisTick: 1 }),
      cand({ queryid: "high", totalExecMsThisTick: 100 }),
      cand({ queryid: "mid", totalExecMsThisTick: 50 }),
      cand({ queryid: "tiny", totalExecMsThisTick: 0 }),
    ];
    const picked = selectForCapture(cands, 10_000, { ...cfg, maxPerTick: 2 });
    expect(picked.map((c) => c.queryid)).toEqual(["high", "mid"]);
  });
});
