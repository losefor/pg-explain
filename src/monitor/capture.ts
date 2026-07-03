/**
 * Cost-only plan capture for a query fingerprint. Feeds the normalized SQL through
 * `explainScript` (the never-executes path: no ANALYZE/BUFFERS, GENERIC_PLAN on
 * PG16+ for $n params) and runs the resulting plan through the existing `analyze()`
 * engine — so a monitored query gets the same findings + plan tree as a manual run,
 * without ever executing the query. Literals are redacted before anything is stored.
 */

import type { PgExplainConfig } from "../config.ts";
import type { AnalysisResult, Severity } from "../core/model.ts";
import { flatten } from "../core/parse.ts";
import { type ConnectionOptions, explainScript } from "../db/client.ts";
import { analyze } from "../index.ts";
import { buildReport } from "../report/json.ts";

export interface CaptureResult {
  /** "cost-only" when a plan was captured; null when it couldn't be (see reason). */
  planSource: "cost-only" | null;
  reason?: string;
  report?: Record<string, unknown>;
  verdict?: string;
  worstSeverity?: Severity | null;
  /** The raw EXPLAIN (FORMAT JSON) text, kept for later re-analysis / diff. */
  planText?: string;
  /** Structural node-type signature, for plan-shape-change detection (Phase 4). */
  planSignature?: string;
}

const PARAM_RE = /\$\d+/;
const GENERIC_PLAN_MIN = 160000; // PG16

/** Cost-only-EXPLAIN a normalized query and analyze the plan. Never executes it. */
export async function capturePlan(
  conn: ConnectionOptions,
  normalizedSql: string,
  versionNum: number,
  config: PgExplainConfig,
  opts: { statementTimeoutMs?: number; lockTimeoutMs?: number } = {},
): Promise<CaptureResult> {
  // Planning a $n-parameterized query without executing needs GENERIC_PLAN (PG16+).
  // On older servers, substituting values would change the plan or error — so skip.
  if (versionNum < GENERIC_PLAN_MIN && PARAM_RE.test(normalizedSql)) {
    return {
      planSource: null,
      reason: "Parameterized query needs PostgreSQL 16+ (GENERIC_PLAN) for a cost-only plan.",
    };
  }

  let planJson: string | undefined;
  let reason: string | undefined;
  try {
    const { units } = await explainScript(conn, [{ label: "monitor", sql: normalizedSql }], {
      statementTimeoutMs: opts.statementTimeoutMs ?? 5_000,
      lockTimeoutMs: opts.lockTimeoutMs ?? 2_000,
    });
    planJson = units[0]?.planJson;
    reason = units[0]?.error?.title;
  } catch (err) {
    reason = err instanceof Error ? err.message : String(err);
  }

  if (!planJson) {
    return { planSource: null, reason: reason ?? "EXPLAIN produced no plan." };
  }

  const result = analyze(planJson, { config, redact: true });
  return {
    planSource: "cost-only",
    report: buildReport(result),
    verdict: result.verdict,
    worstSeverity: result.worstSeverity,
    planText: planJson,
    planSignature: planSignature(result),
  };
}

/** Node-type structure joined into a comparable string (Seq Scan>Hash Join>…). */
function planSignature(result: AnalysisResult): string {
  return flatten(result.tree.root)
    .map((n) => n.nodeType)
    .join(">");
}
