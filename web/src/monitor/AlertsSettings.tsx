import { ArrowLeft, Plus, Send, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { type AlertChannel, type AlertRule, type AlertRuleType, api } from "../lib/api.ts";

const RULE_TYPES: { type: AlertRuleType; label: string }[] = [
  { type: "cache_hit_low", label: "Cache hit ratio low" },
  { type: "deadlocks", label: "Deadlocks occurred" },
  { type: "db_unreachable", label: "Database unreachable" },
  { type: "regression", label: "Query regression" },
  { type: "query_severity", label: "Top query has a finding" },
  { type: "connection_saturation", label: "Connection saturation high" },
  { type: "idle_in_tx_age", label: "Idle-in-transaction session too old" },
];

const uuid = (): string => crypto.randomUUID();

/** Manage alert channels (webhook/Slack/SMTP) and rules for a project. Full-screen. */
export function AlertsSettings({ onBack, project }: { onBack: () => void; project?: string }) {
  const [channels, setChannels] = useState<AlertChannel[]>([]);
  const [rules, setRules] = useState<AlertRule[]>([]);

  const refresh = useCallback(async () => {
    const [c, r] = await Promise.all([
      api.monitor.listChannels(project),
      api.monitor.listRules(project),
    ]);
    setChannels(c.channels);
    setRules(r.rules);
  }, [project]);
  useEffect(() => {
    refresh();
  }, [refresh]);

  const addWebhook = async () => {
    const url = prompt("Webhook URL (Discord/PagerDuty/any receiver):");
    if (!url) return;
    const secret = prompt("Signing secret (optional — enables HMAC signature header):") || "";
    await api.monitor.saveChannel(
      {
        id: uuid(),
        type: "webhook",
        name: new URL(url).host,
        config: secret ? { url, secret } : { url },
      },
      project,
    );
    refresh();
  };

  const addSlack = async () => {
    const url = prompt("Slack incoming-webhook URL:");
    if (!url) return;
    await api.monitor.saveChannel(
      { id: uuid(), type: "slack", name: "Slack", config: { url } },
      project,
    );
    refresh();
  };

  // ponytail: sequential prompts, not a form — a settings screen touched once. Upgrade to a modal if config grows.
  const addSmtp = async () => {
    const host = prompt("SMTP host:");
    if (!host) return;
    const from = prompt("From address:");
    if (!from) return;
    const to = prompt("To address(es), comma-separated:");
    if (!to) return;
    const port = Number(prompt("Port (587 STARTTLS, 465 implicit TLS):", "587")) || 587;
    const user = prompt("Username (blank for no auth):") || "";
    const pass = user ? prompt("Password:") || "" : "";
    const config: Record<string, unknown> = { host, port, from, to: to.split(",").map((s) => s.trim()), secure: port === 465 };
    if (user) {
      config.user = user;
      config.pass = pass;
    }
    await api.monitor.saveChannel(
      { id: uuid(), type: "smtp", name: `SMTP ${host}`, config },
      project,
    );
    refresh();
  };

  const addAlertmanager = async () => {
    const url = prompt("Alertmanager base URL (no path — e.g. http://alertmanager:9093):");
    if (!url) return;
    await api.monitor.saveChannel(
      { id: uuid(), type: "alertmanager", name: new URL(url).host, config: { url } },
      project,
    );
    refresh();
  };

  const test = async (id: string) => {
    const res = await api.monitor.testChannel(id, project).catch((e) => ({ ok: false, error: e?.title }));
    toast(res.ok ? "Test sent" : `Test failed: ${(res as { error?: string }).error ?? ""}`, res.ok ? undefined : "error");
  };

  const addRule = async (type: AlertRuleType) => {
    const params: Record<string, number | string> =
      type === "cache_hit_low"
        ? { threshold: 0.9, fireAfter: 3 }
        : type === "query_severity"
          ? { minSeverity: "warn" }
          : type === "connection_saturation"
            ? { threshold: 0.9 }
            : type === "idle_in_tx_age"
              ? { thresholdSeconds: 300 }
              : {};
    await api.monitor.saveRule(
      { id: uuid(), type, params, channelIds: channels.map((c) => c.id), enabled: true },
      project,
    );
    refresh();
  };

  const toggle = async (r: AlertRule) => {
    await api.monitor.saveRule({ ...r, enabled: !r.enabled }, project);
    refresh();
  };

  return (
    <div className="h-screen flex flex-col overflow-hidden">
      <header className="border-b p-4 flex items-center gap-3">
        <Button variant="ghost" size="icon" title="Back" onClick={onBack}>
          <ArrowLeft className="size-4" />
        </Button>
        <div className="font-semibold flex-1">Alerts</div>
      </header>

      <div className="flex-1 overflow-y-auto p-4 space-y-8 max-w-3xl">
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <h2 className="text-sm uppercase tracking-wide text-muted-foreground flex-1">Channels</h2>
            <Button size="sm" variant="secondary" onClick={addWebhook}>
              <Plus className="size-4" /> Webhook
            </Button>
            <Button size="sm" variant="secondary" onClick={addSlack}>
              <Plus className="size-4" /> Slack
            </Button>
            <Button size="sm" variant="secondary" onClick={addSmtp}>
              <Plus className="size-4" /> SMTP
            </Button>
            <Button size="sm" variant="secondary" onClick={addAlertmanager}>
              <Plus className="size-4" /> Alertmanager
            </Button>
          </div>
          {channels.length === 0 && <p className="text-sm text-muted-foreground">No channels yet.</p>}
          {channels.map((ch) => (
            <div key={ch.id} className="flex items-center gap-2 rounded-lg border p-3" style={{ background: "var(--card)" }}>
              <span className="text-xs font-medium rounded bg-secondary px-1.5 py-0.5">{ch.type}</span>
              <span className="text-sm flex-1 truncate">{ch.name}</span>
              <Button size="icon-sm" variant="ghost" title="Send test" onClick={() => test(ch.id)}>
                <Send className="size-4" />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                title="Delete"
                onClick={async () => {
                  await api.monitor.deleteChannel(ch.id, project);
                  refresh();
                }}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
        </section>

        <section className="space-y-3">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-sm uppercase tracking-wide text-muted-foreground flex-1">Rules</h2>
            {RULE_TYPES.map((rt) => (
              <Button key={rt.type} size="sm" variant="secondary" onClick={() => addRule(rt.type)}>
                <Plus className="size-3.5" /> {rt.label}
              </Button>
            ))}
          </div>
          {rules.length === 0 && <p className="text-sm text-muted-foreground">No rules yet.</p>}
          {rules.map((r) => (
            <div key={r.id} className="flex items-center gap-3 rounded-lg border p-3" style={{ background: "var(--card)" }}>
              <input type="checkbox" checked={r.enabled} onChange={() => toggle(r)} title="Enabled" />
              <span className="text-sm flex-1">
                {RULE_TYPES.find((t) => t.type === r.type)?.label ?? r.type}
                <span className="text-xs text-muted-foreground ml-2">
                  {Object.entries(r.params).map(([k, v]) => `${k}=${v}`).join(" ") || "—"} ·{" "}
                  {r.channelIds.length} channel(s)
                </span>
              </span>
              <Button
                size="icon-sm"
                variant="ghost"
                title="Delete"
                onClick={async () => {
                  await api.monitor.deleteRule(r.id, project);
                  refresh();
                }}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
          {channels.length === 0 && rules.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Add a channel above — rules need a channel to notify.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
