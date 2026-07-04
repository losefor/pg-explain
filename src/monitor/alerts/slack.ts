/**
 * Slack channel: a Block Kit *formatter* over the Stage 1 webhook transport.
 * Slack incoming-webhook URLs are themselves the secret, so no HMAC — we just
 * POST the block payload as the `bodyOverride`. Pure `slackBody()` is snapshot-tested.
 */
import { deliverWebhook, type WebhookPayload, type WebhookResult } from "./webhook.ts";

const FIRING_COLOR = "#e01e5a"; // Slack "red"
const RESOLVED_COLOR = "#2eb67d"; // Slack "green"

/** Render an alert as a Slack message body (attachment with a severity color bar). */
export function slackBody(p: WebhookPayload): string {
  const firing = p.status === "firing";
  const emoji = firing ? ":rotating_light:" : ":white_check_mark:";
  const headline = `${emoji} ${p.rule} ${p.status}`;
  return JSON.stringify({
    text: `${headline} — ${p.project} / ${p.subject}`, // notification fallback
    attachments: [
      {
        color: firing ? FIRING_COLOR : RESOLVED_COLOR,
        blocks: [
          { type: "header", text: { type: "plain_text", text: headline } },
          {
            type: "section",
            fields: [
              { type: "mrkdwn", text: `*Project:*\n${p.project}` },
              { type: "mrkdwn", text: `*Subject:*\n${p.subject}` },
            ],
          },
          { type: "section", text: { type: "mrkdwn", text: p.detail || "_no detail_" } },
          {
            type: "context",
            elements: [{ type: "mrkdwn", text: new Date(p.ts).toISOString() }],
          },
        ],
      },
    ],
  });
}

export function deliverSlack(url: string, payload: WebhookPayload): Promise<WebhookResult> {
  return deliverWebhook(url, payload, { bodyOverride: slackBody(payload) });
}
