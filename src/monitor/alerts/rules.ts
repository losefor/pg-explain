/**
 * Alert rule catalog + per-tick condition evaluation. Pure: the collector feeds it
 * this tick's inputs and it returns, per rule and subject, whether the problem is
 * present right now. Sustained-ness (fire after N consecutive, resolve after M
 * clean) is the engine's job — rules only answer "is it true this tick?".
 *
 * Fixed catalog, parameterized — deliberately no expression language.
 */
export type RuleType =
  | "cache_hit_low"
  | "deadlocks"
  | "db_unreachable"
  | "regression"
  | "query_severity"
  | "connection_saturation"
  | "idle_in_tx_age";

export interface AlertRule {
  id: string;
  type: RuleType;
  /** Rule-specific knobs (threshold, minSeverity, …) + engine knobs (fireAfter, cooldownS, resolveAfter). */
  params: Record<string, number | string>;
  channelIds: string[];
  enabled: boolean;
}

const SEV_RANK: Record<string, number> = { error: 3, warn: 2, info: 1 };

/** Everything a tick can tell the rules. `db` subject rules read the scalars; per-query rules read the arrays. */
export interface AlertInputs {
  reachable: boolean;
  cacheHitRatio: number | null;
  deadlocks: number;
  /** Regression events created this tick (subject = queryid). */
  regressions: { queryid: string; detail: string }[];
  /** Recent top queries with their worst finding severity (subject = queryid). */
  severities: { queryid: string; severity: string | null }[];
  /** numbackends / max_connections, 0-1+ (null if max_connections is unknown). */
  connectionSaturation: number | null;
  /** Oldest "idle in transaction" backend, in seconds (null if none). */
  idleInTxAgeSeconds: number | null;
}

/** A per-tick problem signal for one (rule, subject). */
export interface Condition {
  ruleId: string;
  subject: string;
  active: boolean;
  detail: string;
}

const DB = "db";

/**
 * Evaluate every enabled rule against this tick. `failedTick` = the snapshot itself
 * failed (DB unreachable): only db_unreachable is meaningful, so other rules are
 * left un-evaluated (their state is frozen, not resolved, during an outage).
 */
export function evaluateRules(
  rules: AlertRule[],
  inputs: AlertInputs,
  failedTick: boolean,
): Condition[] {
  const out: Condition[] = [];
  for (const r of rules) {
    if (!r.enabled) continue;
    if (r.type === "db_unreachable") {
      out.push({
        ruleId: r.id,
        subject: DB,
        active: !inputs.reachable,
        detail: "Database unreachable",
      });
      continue;
    }
    if (failedTick) continue; // freeze non-connectivity rules during an outage

    switch (r.type) {
      case "cache_hit_low": {
        const threshold = Number(r.params.threshold ?? 0.9);
        const v = inputs.cacheHitRatio;
        out.push({
          ruleId: r.id,
          subject: DB,
          active: v != null && v < threshold,
          detail: `Cache hit ${v == null ? "n/a" : `${(v * 100).toFixed(1)}%`} < ${(threshold * 100).toFixed(0)}%`,
        });
        break;
      }
      case "deadlocks":
        out.push({
          ruleId: r.id,
          subject: DB,
          active: inputs.deadlocks > 0,
          detail: `${inputs.deadlocks} deadlock(s) this interval`,
        });
        break;
      case "regression":
        // One condition per fingerprint that regressed this tick (fire-on-occurrence).
        for (const rg of inputs.regressions) {
          out.push({ ruleId: r.id, subject: rg.queryid, active: true, detail: rg.detail });
        }
        break;
      case "query_severity": {
        const min = SEV_RANK[String(r.params.minSeverity ?? "warn")] ?? 2;
        for (const s of inputs.severities) {
          const rank = s.severity ? (SEV_RANK[s.severity] ?? 0) : 0;
          out.push({
            ruleId: r.id,
            subject: s.queryid,
            active: rank >= min,
            detail: `Top query has a ${s.severity ?? "?"} finding`,
          });
        }
        break;
      }
      case "connection_saturation": {
        const threshold = Number(r.params.threshold ?? 0.9);
        const v = inputs.connectionSaturation;
        out.push({
          ruleId: r.id,
          subject: DB,
          active: v != null && v >= threshold,
          detail: `Connections at ${v == null ? "n/a" : `${(v * 100).toFixed(0)}%`} of max_connections (>= ${(threshold * 100).toFixed(0)}%)`,
        });
        break;
      }
      case "idle_in_tx_age": {
        const thresholdS = Number(r.params.thresholdSeconds ?? 300);
        const v = inputs.idleInTxAgeSeconds;
        out.push({
          ruleId: r.id,
          subject: DB,
          active: v != null && v >= thresholdS,
          detail: `Idle-in-transaction session open for ${v == null ? "n/a" : `${Math.round(v)}s`} (>= ${thresholdS}s)`,
        });
        break;
      }
    }
  }
  return out;
}
