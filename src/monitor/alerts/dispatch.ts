/**
 * Alert orchestration: load rules + prior states, run the pure evaluate→step
 * pipeline, persist the new states, and deliver each notification to its channels,
 * recording every delivery. The impure glue around the pure rules/engine/webhook.
 * Channel dispatch is a `switch` (webhook now; Slack/SMTP/Alertmanager add cases).
 */
import type { AlertChannel, MonitorStore } from "../../server/store/monitor.ts";
import { deliverAlertmanager } from "./alertmanager.ts";
import { step } from "./engine.ts";
import { type AlertInputs, evaluateRules } from "./rules.ts";
import { deliverSlack } from "./slack.ts";
import { type SmtpConfig, sendMail } from "./smtp.ts";
import { deliverWebhook, type WebhookPayload, type WebhookResult } from "./webhook.ts";

export async function evaluateAlerts(
  store: MonitorStore,
  projectId: string,
  projectName: string,
  inputs: AlertInputs,
  failedTick: boolean,
  now: number,
): Promise<void> {
  const rules = store.listRules(projectId).filter((r) => r.enabled);
  if (rules.length === 0) return;

  const rulesById = new Map(rules.map((r) => [r.id, r]));
  const conditions = evaluateRules(rules, inputs, failedTick);
  const { notifications, states } = step(
    rulesById,
    store.getAlertStates(projectId),
    conditions,
    now,
  );
  store.saveAlertStates(projectId, states);
  if (notifications.length === 0) return;

  const channels = new Map(store.listChannels(projectId).map((c) => [c.id, c]));
  const stateByKey = new Map(states.map((s) => [`${s.ruleId} ${s.subject}`, s]));
  for (const n of notifications) {
    const rule = rulesById.get(n.ruleId);
    if (!rule) continue;
    const payload: WebhookPayload = {
      project: projectName,
      rule: rule.type,
      subject: n.subject,
      status: n.status,
      detail: n.detail,
      ts: now,
      firstFiredTs: stateByKey.get(`${n.ruleId} ${n.subject}`)?.firstFiredTs ?? null,
    };
    for (const channelId of rule.channelIds) {
      const ch = channels.get(channelId);
      if (!ch) continue;
      const res = await deliverToChannel(ch, payload);
      store.insertDelivery(projectId, {
        ruleId: n.ruleId,
        subject: n.subject,
        channelId,
        ts: now,
        status: res.ok ? "ok" : "failed",
        httpStatus: res.httpStatus,
        error: res.error ?? null,
      });
    }
  }
}

/** Deliver one payload to one channel. Extended per channel type in later stages. */
export function deliverToChannel(
  ch: AlertChannel,
  payload: WebhookPayload,
): Promise<WebhookResult> {
  switch (ch.type) {
    case "webhook":
      return deliverWebhook(String(ch.config.url ?? ""), payload, {
        secret: ch.config.secret ? String(ch.config.secret) : undefined,
      });
    case "slack":
      return deliverSlack(String(ch.config.url ?? ""), payload);
    case "alertmanager":
      return deliverAlertmanager(String(ch.config.url ?? ""), payload);
    case "smtp": {
      const firing = payload.status === "firing";
      const subject = `[pg-explain${firing ? "" : " RESOLVED"}] ${payload.rule} — ${payload.project}`;
      const body = `${payload.rule} ${payload.status}\nProject: ${payload.project}\nSubject: ${payload.subject}\n\n${payload.detail}\n\n${new Date(payload.ts).toISOString()}`;
      return sendMail(ch.config as unknown as SmtpConfig, subject, body);
    }
    default:
      return Promise.resolve({
        ok: false,
        httpStatus: null,
        error: `unsupported channel type: ${ch.type}`,
      });
  }
}
