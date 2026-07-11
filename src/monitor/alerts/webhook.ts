/**
 * Generic webhook delivery for alert notifications. POSTs a JSON payload and signs
 * it so the receiver can verify authenticity: `X-PgExplain-Signature: sha256=<hmac>`
 * over `<timestamp>.<body>`. Zero deps (node:crypto + fetch), the transport every
 * other channel (Slack, Alertmanager) reuses.
 */
import { createHmac } from "node:crypto";

export interface WebhookPayload {
  project: string;
  rule: string;
  subject: string;
  status: "firing" | "resolved";
  detail: string;
  ts: number;
  /** When this alert first started firing (null if unavailable). Alertmanager's
   *  formatter uses it as startsAt; other channels ignore it. */
  firstFiredTs?: number | null;
}

export interface WebhookResult {
  ok: boolean;
  httpStatus: number | null;
  error?: string;
}

/** Compute the `sha256=<hex>` signature for a signed webhook body. */
export function signBody(secret: string, timestamp: number, body: string): string {
  const mac = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `sha256=${mac}`;
}

/**
 * Deliver a JSON payload to `url`. When `secret` is set, adds the timestamp +
 * signature headers. `bodyOverride` lets Slack/Alertmanager send their own shapes
 * through the same signed transport. Never throws — returns a result to record.
 */
export async function deliverWebhook(
  url: string,
  payload: WebhookPayload,
  opts: { secret?: string; bodyOverride?: string; timeoutMs?: number; now?: number } = {},
): Promise<WebhookResult> {
  const body = opts.bodyOverride ?? JSON.stringify(payload);
  const ts = opts.now ?? Date.now();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.secret) {
    headers["X-PgExplain-Timestamp"] = String(ts);
    headers["X-PgExplain-Signature"] = signBody(opts.secret, ts, body);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 10_000);
  try {
    const res = await fetch(url, { method: "POST", headers, body, signal: ctrl.signal });
    return { ok: res.ok, httpStatus: res.status, error: res.ok ? undefined : `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, httpStatus: null, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}
