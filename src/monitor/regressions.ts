/**
 * Lightweight regression detection between two captures of the same fingerprint.
 * Pure — the collector feeds it the old vs new capture state and it returns event
 * rows. Three signals: the plan SHAPE changed, a NEW advisor finding appeared, or
 * the mean time regressed past a threshold. A first capture (no prior baseline)
 * never fires. A detector, not an alerting system — delivery is out of scope.
 */
export type RegressionKind = "plan_shape" | "new_finding" | "slower";

export interface RegressionEvent {
  kind: RegressionKind;
  detail: string;
}

export interface RegressionInput {
  oldSignature: string | null;
  newSignature: string | null;
  /** Finding keys (`code|relation`) from the old and new reports. */
  oldFindingKeys: string[];
  newFindingKeys: string[];
  oldMeanMs: number | null;
  newMeanMs: number | null;
  /** Fractional mean-time increase that counts as a regression (0.5 = +50%). */
  regressPct: number;
}

export const DEFAULT_REGRESS_PCT = 0.5;

export function detectRegressions(i: RegressionInput): RegressionEvent[] {
  const events: RegressionEvent[] = [];
  const hadPriorCapture = i.oldSignature != null;

  if (i.oldSignature && i.newSignature && i.oldSignature !== i.newSignature) {
    events.push({
      kind: "plan_shape",
      detail: `Plan shape changed: ${i.oldSignature} → ${i.newSignature}`,
    });
  }

  if (hadPriorCapture) {
    const old = new Set(i.oldFindingKeys);
    const freshCodes = [
      ...new Set(i.newFindingKeys.filter((k) => !old.has(k)).map((k) => k.split("|")[0] as string)),
    ];
    if (freshCodes.length) {
      events.push({ kind: "new_finding", detail: `New finding(s): ${freshCodes.join(", ")}` });
    }
  }

  if (
    i.oldMeanMs != null &&
    i.newMeanMs != null &&
    i.oldMeanMs > 0 &&
    i.newMeanMs >= i.oldMeanMs * (1 + i.regressPct)
  ) {
    const pct = Math.round((i.newMeanMs / i.oldMeanMs - 1) * 100);
    events.push({
      kind: "slower",
      detail: `Mean time up ${pct}% (${i.oldMeanMs.toFixed(1)}ms → ${i.newMeanMs.toFixed(1)}ms)`,
    });
  }

  return events;
}

/** Finding keys (`code|relation`) from a stored report's diagnostics — dedup basis. */
export function findingKeysFromReport(report: Record<string, unknown> | null): string[] {
  if (!report) return [];
  const diags =
    (report.diagnostics as { code: string; location?: { relation?: string } }[] | undefined) ?? [];
  return diags.map((d) => `${d.code}|${d.location?.relation ?? ""}`);
}
