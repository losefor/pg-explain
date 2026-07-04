import { describe, expect, it } from "vitest";
import { slackBody } from "../../../src/monitor/alerts/slack.ts";
import type { WebhookPayload } from "../../../src/monitor/alerts/webhook.ts";

const base: WebhookPayload = {
  project: "prod",
  rule: "deadlocks",
  subject: "db",
  status: "firing",
  detail: "3 deadlocks in the last interval",
  ts: 1_700_000_000_000,
};

describe("slackBody", () => {
  it("renders a firing alert as a red-barred Block Kit message", () => {
    const msg = JSON.parse(slackBody(base));
    expect(msg.text).toContain("deadlocks firing");
    const att = msg.attachments[0];
    expect(att.color).toBe("#e01e5a");
    expect(att.blocks[0].type).toBe("header");
    expect(att.blocks[0].text.text).toContain(":rotating_light:");
    // Project + subject fields, then the detail, then an ISO timestamp context.
    expect(att.blocks[1].fields[0].text).toContain("prod");
    expect(att.blocks[2].text.text).toBe(base.detail);
    expect(att.blocks[3].elements[0].text).toBe("2023-11-14T22:13:20.000Z");
  });

  it("switches to a green bar and check emoji when resolved", () => {
    const msg = JSON.parse(slackBody({ ...base, status: "resolved" }));
    expect(msg.attachments[0].color).toBe("#2eb67d");
    expect(msg.attachments[0].blocks[0].text.text).toContain(":white_check_mark:");
  });

  it("never emits an empty detail section", () => {
    const msg = JSON.parse(slackBody({ ...base, detail: "" }));
    expect(msg.attachments[0].blocks[2].text.text).toBe("_no detail_");
  });
});
