import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { alertmanagerBody, deliverAlertmanager } from "../../../src/monitor/alerts/alertmanager.ts";
import type { WebhookPayload } from "../../../src/monitor/alerts/webhook.ts";

const base: WebhookPayload = {
  project: "prod",
  rule: "deadlocks",
  subject: "db",
  status: "firing",
  detail: "3 deadlocks in the last interval",
  ts: 1_700_000_100_000,
  firstFiredTs: 1_700_000_000_000,
};

describe("alertmanagerBody", () => {
  it("renders a firing alert with labels, a summary annotation, and startsAt — no endsAt", () => {
    const [alert] = JSON.parse(alertmanagerBody(base));
    expect(alert.labels).toEqual({ alertname: "deadlocks", project: "prod", subject: "db" });
    expect(alert.annotations.summary).toBe(base.detail);
    expect(alert.startsAt).toBe(new Date(1_700_000_000_000).toISOString());
    expect(alert.endsAt).toBeUndefined();
  });

  it("renders a resolved alert with endsAt, falling back to ts for startsAt (firstFiredTs cleared)", () => {
    const [alert] = JSON.parse(
      alertmanagerBody({ ...base, status: "resolved", firstFiredTs: null }),
    );
    expect(alert.endsAt).toBe(new Date(base.ts).toISOString());
    expect(alert.startsAt).toBe(new Date(base.ts).toISOString());
  });

  it("falls back to the rule name when detail is empty", () => {
    const [alert] = JSON.parse(alertmanagerBody({ ...base, detail: "" }));
    expect(alert.annotations.summary).toBe("deadlocks");
  });

  it("is always a single-element array (Alertmanager's v2 API expects a batch)", () => {
    const arr = JSON.parse(alertmanagerBody(base));
    expect(Array.isArray(arr)).toBe(true);
    expect(arr).toHaveLength(1);
  });
});

describe("deliverAlertmanager", () => {
  let server: Server;
  let url: string;
  const received: { path: string; body: string }[] = [];

  beforeAll(
    () =>
      new Promise<void>((resolve) => {
        server = createServer((req, res) => {
          let body = "";
          req.on("data", (c) => {
            body += c;
          });
          req.on("end", () => {
            received.push({ path: req.url ?? "", body });
            res.writeHead(200).end();
          });
        });
        server.listen(0, "127.0.0.1", () => {
          const addr = server.address();
          url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
          resolve();
        });
      }),
  );
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("POSTs the alert array to <url>/api/v2/alerts, trimming a trailing slash on the base URL", async () => {
    const res = await deliverAlertmanager(`${url}/`, base);
    expect(res.ok).toBe(true);
    const got = received.at(-1);
    expect(got?.path).toBe("/api/v2/alerts");
    expect(JSON.parse(got?.body ?? "[]")[0].labels.alertname).toBe("deadlocks");
  });
});
