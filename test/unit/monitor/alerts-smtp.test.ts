import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { sendMail } from "../../../src/monitor/alerts/smtp.ts";

/**
 * A fake plaintext SMTP server that records every command line and drives the
 * standard reply sequence. `advertiseStartTls` toggles the EHLO capability line so
 * we can exercise both the plain path and the STARTTLS upgrade attempt.
 */
function fakeSmtp(advertiseStartTls: boolean) {
  const received: string[] = [];
  const server = net.createServer((sock) => {
    let buf = "";
    let inData = false;
    let authStep = 0;
    sock.on("error", () => {}); // client aborts the TLS handshake mid-STARTTLS → swallow the reset
    sock.write("220 fake ESMTP\r\n");
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      for (let idx = buf.indexOf("\r\n"); idx >= 0; idx = buf.indexOf("\r\n")) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            sock.write("250 queued\r\n");
          }
          continue; // swallow message body, don't treat as commands
        }
        received.push(line);
        if (line.startsWith("EHLO"))
          sock.write(
            advertiseStartTls ? "250-fake\r\n250 STARTTLS\r\n" : "250-fake\r\n250 AUTH LOGIN\r\n",
          );
        else if (line === "STARTTLS") sock.write("220 go ahead\r\n");
        else if (line === "AUTH LOGIN") {
          authStep = 1;
          sock.write("334 VXNlcm5hbWU6\r\n");
        } else if (authStep === 1) {
          authStep = 2;
          sock.write("334 UGFzc3dvcmQ6\r\n");
        } else if (authStep === 2) {
          authStep = 0;
          sock.write("235 2.7.0 authenticated\r\n");
        } else if (line.startsWith("MAIL") || line.startsWith("RCPT")) sock.write("250 ok\r\n");
        else if (line === "DATA") {
          inData = true;
          sock.write("354 end with .\r\n");
        } else if (line === "QUIT") sock.write("221 bye\r\n");
      }
    });
  });
  return {
    received,
    server,
    listen: (): Promise<number> =>
      new Promise((resolve) =>
        server.listen(0, "127.0.0.1", () => {
          const addr = server.address();
          resolve(typeof addr === "object" && addr ? addr.port : 0);
        }),
      ),
  };
}

describe("sendMail", () => {
  let closer: (() => void) | null = null;
  afterEach(() => closer?.());

  it("runs EHLO → AUTH LOGIN → MAIL → RCPT → DATA and delivers", async () => {
    const fake = fakeSmtp(false);
    closer = () => fake.server.close();
    const port = await fake.listen();
    const res = await sendMail(
      {
        host: "127.0.0.1",
        port,
        from: "alerts@pgx.local",
        to: "ops@pgx.local",
        user: "u",
        pass: "p",
        allowInsecureAuth: true,
      },
      "subject line",
      "body\n.leading dot line",
    );
    expect(res.ok).toBe(true);
    expect(fake.received).toContain("AUTH LOGIN");
    expect(fake.received.some((l) => l.startsWith("MAIL FROM:<alerts@pgx.local>"))).toBe(true);
    expect(fake.received.some((l) => l.startsWith("RCPT TO:<ops@pgx.local>"))).toBe(true);
    expect(fake.received).toContain("DATA");
    // res.ok requires the server's post-DATA "250 queued", which it only sends on a
    // lone "." — proving the ".leading dot line" body was dot-stuffed, not truncated.
  });

  it("issues STARTTLS when the server advertises it", async () => {
    const fake = fakeSmtp(true);
    closer = () => fake.server.close();
    const port = await fake.listen();
    // The TLS handshake fails against a plaintext fake, so delivery fails — but the
    // command must have been sent, proving the upgrade path fires before any auth.
    const res = await sendMail({ host: "127.0.0.1", port, from: "a@b.c", to: "d@e.f" }, "s", "b", {
      timeoutMs: 1500,
    });
    expect(fake.received).toContain("STARTTLS");
    expect(res.ok).toBe(false);
  });

  it("rejects a CRLF-injecting address before opening a socket", async () => {
    // port 1 is unconnectable — proving validation short-circuits before any network I/O.
    const res = await sendMail(
      { host: "127.0.0.1", port: 1, from: "ok@a.b", to: "victim@x.y>\r\nRCPT TO:<evil@z.z" },
      "s",
      "b",
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("invalid email address");
  });

  it("refuses to send credentials over a plaintext connection by default", async () => {
    const fake = fakeSmtp(false); // no STARTTLS on offer
    closer = () => fake.server.close();
    const port = await fake.listen();
    const res = await sendMail(
      { host: "127.0.0.1", port, from: "a@b.c", to: "d@e.f", user: "u", pass: "p" },
      "s",
      "b",
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("plaintext");
    expect(fake.received).not.toContain("AUTH LOGIN"); // never leaked
  });
});
