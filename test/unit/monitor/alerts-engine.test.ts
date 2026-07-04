import { describe, expect, it } from "vitest";
import { type AlertState, step } from "../../../src/monitor/alerts/engine.ts";
import type { AlertRule, Condition } from "../../../src/monitor/alerts/rules.ts";

const rule = (params: Record<string, number | string> = {}): AlertRule => ({
  id: "r1",
  type: "cache_hit_low",
  params,
  channelIds: [],
  enabled: true,
});
const rulesById = (r: AlertRule) => new Map([[r.id, r]]);
const cond = (active: boolean): Condition[] => [
  { ruleId: "r1", subject: "db", active, detail: "d" },
];

describe("alert engine step", () => {
  it("fires only after fireAfter consecutive active ticks", () => {
    const rs = rulesById(rule({ fireAfter: 2 }));
    let states: AlertState[] = [];
    let r = step(rs, states, cond(true), 1000);
    expect(r.notifications).toHaveLength(0); // 1st active tick — not yet
    states = r.states;
    r = step(rs, states, cond(true), 2000);
    expect(r.notifications).toEqual([
      { ruleId: "r1", subject: "db", status: "firing", detail: "d" },
    ]);
  });

  it("does not re-notify within cooldown, then re-notifies after it", () => {
    const rs = rulesById(rule({ fireAfter: 1, cooldownS: 100 }));
    let r = step(rs, [], cond(true), 0); // fires
    expect(r.notifications).toHaveLength(1);
    r = step(rs, r.states, cond(true), 50_000); // 50s < 100s cooldown
    expect(r.notifications).toHaveLength(0);
    r = step(rs, r.states, cond(true), 150_000); // 150s since fire ≥ cooldown
    expect(r.notifications).toHaveLength(1);
  });

  it("resolves only after resolveAfter clean ticks, once", () => {
    const rs = rulesById(rule({ fireAfter: 1, resolveAfter: 2 }));
    let r = step(rs, [], cond(true), 0); // firing
    r = step(rs, r.states, cond(false), 1000); // 1 clean — not yet
    expect(r.notifications).toHaveLength(0);
    r = step(rs, r.states, cond(false), 2000); // 2 clean — resolve
    expect(r.notifications).toEqual([
      { ruleId: "r1", subject: "db", status: "resolved", detail: "d" },
    ]);
    r = step(rs, r.states, cond(false), 3000); // stays resolved, silent
    expect(r.notifications).toHaveLength(0);
  });

  it("freezes untouched states (outage: only db_unreachable evaluated)", () => {
    const rs = rulesById(rule({ fireAfter: 1 }));
    const firing = step(rs, [], cond(true), 0).states;
    // Next tick passes NO conditions for r1 (frozen) — state must persist unchanged.
    const r = step(rs, firing, [], 1000);
    expect(r.notifications).toHaveLength(0);
    expect(r.states.find((s) => s.ruleId === "r1")?.status).toBe("firing");
  });
});
