import { describe, expect, it } from "vitest";
import {
  type AlertInputs,
  type AlertRule,
  evaluateRules,
} from "../../../src/monitor/alerts/rules.ts";

const inputs = (over: Partial<AlertInputs> = {}): AlertInputs => ({
  reachable: true,
  cacheHitRatio: 0.99,
  deadlocks: 0,
  regressions: [],
  severities: [],
  connectionSaturation: null,
  idleInTxAgeSeconds: null,
  ...over,
});
const r = (type: AlertRule["type"], params: Record<string, number | string> = {}): AlertRule => ({
  id: type,
  type,
  params,
  channelIds: [],
  enabled: true,
});

describe("evaluateRules", () => {
  it("cache_hit_low fires below threshold only", () => {
    const rule = r("cache_hit_low", { threshold: 0.9 });
    expect(evaluateRules([rule], inputs({ cacheHitRatio: 0.8 }), false)[0]?.active).toBe(true);
    expect(evaluateRules([rule], inputs({ cacheHitRatio: 0.95 }), false)[0]?.active).toBe(false);
  });

  it("deadlocks fires when any occurred", () => {
    expect(evaluateRules([r("deadlocks")], inputs({ deadlocks: 2 }), false)[0]?.active).toBe(true);
  });

  it("db_unreachable is the ONLY rule evaluated on a failed tick", () => {
    const rules = [r("db_unreachable"), r("deadlocks"), r("cache_hit_low")];
    const conds = evaluateRules(rules, inputs({ reachable: false, deadlocks: 5 }), true);
    expect(conds).toHaveLength(1);
    expect(conds[0]?.subject).toBe("db");
    expect(conds[0]?.active).toBe(true);
  });

  it("regression yields one active condition per regressed queryid", () => {
    const conds = evaluateRules(
      [r("regression")],
      inputs({ regressions: [{ queryid: "q1", detail: "plan changed" }] }),
      false,
    );
    expect(conds).toEqual([
      { ruleId: "regression", subject: "q1", active: true, detail: "plan changed" },
    ]);
  });

  it("query_severity fires at/above the configured minimum severity", () => {
    const rule = r("query_severity", { minSeverity: "warn" });
    const conds = evaluateRules(
      [rule],
      inputs({
        severities: [
          { queryid: "a", severity: "error" },
          { queryid: "b", severity: "info" },
        ],
      }),
      false,
    );
    expect(conds.find((c) => c.subject === "a")?.active).toBe(true);
    expect(conds.find((c) => c.subject === "b")?.active).toBe(false);
  });

  it("skips disabled rules", () => {
    const rule = { ...r("deadlocks"), enabled: false };
    expect(evaluateRules([rule], inputs({ deadlocks: 9 }), false)).toHaveLength(0);
  });
});
