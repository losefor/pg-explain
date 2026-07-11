/**
 * Alert rules + channels CRUD and a "send test" endpoint, under the app's existing
 * auth/Host/Origin hardening. Mutations should be admin-gated once team auth lands
 * (Stage 4); for now they inherit the same protection as every other /api route.
 */
import { Hono } from "hono";
import { z } from "zod";
import { deliverToChannel } from "../../monitor/alerts/dispatch.ts";
import type { AlertRule, RuleType } from "../../monitor/alerts/rules.ts";
import type { AlertChannel, MonitorStore } from "../store/monitor.ts";
import { validate } from "../validate.ts";

const RULE_TYPES: RuleType[] = [
  "cache_hit_low",
  "deadlocks",
  "db_unreachable",
  "regression",
  "query_severity",
  "connection_saturation",
  "idle_in_tx_age",
];

const ChannelSchema = z.object({
  id: z.string().min(1),
  type: z.enum(["webhook", "slack", "smtp", "alertmanager"]),
  name: z.string().min(1),
  config: z.record(z.string(), z.unknown()),
});

const RuleSchema = z.object({
  id: z.string().min(1),
  type: z.enum(RULE_TYPES as [RuleType, ...RuleType[]]),
  params: z.record(z.string(), z.union([z.number(), z.string()])),
  channelIds: z.array(z.string()),
  enabled: z.boolean(),
});

export function alertRoutes(store: MonitorStore): Hono {
  const api = new Hono();
  const pid = (name?: string): string => store.resolveProject(name || "default"); // writes may create
  const readPid = (name?: string): string | null => store.getProject(name || "default"); // reads never do

  api.get("/api/monitor/alerts/rules", (c) => {
    const p = readPid(c.req.query("project"));
    return c.json({ rules: p ? store.listRules(p) : [] });
  });
  api.put("/api/monitor/alerts/rules", async (c) => {
    const rule = validate(RuleSchema, await c.req.json().catch(() => ({}))) as AlertRule;
    store.upsertRule(pid(c.req.query("project")), rule);
    return c.json(rule);
  });
  api.delete("/api/monitor/alerts/rules/:id", (c) =>
    store.deleteRule(pid(c.req.query("project")), c.req.param("id"))
      ? c.json({ ok: true })
      : c.json({ error: { code: "PGX_NOT_FOUND" } }, 404),
  );

  api.get("/api/monitor/alerts/channels", (c) => {
    const p = readPid(c.req.query("project"));
    return c.json({ channels: p ? store.listChannels(p) : [] });
  });
  api.put("/api/monitor/alerts/channels", async (c) => {
    const ch = validate(ChannelSchema, await c.req.json().catch(() => ({}))) as AlertChannel;
    store.upsertChannel(pid(c.req.query("project")), ch);
    return c.json(ch);
  });
  api.delete("/api/monitor/alerts/channels/:id", (c) =>
    store.deleteChannel(pid(c.req.query("project")), c.req.param("id"))
      ? c.json({ ok: true })
      : c.json({ error: { code: "PGX_NOT_FOUND" } }, 404),
  );

  // Send a sample notification through a channel so operators can confirm wiring.
  api.post("/api/monitor/alerts/channels/:id/test", async (c) => {
    const project = readPid(c.req.query("project"));
    const ch = project ? store.getChannel(project, c.req.param("id")) : null;
    if (!ch) return c.json({ error: { code: "PGX_NOT_FOUND", title: "No such channel" } }, 404);
    const res = await deliverToChannel(ch, {
      project: "test",
      rule: "test",
      subject: "db",
      status: "firing",
      detail: "pgexplain test notification",
      ts: Date.now(),
    });
    return c.json(res, res.ok ? 200 : 502);
  });

  api.get("/api/monitor/alerts/deliveries", (c) => {
    const p = readPid(c.req.query("project"));
    if (!p) return c.json({ deliveries: [] });
    const windowS = Math.min(Number(c.req.query("window")) || 86400, 30 * 24 * 3600);
    return c.json({ deliveries: store.listDeliveries(p, Date.now() - windowS * 1000) });
  });

  return api;
}
