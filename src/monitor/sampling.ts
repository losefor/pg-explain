/**
 * Which fingerprints to (re)capture this tick. Pure and unit-tested — the collector
 * feeds it this tick's activity plus each fingerprint's capture state. Bounds load
 * on the monitored DB: never re-EXPLAINs an unchanged fingerprint, caps per tick.
 *
 * `lastCaptured == null` means "never attempted" — used for BOTH novelty and the
 * cooldown gate, so an unparseable/truncated query (which yields no plan) still
 * records a capture attempt and is not retried every tick (no retry storm).
 */
export interface CaptureCandidate {
  queryid: string;
  normalizedSql: string;
  /** Total exec time attributed to this fingerprint in the current tick. */
  totalExecMsThisTick: number;
  lastCaptured: number | null;
}

export interface SamplingConfig {
  maxPerTick: number;
  cooldownMs: number;
  /** Only fingerprints within the top-N by this-tick load are eligible for re-capture. */
  topN: number;
}

export const DEFAULT_SAMPLING: SamplingConfig = {
  maxPerTick: 5,
  cooldownMs: 15 * 60_000,
  topN: 20,
};

/** Pick the fingerprints worth capturing now, most-loaded first, capped. */
export function selectForCapture(
  candidates: CaptureCandidate[],
  now: number,
  cfg: SamplingConfig = DEFAULT_SAMPLING,
): CaptureCandidate[] {
  // Rank by this-tick load so "hot" means the current top-N movers.
  const byLoad = [...candidates].sort((a, b) => b.totalExecMsThisTick - a.totalExecMsThisTick);
  const hotRank = new Map(byLoad.map((c, i) => [c.queryid, i]));

  const eligible = byLoad.filter((c) => {
    if (c.lastCaptured == null) return true; // novel — never attempted
    const isHot = (hotRank.get(c.queryid) ?? Number.POSITIVE_INFINITY) < cfg.topN;
    return isHot && now - c.lastCaptured >= cfg.cooldownMs;
  });

  return eligible.slice(0, cfg.maxPerTick);
}
