import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deliverWebhook, signBody } from "../../../src/monitor/alerts/webhook.ts";

describe("signBody", () => {
  it("is a verifiable sha256 HMAC over `ts.body`", () => {
    const sig = signBody("secret", 1000, '{"a":1}');
    const expected = `sha256=${createHmac("sha256", "secret").update('1000.{"a":1}').digest("hex")}`;
    expect(sig).toBe(expected);
  });
});

describe("deliverWebhook", () => {
  let server: Server;
  let url: string;
  const received: { headers: Record<string, unknown>; body: string }[] = [];

  beforeAll(
    () =>
      new Promise<void>((resolve) => {
        server = createServer((req, res) => {
          let body = "";
          req.on("data", (c) => {
            body += c;
          });
          req.on("end", () => {
            received.push({ headers: req.headers, body });
            res.writeHead(req.url === "/fail" ? 500 : 200).end();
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

  const payload = {
    project: "p",
    rule: "deadlocks",
    subject: "db",
    status: "firing" as const,
    detail: "1 deadlock",
    ts: 1000,
  };

  it("POSTs a signed body the receiver can verify", async () => {
    const res = await deliverWebhook(`${url}/hook`, payload, { secret: "s3cret", now: 1000 });
    expect(res.ok).toBe(true);
    expect(res.httpStatus).toBe(200);
    const got = received.at(-1);
    const expectedSig = signBody("s3cret", 1000, got?.body ?? "");
    expect(got?.headers["x-pgexplain-signature"]).toBe(expectedSig);
    expect(JSON.parse(got?.body ?? "{}").rule).toBe("deadlocks");
  });

  it("reports a non-2xx as not-ok without throwing", async () => {
    const res = await deliverWebhook(`${url}/fail`, payload);
    expect(res.ok).toBe(false);
    expect(res.httpStatus).toBe(500);
  });

  it("reports a connection error without throwing", async () => {
    const res = await deliverWebhook("http://127.0.0.1:1/nope", payload, { timeoutMs: 500 });
    expect(res.ok).toBe(false);
    expect(res.error).toBeTruthy();
  });
});
