/**
 * Alertmanager channel: a formatter over the existing webhook transport, posting
 * to Alertmanager's v2 API (`POST /api/v2/alerts`). Alertmanager correlates
 * firing/resolved by label set, not by an internal id, so the label set must be
 * identical across the firing and resolved postings for the same alert.
 */
import { deliverWebhook, type WebhookPayload, type WebhookResult } from "./webhook.ts";

/** Build the Alertmanager v2 alert array body for one notification. */
export function alertmanagerBody(p: WebhookPayload): string {
  const resolved = p.status === "resolved";
  // engine.ts clears firstFiredTs on resolve (a resolved alert has no "current
  // fire" to report) — fall back to `ts` so a resolved posting still has a valid
  // startsAt <= endsAt, even though it no longer reflects the true original start.
  const startsAt = new Date(p.firstFiredTs ?? p.ts).toISOString();
  const alert: Record<string, unknown> = {
    labels: { alertname: p.rule, project: p.project, subject: p.subject },
    annotations: { summary: p.detail || p.rule },
    startsAt,
  };
  if (resolved) alert.endsAt = new Date(p.ts).toISOString();
  return JSON.stringify([alert]);
}

/** POST to `<url>/api/v2/alerts`. `url` is the Alertmanager base URL (no path). */
export function deliverAlertmanager(url: string, payload: WebhookPayload): Promise<WebhookResult> {
  const endpoint = `${url.replace(/\/+$/, "")}/api/v2/alerts`;
  return deliverWebhook(endpoint, payload, { bodyOverride: alertmanagerBody(payload) });
}
